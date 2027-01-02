import { storedSaveReceipt } from "../../core/utils/stored-save-error";
import { Effect } from "effect";
import { attempt, attemptSync, attemptWrite } from "../../core/utils/attempt";
import { Logic } from "@app/common/features/core/logic/logic";
import type { ClaimedSaveRequest } from "../../content-processing/types";
import type { FunctionHandlerDeps } from "../../core/handlers/types";
import {
  SAVE_CONTENT_BATCH_CONCURRENCY,
  SAVE_CONTENT_BULK_IMPORT_ENQUEUE_CONCURRENCY,
  SAVE_CONTENT_BULK_IMPORT_SOURCE,
  type SaveContentBatchInput,
  type SaveContentBatchOutput,
  type SaveContentBatchResult,
  type SaveContentItemInput,
  type SaveContentReceiptOutput,
} from "../utils/save-content-entity-shared";
import { assertReceiptModeCanRun } from "../utils/assert-receipt-mode-can-run";
import {
  runSaveContentBulkImportItem,
  type SaveContentBulkImportItemResult,
  type SaveContentBulkImportItemRun,
} from "../utils/run-save-content-bulk-import-item";
import { getClaimedPayload } from "../utils/get-claimed-payload";
import { getBatchSaveErrorMessage } from "../utils/get-batch-save-error-message";
import { getSaveContentProcessingRequestSource } from "../utils/get-save-content-processing-request-source";
import { mapMutationsWithConcurrencyEffect } from "../../core/utils/map-with-concurrency";
import { claimSaveRequest } from "../utils/run-in-save-turn";
import { scheduleReceiptModeSaveTask } from "../utils/schedule-receipt-mode-save-task";
import { summarizeSaveContentBulkImportChildren } from "../utils/summarize-save-content-bulk-import-children";
import {
  failSaveContentBulkImport,
  triggerSaveContentBulkImportRunner,
} from "../utils/trigger-save-content-bulk-import-runner";
import type {
  SaveContentEntityWithProcessingRequestOperation,
  SaveBatchProcessingOperation,
  SaveBatchProcessingOperations,
  SaveBatchQueueRuntime,
  SaveBatchItem,
  SaveBatch,
} from "./types";

function getErrorCode(error: unknown): string | undefined {
  if (!error || typeof error !== "object") {
    return undefined;
  }

  const errorCode = (error as { errorCode?: unknown }).errorCode;
  return typeof errorCode === "string" ? errorCode : undefined;
}

type SaveContentBatchLogicDeps = {
  storage: Pick<
    FunctionHandlerDeps["storage"],
    "contentProcessing" | "pageInteractions"
  >;
  services: Pick<
    FunctionHandlerDeps["services"],
    | "backendSentry"
    | "edgeRuntime"
    | "saveContentBulkImportRunner"
    | "workOwnership"
  >;
};

export class SaveContentBatchLogic extends Logic<
  SaveContentBatchLogicDeps,
  Record<string, never>
> {
  constructor(deps: SaveContentBatchLogicDeps) {
    super({ deps, initialState: {} });
  }

  saveContentEntityBatch(
    batch: SaveBatch,
    runtime: SaveBatchQueueRuntime,
    saveContentEntity: SaveBatchItem,
  ): Effect.Effect<SaveContentBatchOutput, unknown> {
    const { payload, queued } = batch;
    if (queued) {
      return this.queueSaveContentBulkImportBatch(batch, runtime);
    }

    return mapMutationsWithConcurrencyEffect({
      items: payload.items,
      concurrency: SAVE_CONTENT_BATCH_CONCURRENCY,
      mapper: (item) =>
        attemptWrite(async () => saveContentEntity(item)).pipe(
          Effect.matchEffect({
            onSuccess: (result) =>
              Effect.succeed<SaveContentBatchResult>({
                ok: true,
                entity: result.entity,
                isNew: result.isNew,
              }),
            onFailure: (error) => {
              const errorCode = getErrorCode(error);
              if (
                payload.items.length === 1 &&
                errorCode === "MEMEX_SERVICES_NOT_CONNECTED"
              )
                return Effect.fail(error);
              return Effect.succeed<SaveContentBatchResult>({
                ok: false,
                error: getBatchSaveErrorMessage(error),
                ...storedSaveReceipt(error),
                ...(errorCode ? { errorCode } : {}),
              });
            },
          }),
        ),
    }).pipe(Effect.map((results) => ({ results })));
  }

  /** An import that has a request reaches the workers or ends as failed. */
  private queueSaveContentBulkImportBatch(
    { payload, checkItem }: SaveBatch,
    runtime: SaveBatchQueueRuntime,
  ): Effect.Effect<SaveContentBatchOutput, unknown> {
    return Effect.gen({ self: this }, function* () {
      const parentRequest = yield* attempt(() =>
        runtime.createRequest({
          payload,
          source: SAVE_CONTENT_BULK_IMPORT_SOURCE,
          status: "running",
          currentStage: "fetch",
          resultPayload: {
            totalItems: payload.items.length,
            queuedItems: 0,
            processedItems: 0,
            failedItems: 0,
          },
        }),
      );
      const importRun = {
        deps: this.deps,
        parentRequestId: parentRequest.id,
        failStage: runtime.failStage,
      };

      const queuedItems = yield* this.queueBulkImportItems({
        items: payload.items,
        parentRequestId: parentRequest.id,
        runtime,
      }).pipe(
        Effect.tapError((error) =>
          failSaveContentBulkImport({ ...importRun, error }).pipe(
            // The caller gets the first error.
            Effect.catch((failure) =>
              Effect.sync(() => {
                this.deps.services.backendSentry.captureException(failure, {
                  context: "save-content-bulk-import:record-failure",
                  extras: { parentRequestId: parentRequest.id },
                });
              }),
            ),
          ),
        ),
      );
      // By request, because a link that comes twice shares one.
      const refused = new Map<string, SaveContentBatchResult>();
      if (checkItem)
        for (const [index, item] of queuedItems.entries()) {
          if (item.isShared) continue;
          const check = yield* Effect.result(checkItem(item.id, index));
          if (check._tag === "Failure") {
            const result = check.failure;
            yield* attemptWrite(() =>
              runtime.failStage({
                requestId: item.id,
                error: new Error(result.error),
              }),
            );
            refused.set(item.id, result);
          }
        }
      yield* queuedItems.every((item) => item.isShared)
        ? attemptWrite(() =>
            runtime.completePipeline({ requestId: parentRequest.id }),
          )
        : triggerSaveContentBulkImportRunner(importRun);

      return {
        results: queuedItems.map(
          (item): SaveContentBatchResult =>
            refused.get(item.id) ?? {
              ok: true,
              queued: true,
              processingRequestId: item.id,
              parentProcessingRequestId: parentRequest.id,
            },
        ),
        bulkImport: {
          parentProcessingRequestId: parentRequest.id,
          processingRequestIds: queuedItems.map((item) => item.id),
        },
      };
    }).pipe(Effect.uninterruptible);
  }

  private queueBulkImportItems(params: {
    items: SaveContentBatchInput["items"];
    parentRequestId: string;
    runtime: SaveBatchQueueRuntime;
  }): Effect.Effect<ClaimedSaveRequest[], unknown> {
    const { items, parentRequestId, runtime } = params;
    const { services } = this.deps;
    return mapMutationsWithConcurrencyEffect({
      items,
      concurrency: SAVE_CONTENT_BULK_IMPORT_ENQUEUE_CONCURRENCY,
      mapper: (item, index) =>
        claimSaveRequest(
          services,
          runtime.createItemTurn({
            parentRequestId,
            payload: item,
            resultPayload: { batchIndex: index },
          }),
        ),
    }).pipe(
      Effect.tap((queuedItems) => {
        // The save that has a shared request reports its outcome.
        const own = queuedItems.filter((item) => !item.isShared).length;
        return attempt(() =>
          runtime.patchResult({
            requestId: parentRequestId,
            resultPatch: { totalItems: own, queuedItems: own },
          }),
        );
      }),
    );
  }

  processQueuedSaveContentBulkImportItem(
    params: SaveContentBulkImportItemRun,
  ): Effect.Effect<SaveContentBulkImportItemResult, unknown> {
    return runSaveContentBulkImportItem(this.deps, params);
  }

  refreshSaveContentBulkImportParent(params: {
    operations: Pick<
      SaveBatchProcessingOperations,
      "completePipeline" | "patchResult"
    >;
    parentRequestId: string;
  }): Effect.Effect<void, unknown> {
    return Effect.gen({ self: this }, function* () {
      const summary = yield* summarizeSaveContentBulkImportChildren({
        deps: this.deps,
        parentRequestId: params.parentRequestId,
      });
      const resultPatch = {
        totalItems: summary.total,
        processedItems: summary.processed,
        failedItems: summary.failed,
        pendingItems: summary.pending,
      };

      // A held import can still get items.
      if (summary.hasItems && summary.pending === 0 && !summary.isHeld) {
        yield* attemptWrite(() =>
          params.operations.completePipeline({
            requestId: params.parentRequestId,
            resultPatch,
          }),
        );
        return;
      }

      yield* attemptWrite(() =>
        params.operations.patchResult({
          requestId: params.parentRequestId,
          resultPatch,
        }),
      );
    });
  }

  saveContentEntityReceipt(
    payload: SaveContentItemInput,
    runtime: {
      userId: FunctionHandlerDeps["userId"];
      createTurn: SaveBatchProcessingOperations["createTurn"];
      backgroundTaskTracker: FunctionHandlerDeps["backgroundTaskTracker"];
      save: (input: {
        payload: SaveContentItemInput;
        processingRequestId: string;
      }) => ReturnType<SaveContentEntityWithProcessingRequestOperation>;
    },
  ): Effect.Effect<SaveContentReceiptOutput, unknown> {
    const { services } = this.deps;
    return Effect.gen(function* () {
      yield* attemptSync(() => assertReceiptModeCanRun(payload));

      const source = getSaveContentProcessingRequestSource(payload);
      const processingRequest = yield* claimSaveRequest(
        services,
        runtime.createTurn({ payload, source }),
      );
      scheduleReceiptModeSaveTask({
        edgeRuntime: services.edgeRuntime,
        promise: runtime.save({
          payload: getClaimedPayload(payload, processingRequest),
          processingRequestId: processingRequest.id,
        }),
        backgroundTaskTracker: runtime.backgroundTaskTracker,
        processingRequestId: processingRequest.id,
      });

      return { ok: true as const, processingRequestId: processingRequest.id };
    }).pipe(Effect.uninterruptible);
  }
}
