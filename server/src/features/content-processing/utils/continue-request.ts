import { Effect, Schedule } from "effect";
import type { FunctionHandlerDeps } from "../../core/handlers/types";
import { attempt } from "../../core/utils/attempt";
import type { ContentProcessingRequestRow } from "../storage/types";
import {
  ContentProcessingPendingError,
  type ContentProcessingStage,
} from "../types";

/** After this, an open fetch fails, and a save that only misses its tags ends. */
export const RECOVERY_WINDOW_MS = 24 * 60 * 60 * 1000;
/** Counts the first run too, so work that crashes the process cannot loop. */
export const MAX_STAGE_ATTEMPTS = 3;
export const PROCESSING_DATABASE_RETRY = {
  times: 3,
  schedule: Schedule.exponential("500 millis"),
};
const STAGES: ContentProcessingStage[] = [
  "fetch",
  "enrichment",
  "indexing",
  "auto_tagging",
];

export type RequestOutcome = "resumed" | "skipped" | "failed";

export interface ContentProcessingStageOperations {
  /** Does the work of one open stage, including the work that it starts. */
  resumeStage: (
    request: ContentProcessingRequestRow,
    stage: ContentProcessingStage,
  ) => Effect.Effect<void, unknown>;
  failStage: (
    request: ContentProcessingRequestRow,
    stage: ContentProcessingStage,
    error: unknown,
  ) => Effect.Effect<void, unknown>;
}

type ContinueParams = {
  requestId: string;
  operations: ContentProcessingStageOperations;
  storage: Pick<FunctionHandlerDeps["storage"], "contentProcessing">;
  /** Whether the caller may do this open stage now. */
  canContinue: (
    request: ContentProcessingRequestRow,
    stage: ContentProcessingStage,
    isFirst: boolean,
  ) => boolean;
  report: (
    error: unknown,
    step: string,
    extras: Record<string, string>,
  ) => Effect.Effect<void>;
};

export function isStageOpen(status: string): boolean {
  return status === "pending" || status === "running";
}

export function getOpenStage(
  request: ContentProcessingRequestRow,
): ContentProcessingStage | null {
  if (request.overall_status !== "running") return null;
  return (
    STAGES.find((stage) => isStageOpen(request[`${stage}_status`])) ?? null
  );
}

function createStoppedError(attempts: number): Error {
  return new Error(
    `Saving stopped ${attempts} times before it finished. Save the item again to retry.`,
  );
}

export function loadProcessingRequest(
  storage: ContinueParams["storage"],
  requestId: string,
) {
  return attempt(() => storage.contentProcessing.loadRequest(requestId)).pipe(
    Effect.retry(PROCESSING_DATABASE_RETRY),
  );
}

/** Continues with the first open stage until none is left to continue. */
export function continueRequest(
  params: ContinueParams,
): Effect.Effect<RequestOutcome, unknown> {
  const { requestId, storage, operations, canContinue } = params;
  return Effect.gen(function* () {
    const continued = new Set<ContentProcessingStage>();
    let failed = false;
    for (;;) {
      const request = yield* loadProcessingRequest(storage, requestId);
      const stage = request && getOpenStage(request);
      if (!request || !stage || continued.has(stage)) break;
      if (!canContinue(request, stage, continued.size === 0)) break;
      // Tagging runs beside indexing and only a pending stage can start.
      if (request.auto_tagging_status === "running") {
        if (request.auto_tagging_attempts < MAX_STAGE_ATTEMPTS) {
          yield* attempt(() =>
            storage.contentProcessing.updateRequestIfUnchanged({
              requestId,
              updatedAt: request.updated_at,
              patch: { auto_tagging_status: "pending" },
            }),
          );
        } else {
          failed = true;
          yield* failStage(
            params,
            request,
            "auto_tagging",
            createStoppedError(request.auto_tagging_attempts),
          );
        }
        continue;
      }
      continued.add(stage);
      const attempts = request[`${stage}_attempts`];
      const isDone =
        attempts >= MAX_STAGE_ATTEMPTS
          ? yield* failStage(
              params,
              request,
              stage,
              createStoppedError(attempts),
            )
          : yield* operations.resumeStage(request, stage).pipe(
              Effect.as(true),
              Effect.catch((error) =>
                // The stage still runs elsewhere and reports its own end.
                error instanceof ContentProcessingPendingError
                  ? Effect.fail(error)
                  : failStage(params, request, stage, error),
              ),
            );
      if (!isDone) return "failed";
    }
    if (failed) return "failed";
    return continued.size > 0 ? "resumed" : "skipped";
  });
}

function failStage(
  { storage, operations, report }: ContinueParams,
  request: ContentProcessingRequestRow,
  stage: ContentProcessingStage,
  error: unknown,
): Effect.Effect<false, unknown> {
  return Effect.gen(function* () {
    yield* report(error, "stage", { processingRequestId: request.id, stage });
    const current = yield* loadProcessingRequest(storage, request.id);
    // Most stages already recorded their own failure.
    if (current && getOpenStage(current)) {
      yield* operations.failStage(current, stage, error);
    }
    return false as const;
  });
}
