import { reuseSavedYoutubeEntity } from "../utils/reuse-saved-youtube-entity";
import { acknowledgeSave } from "../../core/utils/stored-save-error";
import { Effect } from "effect";
import { assertUserCanWrite } from "@app/common/features/core/utils/read-only-demo-error";
import { ContentProcessingPendingError } from "~/features/content-processing/types";
import { holdContentProcessingEffect } from "~/features/core/utils/content-processing-ownership";
import { attempt, attemptSync } from "../../core/utils/attempt";
import { runBoundaryEffect } from "../../core/utils/boundary-effect";
import { getErrorMessage } from "../../core/utils/error-message";
import { assertAuthenticatedSaveContentRequest } from "../utils/assert-authenticated-save-content-request";
import { authorizeSave, withoutShareLink } from "../utils/authorize-save";
import { assertNoNestedUnsavedReferences } from "../utils/assert-no-nested-unsaved-references";
import { assertSaveContentItemReplayPayload } from "../utils/assert-save-content-item-replay-payload";
import { fetchPublicUrlContent } from "../utils/fetch-public-url-content";
import { getFailureFallbackEntity } from "../utils/get-failure-fallback-entity";
import { getFailureTrackingEntityId } from "../utils/get-failure-tracking-entity-id";
import { getReturnedContentEntityId } from "~/features/core/utils/get-returned-content-entity-id";
import { getSaveContentProcessingRequestSource } from "../utils/get-save-content-processing-request-source";
import { getClaimedPayload } from "../utils/get-claimed-payload";
import { resolveSourcePage } from "../utils/resolve-source-page";
import { resolveSaveAfterRequest } from "../utils/resolve-save-after-request";
import { hydrateSaveOutputTranscripts } from "../utils/hydrate-save-output-transcripts";
import { isForcedRetryProcessingPayload } from "../utils/is-forced-retry-processing-payload";
import { isProcessQueuedSaveContentBulkImportItemInput } from "../utils/is-process-queued-save-content-bulk-import-item-input";
import { isSaveContentBatchInput } from "../utils/is-save-content-batch-input";
import { isSaveContentUrlInput } from "~/features/core/utils/is-save-content-url-input";
import { normalizeSaveContentItem } from "../utils/normalize-save-content-item";
import { processQueuedSaveContentBulkImportItemCommand } from "../utils/process-queued-save-content-bulk-import-item-command";
import { saveContentEntityCore } from "../utils/save-content-entity-core";
import {
  type ContentEntity,
  type FunctionHandlerDeps,
  type ProcessQueuedSaveContentBulkImportItemInput,
  type ProcessQueuedSaveContentBulkImportItemOutput,
  type RetryFailedSaveContentProcessingRequestInput,
  type SaveContentBatchInput,
  type SaveContentBatchOutput,
  type SaveContentFunctionInput,
  type SaveContentFunctionOutput,
  type SaveContentInput,
  type SaveContentItemInput,
  type SaveContentOutput,
  type SaveContentReceiptOutput,
  type SaveContentUrlInput,
  type SaveContentUrlOutput,
} from "../utils/save-content-entity-shared";
import { withProcessingFailureRecord } from "../utils/with-processing-failure-record";
import { withStoredSaveContent } from "../utils/with-stored-save-content";
import { claimSaveRequest } from "../utils/run-in-save-turn";
import { withForcedRetryProcessing } from "~/features/core/utils/with-forced-retry-processing";
import type {
  SaveContentInputInternal,
  SaveContentEntityOperation,
  SaveContentEntityWithProcessingRequestOperation,
  SaveContentEntityOptions,
} from "./types";
import { SaveInsufficientCreditsError } from "@app/common/features/entitlements/types";
import { isProviderNotConfiguredError } from "@app/common/features/self-hosting/types";
import { ContentEntityNotSavableError } from "@app/common/features/page-interactions/utils/content-entity-not-savable-error";
import { StaleAnnotationConflictError } from "@app/common/features/annotations/types";
import {
  ensureSocialProviderConfiguredForSave,
  runBulkImportBatchWithSocialProviderGuard,
} from "../utils/assert-social-provider-configured";

export function saveContentEntity(
  payload: SaveContentUrlInput,
  deps: FunctionHandlerDeps,
  options?: SaveContentEntityOptions,
): Promise<SaveContentUrlOutput>;

export function saveContentEntity(
  payload: SaveContentInputInternal,
  deps: FunctionHandlerDeps,
  options?: SaveContentEntityOptions,
): Promise<SaveContentOutput>;

export function saveContentEntity(
  payload: SaveContentInputInternal,
  deps: FunctionHandlerDeps,
  options?: SaveContentEntityOptions,
): Promise<SaveContentOutput | SaveContentUrlOutput> {
  return runBoundaryEffect(saveContentEntityEffect(payload, deps, options));
}

function saveContentEntityEffect(
  payload: SaveContentInputInternal,
  deps: FunctionHandlerDeps,
  options: SaveContentEntityOptions = {},
): Effect.Effect<SaveContentOutput | SaveContentUrlOutput, unknown> {
  return Effect.gen(function* () {
    const stored = withoutShareLink(payload);
    const { contentProcessing } = deps.pageInteractionsRuntimeWorkflow;
    const source =
      options.source ?? getSaveContentProcessingRequestSource(payload);
    const processingRequest = options.waitsForSameItem
      ? yield* claimSaveRequest(
          deps.services,
          contentProcessing.createSaveRequestTurn({
            deps,
            payload: stored,
            source,
            isContained: options.isAuthorized,
          }),
        )
      : yield* attempt(() =>
          contentProcessing.createContentProcessingRequest({
            deps,
            payload: stored,
            source,
            retryFailedMatchingPayload: true,
          }),
        );

    return yield* hydrateTranscripts(
      yield* runSaveRequest({
        payload: getClaimedPayload(payload, processingRequest),
        deps,
        processingRequestId: processingRequest.id,
        isAuthorized: options.isAuthorized,
        // The save around a contained item already has its content.
        isStored: options.waitsForSameItem && !options.isAuthorized,
      }),
      deps,
    );
  });
}

function hydrateTranscripts<
  Output extends SaveContentOutput | SaveContentUrlOutput,
>(output: Output, deps: FunctionHandlerDeps): Effect.Effect<Output, unknown> {
  return hydrateSaveOutputTranscripts(output, deps);
}

export function saveContentEntityWithProcessingRequest(
  params: SaveRequest,
): Promise<SaveContentOutput | SaveContentUrlOutput> {
  return runBoundaryEffect(runSaveRequest({ ...params, isStored: true }));
}

type SaveRequest =
  Parameters<SaveContentEntityWithProcessingRequestOperation>[0] & {
    isAuthorized?: boolean;
    isStored?: boolean;
  };

/** Saves an item that an authorized save contains. */
const saveContainedEntity = ((
  payload: SaveContentInputInternal,
  deps: FunctionHandlerDeps,
  options?: SaveContentEntityOptions,
) =>
  saveContentEntity(payload, deps, {
    ...options,
    // A quoted post stays outside the library, so it needs no turn.
    waitsForSameItem: !payload.skipUserLibrary,
    isAuthorized: true,
  })) as SaveContentEntityOperation;

const saveClientEntity = ((
  payload: SaveContentInputInternal,
  deps: FunctionHandlerDeps,
) =>
  saveContentEntity(payload, deps, {
    waitsForSameItem: true,
  })) as SaveContentEntityOperation;

/** An accepted save runs to its end, so that its request shows the outcome. */
function runSaveRequest(
  params: SaveRequest,
): Effect.Effect<SaveContentOutput | SaveContentUrlOutput, unknown> {
  const { deps, payload, processingRequestId } = params;
  const work = Effect.gen(function* () {
    const resolved = yield* resolveSourcePage(
      yield* resolveSaveAfterRequest(params),
      params,
      retryFailedSaveContentProcessingRequest,
    );
    if (!params.isAuthorized || "sourcePage" in resolved) {
      const authorized = yield* authorizeSave(resolved, deps);
      if (payload.publicToken && processingRequestId) {
        yield* deps.pageInteractionsRuntimeWorkflow.contentProcessing.storeSavePayload(
          deps,
          processingRequestId,
          withoutShareLink(
            payload,
            (authorized as SaveContentInputInternal).grantedShareId,
          ),
        );
      }
    }
    const run = saveOwnedContentEntity({ ...params, payload: resolved });
    return yield* params.isStored
      ? withStoredSaveContent({ deps, payload, work: run })
      : run;
  });
  return holdContentProcessingEffect({
    deps,
    requestId: processingRequestId,
    work: withProcessingFailureRecord({
      deps,
      processingRequestId,
      work,
    }),
  }).pipe(
    Effect.tapError((error) =>
      Effect.sync(() => acknowledgeSave(error, processingRequestId)),
    ),
    Effect.uninterruptible,
  );
}

function saveOwnedContentEntity(
  params: SaveRequest,
): Effect.Effect<SaveContentOutput | SaveContentUrlOutput, unknown> {
  const { deps, processingRequestId } = params;
  const workflow = deps.pageInteractionsRuntimeWorkflow;
  return Effect.gen(function* () {
    const { payload } = params;
    const savedVideo = yield* reuseSavedYoutubeEntity(payload, deps);
    if (savedVideo) {
      const request = {
        deps,
        requestId: processingRequestId,
        contentEntityId: getReturnedContentEntityId(savedVideo.entity),
        contentType: savedVideo.entity.type,
      };
      const { contentProcessing } = workflow;
      yield* attempt(() =>
        contentProcessing.markContentProcessingStageCompleted({
          ...request,
          stage: "fetch",
        }),
      );
      // This save starts no other stage, so nobody may wait for one.
      yield* attempt(() =>
        contentProcessing.markContentProcessingPipelineCompleted(request),
      );
      return { ...savedVideo, jobId: processingRequestId };
    }
    yield* ensureSocialProviderConfiguredForSave(payload, deps);
    if (isForcedRetryProcessingPayload(payload)) {
      yield* attempt(() =>
        workflow.contentProcessing.patchContentProcessingResult({
          deps,
          requestId: processingRequestId,
          resultPatch: { asyncProcessing: { forced: true, reason: "retry" } },
        }),
      );
    }

    if (isSaveContentUrlInput(payload)) {
      const result = yield* workflow.saveContentUrl({
        payload,
        deps,
        processingRequestId,
        save: (input, savedPage) =>
          saveContentEntityCore({
            payload: input,
            deps,
            processingRequestId,
            pageContentValidated: true,
            savedPage,
            saveContentEntity: saveContainedEntity,
          }),
        fetchPublicUrlContent,
      });
      return { ...result, jobId: processingRequestId };
    }

    assertNoNestedUnsavedReferences(payload);
    const result = yield* saveContentEntityCore({
      payload,
      deps,
      processingRequestId,
      saveContentEntity: saveContainedEntity,
    });
    return { ...result, jobId: processingRequestId };
  });
}

function retryFailedSaveContentProcessingRequest(
  input: RetryFailedSaveContentProcessingRequestInput,
  deps: FunctionHandlerDeps,
): Effect.Effect<SaveContentOutput, unknown> {
  const { userId } = deps;
  return Effect.gen(function* () {
    const { contentProcessing } = deps.pageInteractionsRuntimeWorkflow;
    const request = yield* attempt(() =>
      contentProcessing.loadContentProcessingRequest({
        deps,
        requestId: input.processingRequestId,
      }),
    );
    if (!userId || !request || request.user_id !== userId) {
      return yield* Effect.fail(
        new Error("Failed save request is no longer retryable"),
      );
    }

    const payload = yield* attemptSync(() => {
      const stored: unknown = request.original_payload;
      assertSaveContentItemReplayPayload(stored);
      return stored;
    });
    yield* claimSaveRequest(
      deps.services,
      contentProcessing.createFailedSaveRetryTurn({ deps, request, userId }),
    );

    return yield* hydrateTranscripts(
      yield* runSaveRequest({
        payload: withForcedRetryProcessing(payload),
        deps,
        processingRequestId: request.id,
        isStored: true,
      }),
      deps,
    );
  });
}

function assertCanSaveContent(deps: FunctionHandlerDeps): void {
  assertAuthenticatedSaveContentRequest(deps);
  assertUserCanWrite(deps.userId);
}

function saveAuthorizedContentBatch(params: {
  payload: SaveContentBatchInput;
  deps: FunctionHandlerDeps;
}): Effect.Effect<SaveContentBatchOutput, unknown> {
  const { deps } = params;
  const payload = {
    ...params.payload,
    items: params.payload.items.map((item) =>
      normalizeSaveContentItem({ item, deps }),
    ),
  };
  return runBulkImportBatchWithSocialProviderGuard({
    payload,
    deps,
    saveClientEntity,
  });
}

export function saveContentBatch(params: {
  payload: SaveContentBatchInput;
  deps: FunctionHandlerDeps;
}): Promise<SaveContentBatchOutput> {
  assertCanSaveContent(params.deps);
  return runBoundaryEffect(saveAuthorizedContentBatch(params));
}

export function saveContentEntityFunction(
  payload: SaveContentItemInput & { responseMode: "receipt" },
  deps: FunctionHandlerDeps,
): Promise<SaveContentReceiptOutput>;

export function saveContentEntityFunction(
  payload: SaveContentUrlInput,
  deps: FunctionHandlerDeps,
): Promise<SaveContentUrlOutput>;

export function saveContentEntityFunction(
  payload: SaveContentInput,
  deps: FunctionHandlerDeps,
): Promise<SaveContentOutput>;

export function saveContentEntityFunction(
  payload: ProcessQueuedSaveContentBulkImportItemInput,
  deps: FunctionHandlerDeps,
): Promise<ProcessQueuedSaveContentBulkImportItemOutput>;

export function saveContentEntityFunction(
  payload: SaveContentBatchInput,
  deps: FunctionHandlerDeps,
): Promise<SaveContentBatchOutput>;

export function saveContentEntityFunction(
  payload: RetryFailedSaveContentProcessingRequestInput,
  deps: FunctionHandlerDeps,
): Promise<SaveContentOutput>;

export function saveContentEntityFunction(
  payload: SaveContentFunctionInput,
  deps: FunctionHandlerDeps,
): Promise<SaveContentFunctionOutput> {
  return runBoundaryEffect(runSaveFunction(payload, deps));
}

function runSaveFunction(
  payload: SaveContentFunctionInput,
  deps: FunctionHandlerDeps,
): Effect.Effect<SaveContentFunctionOutput, unknown> {
  return Effect.gen(function* () {
    if (isProcessQueuedSaveContentBulkImportItemInput(payload)) {
      return yield* processQueuedSaveContentBulkImportItemCommand(
        payload,
        deps,
        saveContentEntityWithProcessingRequest,
      );
    }

    assertCanSaveContent(deps);

    if (
      "action" in payload &&
      payload.action === "retryFailedSaveContentProcessingRequest"
    ) {
      return yield* retryFailedSaveContentProcessingRequest(payload, deps);
    }

    if (isSaveContentBatchInput(payload)) {
      return yield* saveAuthorizedContentBatch({ payload, deps });
    }

    const item = normalizeSaveContentItem({ item: payload, deps });
    if (item.responseMode === "receipt") {
      const stored = withoutShareLink(item);
      const { publicToken } = item;
      return yield* attempt(() =>
        deps.pageInteractionsRuntimeWorkflow.saveContentEntityReceipt(
          stored,
          deps,
          // This run still has the link. Only a retry depends on the grant.
          ({ payload: claimed, ...run }) =>
            saveContentEntityWithProcessingRequest({
              ...run,
              payload: publicToken ? { ...claimed, publicToken } : claimed,
            }),
        ),
      );
    }
    return yield* saveItem(item, deps);
  });
}

/** Saves one item and keeps the list of failed links of the user current. */
function saveItem(
  payload: SaveContentItemInput,
  deps: FunctionHandlerDeps,
): Effect.Effect<SaveContentOutput | SaveContentUrlOutput, unknown> {
  const { failureInbox } = deps.pageInteractionsRuntimeWorkflow;
  const recordFailure = (error: unknown) => {
    const entityId = isSaveContentUrlInput(payload)
      ? undefined
      : getFailureTrackingEntityId(payload);
    if (
      error instanceof ContentProcessingPendingError ||
      // The list would show the address of the item of the other account.
      error instanceof ContentEntityNotSavableError ||
      error instanceof StaleAnnotationConflictError ||
      isProviderNotConfiguredError(error, "social") ||
      !deps.userId ||
      !entityId
    ) {
      return Effect.void;
    }
    return attempt(async () =>
      failureInbox.recordAsyncIngestionFailure({
        entityId,
        userId: deps.userId,
        fallbackEntity: isSaveContentUrlInput(payload)
          ? null
          : getFailureFallbackEntity(payload),
        failureCode:
          error instanceof SaveInsufficientCreditsError
            ? error.errorCode
            : "save-content-entity-failed",
        failureMessage: await getErrorMessage(error),
      }),
    );
  };
  return Effect.gen(function* () {
    const result = yield* saveContentEntityEffect(payload, deps, {
      waitsForSameItem: true,
    });
    const entityId = isSaveContentUrlInput(payload)
      ? getReturnedContentEntityId(result.entity)
      : getFailureTrackingEntityId(payload, result.entity);
    if (entityId) {
      yield* attempt(() =>
        failureInbox.clearAsyncIngestionFailure({
          entityId,
          userId: deps.userId,
          fallbackEntity: isSaveContentUrlInput(payload)
            ? (result.entity as Partial<ContentEntity> &
                Pick<ContentEntity, "type">)
            : getFailureFallbackEntity(payload),
        }),
      );
    }
    return result;
  }).pipe(
    Effect.catchDefect((defect) => Effect.fail(defect)),
    Effect.tapError(recordFailure),
  );
}
