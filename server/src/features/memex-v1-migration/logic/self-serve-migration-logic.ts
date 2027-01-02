import { Effect } from "effect";
import { Logic } from "@app/common/features/core/logic/logic";
import type {
  LegacyMigrationPreflight,
  SelfServeMigrationConflict,
  SelfServeMigrationStatus,
} from "@app/common/features/user-data-migration/types";
import type { ContentProcessingStorageInterface } from "../../content-processing/storage/types";
import type { ContentProcessingOperations } from "../../content-processing/types";
import { attemptWrite } from "../../core/utils/attempt";
import { SAVE_CONTENT_BULK_IMPORT_SOURCE } from "../../page-interactions/types";
import type { MigrationWorkerServiceInterface } from "../services/types";
import type {
  MemexV1Import,
  MemexV1ImportStorageInterface,
} from "../storage/types";
import { V1_IMPORT_COLLECTING, V1_IMPORT_ITEM_CONCURRENCY } from "../types";

type SelfServeMigrationLogicDeps = {
  storage: {
    imports: MemexV1ImportStorageInterface;
    contentProcessing: Pick<
      ContentProcessingStorageInterface,
      "updateLockedRequest"
    >;
  };
  services: { migrationWorker: MigrationWorkerServiceInterface };
  createProcessingRequest: (
    params: Omit<
      Parameters<
        ContentProcessingOperations["createContentProcessingRequest"]
      >[0],
      "deps"
    >,
  ) => ReturnType<
    ContentProcessingOperations["createContentProcessingRequest"]
  >;
};

type StartResult = {
  status: SelfServeMigrationStatus | null;
  conflict?: SelfServeMigrationConflict;
};

function toPublicStatus(row: MemexV1Import): SelfServeMigrationStatus {
  const isCompleted = row.overall_status === "completed";
  const isFailed = row.overall_status === "failed";
  return {
    runId: row.id,
    status: isCompleted ? "completed" : isFailed ? "failed" : "running",
    stage:
      isCompleted || isFailed ? row.overall_status : (row.hold ?? "saving"),
    initialCutoffAt: row.created_at,
    finalDeltaCutoffAt: null,
    queuedAt: row.created_at,
    startedAt: row.fetch_started_at,
    completedAt: isCompleted
      ? (row.enrichment_finished_at ?? row.updated_at)
      : null,
    failedAt: isFailed ? row.updated_at : null,
    dismissedAt: row.dismissed_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    supportReference: row.support_reference,
  };
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "23505"
  );
}

/** The V1 import of a user, which is a bulk import that names a V1 account. */
export class SelfServeMigrationLogic extends Logic<
  SelfServeMigrationLogicDeps,
  Record<string, never>
> {
  constructor(deps: SelfServeMigrationLogicDeps) {
    super({ deps, initialState: {} });
  }

  preflight(
    legacyFirebaseUid: string,
  ): Effect.Effect<{ preflight: LegacyMigrationPreflight }, unknown> {
    return this.deps.storage.imports.isV1AccountLinked(legacyFirebaseUid).pipe(
      Effect.map((isLinked) => ({
        preflight: isLinked ? "already_linked" : "available",
      })),
    );
  }

  readStatus(
    userId: string,
  ): Effect.Effect<{ status: SelfServeMigrationStatus | null }, unknown> {
    return this.deps.storage.imports
      .loadImportOfUser(userId)
      .pipe(Effect.map((row) => ({ status: row && toPublicStatus(row) })));
  }

  dismiss(
    userId: string,
  ): Effect.Effect<{ status: SelfServeMigrationStatus | null }, unknown> {
    return Effect.gen({ self: this }, function* () {
      const row = yield* this.deps.storage.imports.loadImportOfUser(userId);
      if (row?.overall_status !== "completed") {
        return yield* Effect.fail(
          new Error("Only completed migrations can be dismissed"),
        );
      }
      yield* this.updateImport(row.id, {
        dismissedAt: row.dismissed_at ?? new Date().toISOString(),
      });
      return yield* this.readStatus(userId);
    });
  }

  /** Starts the import, or one that failed again. */
  start(params: {
    userId: string;
    legacyFirebaseUid: string;
  }): Effect.Effect<StartResult, unknown> {
    const { imports } = this.deps.storage;
    const { userId, legacyFirebaseUid } = params;
    return Effect.gen({ self: this }, function* () {
      // The link of another start can be this user's own, so read it first.
      const isLinked = yield* imports.isV1AccountLinked(legacyFirebaseUid);
      const existing = yield* imports.loadImportOfUser(userId);
      if (existing) return yield* this.startExisting(existing, params);
      if (isLinked) {
        return { status: null, conflict: "legacy_already_linked" as const };
      }
      const importId = yield* this.createImport(params).pipe(
        Effect.catchIf(isUniqueViolation, () => Effect.succeed(null)),
      );
      if (importId) return yield* this.requestCollection(importId, userId);
      // Another start created an import after the reads above.
      const other = yield* imports.loadImportOfUser(userId);
      return other
        ? yield* this.startExisting(other, params)
        : { status: null, conflict: "legacy_already_linked" as const };
    });
  }

  private startExisting(
    row: MemexV1Import,
    params: { userId: string; legacyFirebaseUid: string },
  ): Effect.Effect<StartResult, unknown> {
    return Effect.gen({ self: this }, function* () {
      if (row.legacy_firebase_uid !== params.legacyFirebaseUid) {
        return {
          status: null,
          conflict: "destination_already_linked" as const,
        };
      }
      if (row.overall_status === "failed") {
        // Collects again: this finds the items that failed or were not queued.
        yield* this.updateImport(
          row.id,
          { hold: V1_IMPORT_COLLECTING, collectionStarts: 0 },
          {
            overall_status: "running",
            current_stage: "fetch",
            fetch_status: "running",
            fetch_error: null,
            fetch_finished_at: null,
            last_error_stage: null,
            last_error_message: null,
          },
        );
      } else if (
        row.overall_status === "completed" ||
        row.hold !== V1_IMPORT_COLLECTING
      ) {
        return { status: toPublicStatus(row) };
      }
      return yield* this.requestCollection(row.id, params.userId);
    });
  }

  private createImport({
    userId,
    legacyFirebaseUid,
  }: {
    userId: string;
    legacyFirebaseUid: string;
  }): Effect.Effect<string, unknown> {
    const reference = crypto.randomUUID().replaceAll("-", "").slice(0, 10);
    return attemptWrite(() =>
      this.deps.createProcessingRequest({
        userId,
        payload: { import: "memex-v1" },
        source: SAVE_CONTENT_BULK_IMPORT_SOURCE,
        status: "running",
        currentStage: "fetch",
        resultPayload: {
          legacyFirebaseUid,
          supportReference: `MIG-${reference.toUpperCase()}`,
          hold: V1_IMPORT_COLLECTING,
          itemConcurrency: V1_IMPORT_ITEM_CONCURRENCY,
          collectionStarts: 0,
          totalItems: 0,
          queuedItems: 0,
        },
      }),
    ).pipe(Effect.map(({ id }) => id));
  }

  /**
   * Hands the import to the worker. One that never reached the worker becomes
   * failed, so that the user can start it again.
   */
  private requestCollection(
    importId: string,
    userId: string,
  ): Effect.Effect<StartResult, unknown> {
    const { storage, services } = this.deps;
    return services.migrationWorker.requestCollection(importId).pipe(
      Effect.tapError((error) =>
        storage.imports.failUnstartedCollection(importId, error.message),
      ),
      Effect.mapError(
        (cause) =>
          new Error("Your migration could not be started. Try again.", {
            cause,
          }),
      ),
      Effect.andThen(this.readStatus(userId)),
    );
  }

  private updateImport(
    importId: string,
    resultPatch: Record<string, string | number>,
    patch?: Record<string, string | null>,
  ): Effect.Effect<void, unknown> {
    const { contentProcessing } = this.deps.storage;
    return attemptWrite(() =>
      contentProcessing.updateLockedRequest({
        requestId: importId,
        resultPatch,
        ...(patch ? { patch } : {}),
      }),
    ).pipe(Effect.asVoid);
  }
}
