import { Effect } from "effect";
import { SelfServeMigrationLogic } from "~/features/memex-v1-migration/logic/self-serve-migration-logic.ts";
import { MigrationWorkerService } from "~/features/memex-v1-migration/services/migration-worker-service.ts";
import { MemexV1MigrationStorage } from "~/features/memex-v1-migration/storage/memex-v1-migration-storage.ts";
import type {
  LegacyMigrationPreflight,
  SelfServeMigrationConflict,
  SelfServeMigrationStatus,
} from "@app/common/features/user-data-migration/types.ts";
import { createFunctionHandler, type WrapperDeps } from "../_shared/wrapper.ts";
import { FirebaseTokenService } from "./services.ts";

type MigrationInput =
  | { action: "preflight"; firebaseIdToken: string }
  | { action: "start"; firebaseIdToken: string }
  | { action: "status" }
  | { action: "dismiss" };

type MigrationOutput =
  | Response
  | { preflight: LegacyMigrationPreflight }
  | {
      status: SelfServeMigrationStatus | null;
      conflict?: SelfServeMigrationConflict;
    };

function selfServeUserDataMigration(
  input: MigrationInput,
  deps: WrapperDeps,
): Effect.Effect<MigrationOutput, unknown> {
  const migrationStorage = new MemexV1MigrationStorage({ db: deps.db });
  const migration = new SelfServeMigrationLogic({
    storage: {
      imports: migrationStorage,
      contentProcessing: deps.storage.contentProcessing,
    },
    services: {
      migrationWorker: new MigrationWorkerService({
        origin: process.env.USER_DATA_MIGRATION_WORKER_URL,
        token: process.env.MIGRATION_WORKER_TOKEN,
      }),
    },
    createProcessingRequest: (params) =>
      deps.pageInteractionsRuntimeWorkflow.contentProcessing.createContentProcessingRequest(
        { ...params, deps },
      ),
  });

  const firebaseTokens = new FirebaseTokenService({
    projectId: process.env.V1_FIREBASE_PROJECT_ID,
  });

  return Effect.gen(function* () {
    if (input?.action === "preflight") {
      return yield* migration.preflight(
        yield* firebaseTokens.verifyIdToken(input.firebaseIdToken),
      );
    }
    if (
      input?.action !== "start" &&
      input?.action !== "status" &&
      input?.action !== "dismiss"
    ) {
      return Response.json(
        { error: "Unsupported migration action" },
        { status: 400 },
      );
    }

    const { userId } = deps;
    if (!userId) {
      return yield* Effect.fail(new Error("Authentication required"));
    }
    if (input.action === "status") return yield* migration.readStatus(userId);
    if (input.action === "dismiss") {
      return yield* Effect.uninterruptible(migration.dismiss(userId));
    }
    const legacyFirebaseUid = yield* firebaseTokens.verifyIdToken(
      input.firebaseIdToken,
    );
    // The import and its handover to the worker belong together.
    return yield* Effect.uninterruptible(
      migration.start({ userId, legacyFirebaseUid }),
    );
  });
}

export default createFunctionHandler(
  {
    anonymousAccessAllowed: true,
    passThroughInvalidAuth: false,
    requireServerVerifiedAuth: true,
    oauthExposure: false,
    // A start and a dismissal cannot be interrupted, so this ends only reads.
    cancelOnDisconnect: true,
  },
  selfServeUserDataMigration,
);
