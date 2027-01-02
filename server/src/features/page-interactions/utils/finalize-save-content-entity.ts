import { ContentProcessingPendingError } from "~/features/content-processing/types";
import {
  RecordedImageEnrichmentError,
  withProcessingFailureRecord,
} from "./with-processing-failure-record";
import { Effect, Result } from "effect";
import { needsRequiredMediaEnrichment } from "@app/common/features/core/utils/content/required-media-ready";
import type { RecoverableEnrichContentOutput } from "../../core/utils/deferred-enrichment";
import { attempt } from "../../core/utils/attempt";
import { runBoundaryEffect } from "../../core/utils/boundary-effect";
import { getContentEntityById } from "./get-content-entity-by-id";
import type { InitializedPdfSave } from "./initialize-pdf-save";
import { invokeEnrichContentFunction } from "./invoke-enrich-content-function";
import { isDrawingSelectorSave } from "./is-drawing-selector-save";
import { isPdfReadyForAutoTagging } from "./is-pdf-ready-for-auto-tagging";
import type { SaveContentProcessingPlan } from "./plan-save-content-processing";
import type { QueuedMediaTranscription } from "./queue-save-content-media-transcription";
import type {
  ContentEntity,
  FunctionHandlerDeps,
  SavedContentEntity,
} from "./save-content-entity-shared";
import { startSavedContentIndexing } from "./start-saved-content-indexing";
import { scheduleBackgroundSaveTask } from "./schedule-background-save-task";
import { scheduleAutoTagContentInvocation } from "./schedule-auto-tag-content-invocation";
import type { SaveContentAutoTagging } from "./start-save-content-auto-tagging";
import { autoTagSavedContent } from "./start-save-content-auto-tagging";
import type { SaveContentInputInternal } from "../logic/types";

// Several long videos of one post are transcribed one after the other. No
// caller waits here, so the wait lasts as long as the transcription can.
export const BACKGROUND_TRANSCRIPTION_WAIT = {
  timeoutMs: 6 * 60 * 60 * 1000,
  pollIntervalMs: 5_000,
};

export type FinalizeSaveContentParams = {
  payload: SaveContentInputInternal;
  contentType: string;
  contentEntityId: string;
  entityData: Partial<ContentEntity>;
  /** The entity of the reply before the processing. */
  entity: SavedContentEntity;
  processingRequestId?: string;
  authUserId: string;
  savedLibraryId: string | undefined;
  persistedExistingTwitterEntity: ContentEntity | null;
  enrichReason: "insert" | "update";
  isPdfContent: boolean;
  pdfJobId: InitializedPdfSave["jobId"] | undefined;
  needsAwaitedRequiredMediaEnrichment: boolean;
  shouldWaitForEnrichment: boolean;
  plan: SaveContentProcessingPlan;
  mediaTranscription: QueuedMediaTranscription;
  autoTagging: SaveContentAutoTagging;
  deps: FunctionHandlerDeps;
};

/** Runs, schedules or skips the processing. Returns the entity of the reply. */
export function finalizeSaveContentEntity(
  params: FinalizeSaveContentParams,
): Effect.Effect<SavedContentEntity, unknown> {
  return Effect.gen(function* () {
    const { payload, entity, plan } = params;
    if (params.isPdfContent) {
      yield* finalizePdfSave(params);
      return entity;
    }
    if (params.shouldWaitForEnrichment && !plan.shouldSkipAsyncProcessing) {
      yield* waitForActiveRequest(params);
      return yield* enrichSavedContentAndWait(params);
    }
    if (
      !plan.shouldSkipAsyncProcessing &&
      !payload.skipEnrichmentScheduling &&
      !isDrawingSelectorSave(params.entityData)
    ) {
      if (plan.activeProcessingRequest) {
        scheduleBackgroundSaveTask({
          ...params,
          work: withProcessingFailureRecord({
            ...params,
            work: Effect.andThen(
              // No caller waits here, and nothing else starts this work.
              waitForActiveRequest(params, BACKGROUND_TRANSCRIPTION_WAIT),
              Effect.sync(() => queueSavedContentEnrichment(params)),
            ),
          }),
        });
      } else {
        queueSavedContentEnrichment(params);
      }
      return entity;
    }
    yield* finalizeSaveWithoutEnrichment(params);
    return entity;
  });
}

/**
 * The active request ends first, so that its older read of the page does not
 * replace the new content in the search index.
 */
function waitForActiveRequest(
  { plan: { activeProcessingRequest }, deps }: FinalizeSaveContentParams,
  limits: Partial<typeof BACKGROUND_TRANSCRIPTION_WAIT> = {},
): Effect.Effect<void, unknown> {
  if (!activeProcessingRequest) return Effect.void;
  return attempt(() =>
    deps.pageInteractionsRuntimeWorkflow.contentProcessing.waitForContentProcessingStage(
      {
        ...limits,
        deps,
        requestId: activeProcessingRequest.id,
        stage: "indexing",
      },
    ),
  ).pipe(
    // The other request reports its own failure, and then it has ended. While
    // it is still pending, this save stays pending too.
    Effect.catchIf(
      (error) => !(error instanceof ContentProcessingPendingError),
      (error) =>
        Effect.sync(() =>
          deps.services.logger.warn("The older processing of the page failed", {
            activeRequestId: activeProcessingRequest.id,
            error,
          }),
        ),
    ),
  );
}

function finalizePdfSave(
  params: FinalizeSaveContentParams,
): Effect.Effect<void, unknown> {
  return Effect.gen(function* () {
    const {
      contentType,
      entity: responseEntity,
      processingRequestId,
      authUserId,
      mediaTranscription,
      deps,
    } = params;
    const { contentProcessing } = deps.pageInteractionsRuntimeWorkflow;
    const skippedAutoTagging =
      yield* deps.pageInteractionsRuntimeWorkflow.preparation.completeAutoTaggingSkippedIfNoActiveRules(
        {
          userId: authUserId,
          processingRequestId,
        },
      );
    yield* attempt(() =>
      contentProcessing.markContentProcessingStageSkipped({
        deps,
        requestId: processingRequestId,
        stage: "enrichment",
        resultPatch: {
          pdfIngestion: {
            initialized: true,
            contentEntityId: responseEntity.contentEntityId,
            jobId: params.pdfJobId,
            autoTaggingDeferred:
              !skippedAutoTagging && !isPdfReadyForAutoTagging(responseEntity),
          },
        },
      }),
    );
    yield* finishWithoutIndexing(
      params,
      Effect.gen(function* () {
        if (!skippedAutoTagging && isPdfReadyForAutoTagging(responseEntity)) {
          scheduleAutoTagContentInvocation({
            deps,
            contentEntityId: responseEntity.contentEntityId,
            contentType,
            userId: authUserId,
            processingRequestId,
          });
        }
        yield* mediaTranscription.trigger();
      }),
    );
  });
}

function enrichSavedContentAndWait(
  params: FinalizeSaveContentParams,
): Effect.Effect<SavedContentEntity, unknown> {
  return Effect.gen(function* () {
    const {
      payload,
      contentType,
      contentEntityId,
      processingRequestId,
      authUserId,
      mediaTranscription,
      deps,
    } = params;
    const { contentProcessing } = deps.pageInteractionsRuntimeWorkflow;
    const { isNew, isUpdate } = params.entity;
    const ownsTranscription = mediaTranscription.requestIds.length > 0;
    let responseEntity = params.entity;
    const enrichResult: RecoverableEnrichContentOutput | null =
      yield* invokeEnrichContentFunction({
        deps,
        contentEntityId,
        contentType,
        reason: params.enrichReason,
        waitForEnrichment: true,
        waitForIndexing: payload.waitForIndexing,
        deferIndexing: ownsTranscription,
        deferProcessingStageCompletion: ownsTranscription,
        skipMediaTranscription: ownsTranscription,
        skipBilling: payload.skipBilling,
        processingRequestId,
      });

    if (ownsTranscription) {
      yield* mediaTranscription.completeParentEnrichment({
        indexNow: payload.waitForIndexing,
      });
    }

    if (enrichResult?.entity) {
      responseEntity = {
        ...responseEntity,
        ...enrichResult.entity,
        id: deps.userId ? contentEntityId : undefined,
        contentEntityId,
        isNew,
        isUpdate,
      } as SavedContentEntity;
    } else {
      return yield* Effect.fail(
        new Error(
          `Failed to resolve required enrichment for content entity ${contentEntityId}`,
        ),
      );
    }
    if (ownsTranscription && authUserId) {
      const enrichedEntity = yield* attempt(() =>
        getContentEntityById({
          deps,
          userId: authUserId,
          contentEntityId,
        }),
      );
      if (enrichedEntity) {
        responseEntity = {
          ...responseEntity,
          ...enrichedEntity,
          id: contentEntityId,
          contentEntityId,
          isNew,
          isUpdate,
        } as SavedContentEntity;
      }
    }

    if (
      params.needsAwaitedRequiredMediaEnrichment &&
      needsRequiredMediaEnrichment(responseEntity, {
        allowUnavailableTranscripts: false,
      })
    ) {
      if (
        enrichResult?.indexedWithoutImageDescriptions &&
        enrichResult.recoverableError
      ) {
        return yield* Effect.fail(
          new RecordedImageEnrichmentError(
            `Required media enrichment is incomplete for content entity ${contentEntityId}`,
          ),
        );
      }
      return yield* Effect.fail(
        new Error(
          `Required media enrichment is incomplete for content entity ${contentEntityId}`,
        ),
      );
    }
    yield* attempt(() =>
      contentProcessing.waitForContentProcessingStage({
        deps,
        requestId: processingRequestId,
        stage: "enrichment",
        expectedImageFailure: enrichResult?.indexedWithoutImageDescriptions
          ? enrichResult.recoverableError?.message.trim()
          : undefined,
      }),
    );
    if (payload.waitForIndexing) {
      yield* attempt(() =>
        contentProcessing.waitForContentProcessingStage({
          deps,
          requestId: processingRequestId,
          stage: "indexing",
        }),
      );
    }
    return responseEntity;
  });
}

/** The queue in the workers enriches a save that has a request. */
function queueSavedContentEnrichment(params: FinalizeSaveContentParams): void {
  const { deps, processingRequestId } = params;
  if (processingRequestId) {
    deps.pageInteractionsRuntimeWorkflow.queueContentProcessing({
      deps,
      processingRequestId,
    });
  } else {
    scheduleSavedContentEnrichment(params);
  }
}

/** Enriches in this process. */
export function scheduleSavedContentEnrichment(
  params: Pick<
    FinalizeSaveContentParams,
    | "payload"
    | "contentType"
    | "contentEntityId"
    | "processingRequestId"
    | "enrichReason"
    | "mediaTranscription"
    | "deps"
  > & { onTranscriptionWait?: () => void },
): void {
  const {
    payload,
    contentType,
    contentEntityId,
    processingRequestId,
    mediaTranscription,
    deps,
  } = params;
  const ownsTranscription = mediaTranscription.requestIds.length > 0;
  deps.pageInteractionsRuntimeWorkflow.scheduleEnrichContentInvocation({
    deps,
    contentEntityId,
    contentType,
    reason: params.enrichReason,
    skipMediaTranscription: ownsTranscription,
    deferIndexing: ownsTranscription,
    deferProcessingStageCompletion: ownsTranscription,
    skipBilling: payload.skipBilling,
    processingRequestId,
    afterEnrichment: ownsTranscription
      ? () => {
          params.onTranscriptionWait?.();
          return runBoundaryEffect(
            mediaTranscription.completeParentEnrichment({
              wait: BACKGROUND_TRANSCRIPTION_WAIT,
            }),
          );
        }
      : undefined,
  });
}

function finalizeSaveWithoutEnrichment(
  params: FinalizeSaveContentParams,
): Effect.Effect<void, unknown> {
  return Effect.gen(function* () {
    const {
      payload,
      contentType,
      contentEntityId,
      processingRequestId,
      plan,
      mediaTranscription,
      autoTagging,
      deps,
    } = params;
    const { activeProcessingRequest } = plan;
    const { contentProcessing } = deps.pageInteractionsRuntimeWorkflow;
    if (mediaTranscription.requestIds.length > 0) {
      yield* attempt(() =>
        contentProcessing.markContentProcessingStageRunning({
          deps,
          requestId: processingRequestId,
          stage: "enrichment",
        }),
      );
      yield* mediaTranscription.completeParentEnrichment({
        indexNow: payload.waitForIndexing,
      });
      return;
    }
    const shouldRetryUnindexedExistingEntity =
      !payload.skipEnrichmentScheduling &&
      !isDrawingSelectorSave(params.entityData) &&
      !plan.shouldSkipIndexedExistingContentEntityProcessing &&
      activeProcessingRequest == null;
    yield* attempt(() =>
      contentProcessing.markContentProcessingStageSkipped({
        deps,
        requestId: processingRequestId,
        stage: "enrichment",
        resultPatch: {
          asyncProcessing: {
            skipped: !shouldRetryUnindexedExistingEntity,
            ...(activeProcessingRequest
              ? {
                  reason: "active-processing-request",
                  requestId: activeProcessingRequest.id,
                  currentStage: activeProcessingRequest.current_stage,
                }
              : plan.shouldSkipIndexedExistingContentEntityProcessing
                ? {
                    reason: "existing-content-entity-indexed",
                  }
                : shouldRetryUnindexedExistingEntity
                  ? {
                      reason: "retry-unindexed-existing-content-entity",
                    }
                  : {}),
          },
        },
      }),
    );
    const lastSteps = Effect.gen(function* () {
      if (
        activeProcessingRequest &&
        autoTagging.mustWaitForMedia &&
        processingRequestId
      ) {
        // The queue tags this save after the other one added the media.
        deps.pageInteractionsRuntimeWorkflow.queueContentProcessing({
          deps,
          processingRequestId,
        });
      } else if (!autoTagging.handledAfterFetch) {
        yield* autoTagSavedContent(params);
      }
      yield* mediaTranscription.trigger();
    });
    if (shouldRetryUnindexedExistingEntity) {
      startSavedContentIndexing({
        ...params,
        indexNow: payload.waitForIndexing,
      });
      if (payload.waitForIndexing) {
        yield* attempt(() =>
          contentProcessing.waitForContentProcessingStage({
            deps,
            requestId: processingRequestId,
            stage: "indexing",
          }),
        );
      }
      yield* lastSteps;
    } else {
      yield* finishWithoutIndexing(params, lastSteps);
    }
  });
}

/**
 * The last steps do not need the search update, so they also run when it
 * fails. The save then still fails: the clients repeat a rejected save, and
 * nothing else repeats the update.
 */
function finishWithoutIndexing(
  params: FinalizeSaveContentParams,
  lastSteps: Effect.Effect<void, unknown>,
): Effect.Effect<void, unknown> {
  const { deps, processingRequestId: requestId } = params;
  const { contentProcessing } = deps.pageInteractionsRuntimeWorkflow;
  const stage = "indexing";
  return Effect.gen(function* () {
    const update = yield* Effect.result(syncLibraryUsersToSearchIndex(params));
    yield* attempt(() =>
      Result.isSuccess(update)
        ? contentProcessing.markContentProcessingStageSkipped({
            deps,
            requestId,
            stage,
          })
        : contentProcessing.markContentProcessingStageFailed({
            deps,
            requestId,
            stage,
            error: update.failure,
          }),
    );
    yield* lastSteps;
    if (Result.isFailure(update)) return yield* Effect.fail(update.failure);
  });
}

// A save that does not index (already-indexed shared content, an
// indexing run already in progress, a PDF) still adds this user's library
// row, so the content's Qdrant points need the new library users now.
function syncLibraryUsersToSearchIndex(
  params: FinalizeSaveContentParams,
): Effect.Effect<void, unknown> {
  return Effect.gen(function* () {
    const {
      contentType,
      contentEntityId,
      savedLibraryId,
      persistedExistingTwitterEntity,
      deps,
    } = params;
    if (params.payload.skipUserLibrary) return;
    if (
      savedLibraryId &&
      (contentType === "twitter" || contentType === "linkedin")
    ) {
      yield* attempt(() =>
        deps.socialSaveWorkflow.syncSavedSocialPostTargets({
          deps,
          postId: contentEntityId,
          libraryId: savedLibraryId,
          tweet:
            params.plan.hasExistingContentEntityIndexingDone &&
            persistedExistingTwitterEntity?.type === "twitter"
              ? persistedExistingTwitterEntity
              : undefined,
        }),
      );
    }
    yield* deps.pageInteractionsRuntimeWorkflow.syncSearchContentUserIds({
      deps,
      contentId: contentEntityId,
    });
  });
}
