import { Effect } from "effect";
import { createRunnerLogger } from "../../utils/runner-logger";
import type { MemexV1ImportCollectionLogic } from "../../../memex-v1-migration/logic/memex-v1-import-collection-logic";
import type { MemexV1ImportRecoveryLogic } from "../../../memex-v1-migration/logic/memex-v1-import-recovery-logic";
import { MAX_CONCURRENT_MIGRATION_RUNS } from "../../../memex-v1-migration/types";
import type { WorkOwnershipServiceInterface } from "../../../core/services/types";
import { attempt, attemptSync } from "../../../core/utils/attempt";
import {
  createDirectWork,
  isWorkerStop,
} from "../../../core/utils/direct-work";

const RUNNER_NAME = "user-data-migration";

type CollectionLogic = Pick<MemexV1ImportCollectionLogic, "collect">;

type MigrationCall = {
  importId: string;
  /** Started by the service, not by a user: only if no other process does it. */
  recovering: boolean;
};

function loadCollectionLogic(): Effect.Effect<CollectionLogic, unknown> {
  return Effect.gen(function* () {
    // Both modules load the save pipeline. A cold worker must accept the
    // request before that work consumes the caller's timeout.
    const [
      { createMemexV1ImportCollection },
      { getRequiredEnv, pdfSourceStorageBucket },
    ] = yield* attempt(() =>
      Promise.all([
        import("../../../core/live/create-memex-v1-migration-worker.js"),
        import("../dependencies.js"),
      ]),
    );
    return yield* attemptSync(() => {
      getRequiredEnv("MEMEX_API_URL");
      getRequiredEnv("MEMEX_SERVICE_ROLE_KEY");
      return createMemexV1ImportCollection({
        pdfSourceStorageBucket,
        serviceAccountJson: getRequiredEnv("V1_FIREBASE_SERVICE_ACCOUNT_JSON"),
        v1FirebaseApiKey: getRequiredEnv("V1_FIREBASE_API_KEY"),
        v1PdfStorage: {
          bucketUrl: getRequiredEnv("V1_PDF_STORAGE_BUCKET_URL"),
          accessKeyId: getRequiredEnv("V1_PDF_STORAGE_ACCESS_KEY_ID"),
          secretAccessKey: getRequiredEnv("V1_PDF_STORAGE_SECRET_ACCESS_KEY"),
        },
      });
    });
  });
}

export function createUserDataMigrationRunner({
  consoleLike,
  createCollectionLogic = loadCollectionLogic,
  recovery,
  reportError,
  workOwnership,
}: {
  consoleLike?: Pick<Console, "log" | "error">;
  createCollectionLogic?: () => Effect.Effect<CollectionLogic, unknown>;
  recovery: Pick<MemexV1ImportRecoveryLogic, "findImportsToResume">;
  reportError: (error: unknown) => void;
  workOwnership: WorkOwnershipServiceInterface;
}) {
  const logger = createRunnerLogger(consoleLike);
  const ownershipKey = (runId: string) => `${RUNNER_NAME}:${runId}`;

  const collections = createDirectWork<MigrationCall, void>({
    runnerName: RUNNER_NAME,
    concurrency: MAX_CONCURRENT_MIGRATION_RUNS,
    keyOf: ({ importId }) => importId,
    run: ({ importId, recovering }) => {
      const work = Effect.gen(function* () {
        const logic = yield* createCollectionLogic();
        const outcome = yield* logic.collect(importId);
        logger.info("[user-data-migration-runner] collection ended", {
          importId,
          recovering,
          outcome,
        });
      });
      const key = ownershipKey(importId);
      if (!recovering) return workOwnership.hold(key, work);
      return workOwnership.waitUntilFree(key).pipe(
        Effect.andThen(workOwnership.runIfFree(key, work)),
        Effect.map(({ acquired }) => {
          if (!acquired)
            logger.info(
              "[user-data-migration-runner] import is already owned",
              {
                importId,
              },
            );
        }),
      );
    },
  });

  function submit(call: MigrationCall): void {
    void collections.submit(call).catch((error: unknown) => {
      // The next service start resumes an interrupted collection.
      if (isWorkerStop(error)) return;
      logger.error("[user-data-migration-runner] collection failed", {
        importId: call.importId,
        error,
      });
      reportError(error);
    });
  }

  return {
    /** Resumes the collections that the last stop interrupted, once per process. */
    start(): Effect.Effect<void> {
      return recovery.findImportsToResume().pipe(
        Effect.map((importIds) => {
          for (const importId of importIds)
            submit({ importId, recovering: true });
        }),
        Effect.catchDefect((defect) => Effect.fail(defect)),
        Effect.catch((error) =>
          Effect.sync(() => {
            logger.error("[user-data-migration-runner] recovery failed", {
              error,
            });
            reportError(error);
          }),
        ),
      );
    },
    stop: () => collections.stop(),
    startRun(importId: string) {
      submit({ importId, recovering: false });
    },
  };
}
