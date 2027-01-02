import { Effect } from "effect";
import type { ContentProcessingRequestRow } from "~/features/content-processing/storage/types";
import type { ContentProcessingStage } from "~/features/content-processing/types";
import type { ContentProcessingStageOperations } from "~/features/content-processing/utils/continue-request";
import {
  markContentProcessingStageFailed,
  markContentProcessingStageFailedAndContinue,
} from "~/features/content-processing/utils/processing-requests";
import { saveContentEntityWithProcessingRequest } from "~/features/page-interactions/logic/save-content-entity-logic";
import {
  recordSaveFailure,
  resumeSaveAutoTagging,
  resumeSaveEnrichment,
  resumeSaveFetch,
} from "~/features/page-interactions/utils/resume-save-stages";
import { resumeContentIndexingEffect } from "~/features/search/utils/resume-content-indexing";
import type { FunctionHandlerDeps } from "../handlers/types";
import { attempt } from "../utils/attempt";

/**
 * Stages hand work to the background. The recovery of one request collects
 * that work, so the next stage and the next request start after it.
 */
function createTaskCollector(
  deps: FunctionHandlerDeps,
  processingRequestId: string,
) {
  const tasks = new Set<Promise<unknown>>();
  const tracker: NonNullable<FunctionHandlerDeps["backgroundTaskTracker"]> = {
    track: (entry) => {
      deps.backgroundTaskTracker?.track(entry);
      const { promise, functionName, contextLabel } = entry;
      const task = promise
        .catch((error: unknown) => {
          deps.services.backendSentry.captureException(error, {
            context: "content-processing-recovery:background-task",
            extras: { processingRequestId, functionName, contextLabel },
          });
        })
        .finally(() => tasks.delete(task));
      tasks.add(task);
    },
  };
  const finish = Effect.promise(async () => {
    while (tasks.size > 0) await Promise.all(tasks);
  });
  return { tracker, finish };
}

/** The work of each stage of a saved item, for the recovery and for the queue. */
export function createStageOperations(
  deps: FunctionHandlerDeps,
  events: { onTranscriptionWait?: () => void } = {},
): ContentProcessingStageOperations & {
  asOwner: (request: ContentProcessingRequestRow) => FunctionHandlerDeps;
} {
  const asOwner = (request: ContentProcessingRequestRow) => ({
    ...deps,
    userId: request.user_id,
    isServiceRequest: true,
  });
  const resumeStage = (
    request: ContentProcessingRequestRow,
    stage: ContentProcessingStage,
  ): Effect.Effect<void, unknown> => {
    const { tracker, finish } = createTaskCollector(deps, request.id);
    // Nested handlers create fresh dependencies. Keep their work in this stage
    // so recovery cannot start indexing while enrichment is already doing it.
    const invoke = deps.invokeRegisteredFunction;
    const stageDeps: FunctionHandlerDeps = {
      ...asOwner(request),
      backgroundTaskTracker: tracker,
      invokeRegisteredFunction: invoke
        ? (name, input, options) =>
            invoke(name, input, { ...options, backgroundTaskTracker: tracker })
        : undefined,
    };
    const params = { request, deps: stageDeps };
    const resume = () => {
      switch (stage) {
        case "fetch":
          return resumeSaveFetch({
            ...params,
            save: saveContentEntityWithProcessingRequest,
          });
        case "enrichment":
          return resumeSaveEnrichment({ ...params, ...events });
        case "indexing":
          return resumeSaveIndexing(params);
        case "auto_tagging":
          return resumeSaveAutoTagging(params);
      }
    };
    return resume().pipe(Effect.ensuring(finish));
  };

  return {
    asOwner,
    resumeStage,
    failStage: (request, stage, error) =>
      Effect.tryPromise({
        try: () => {
          // Failed tagging must not stop the indexing of the content.
          const markFailed =
            stage === "auto_tagging"
              ? markContentProcessingStageFailedAndContinue
              : markContentProcessingStageFailed;
          return markFailed({ deps, requestId: request.id, stage, error });
        },
        catch: (cause) => cause,
      }).pipe(
        Effect.andThen(
          recordSaveFailure({ deps: asOwner(request), request, error }),
        ),
      ),
  };
}

function resumeSaveIndexing(params: {
  request: ContentProcessingRequestRow;
  deps: FunctionHandlerDeps;
}): Effect.Effect<void, unknown> {
  const { deps, request } = params;
  return Effect.gen(function* () {
    const resumed = yield* resumeContentIndexingEffect({
      deps,
      processingRequestId: request.id,
    });
    if (!resumed) {
      const current = yield* attempt(() =>
        deps.storage.contentProcessing.loadRequest(request.id),
      );
      // The indexing ended by itself after the recovery read the request.
      if (
        current &&
        (current.overall_status !== "running" ||
          !["pending", "running"].includes(current.indexing_status))
      ) {
        return;
      }
      return yield* Effect.fail(
        new Error("The saved content no longer exists. Save the item again."),
      );
    }
  });
}
