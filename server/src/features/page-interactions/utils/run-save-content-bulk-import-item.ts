import { Effect } from "effect";
import { getContentProcessingOwnershipKey } from "~/features/core/utils/content-processing-ownership";
import { assertQueuedSaveContentPayload } from "~/features/core/utils/assert-queued-save-content-payload";
import { withForcedRetryProcessing } from "~/features/core/utils/with-forced-retry-processing";
import type { SaveContentPendingRequest } from "@app/common/features/page-interactions/handlers/types";
import {
  ContentProcessingPendingError,
  type ContentProcessingRequestRow,
} from "../../content-processing/types";
import type {
  SaveBatchProcessingOperations,
  SaveQueuedItem,
} from "../logic/types";
import {
  SAVE_CONTENT_BULK_IMPORT_ITEM_SOURCE,
  type FunctionHandlerDeps,
} from "./save-content-entity-shared";

// An item that takes its process down must not run at every start.
const MAX_ITEM_RUNS = 3;
// The worker gives up on an answer after five minutes, and tries an item that
// still waits again.
const WAIT_FOR_REQUEST_MS = 10_000;

export interface SaveContentBulkImportItemRun {
  itemRequestId: string;
  claimUserId?: string;
  resume: boolean;
  failStage: SaveBatchProcessingOperations["failStage"];
  saveContentEntityWithProcessingRequest: SaveQueuedItem;
}

export interface SaveContentBulkImportItemResult {
  started: boolean;
  failed: boolean;
  /** The item is queued again, and the caller can try it again. */
  pending?: SaveContentPendingRequest;
  parentRequestId?: string;
}

type ItemRunDeps = {
  storage: Pick<FunctionHandlerDeps["storage"], "contentProcessing">;
  services: Pick<FunctionHandlerDeps["services"], "workOwnership">;
};

const NOT_STARTED: SaveContentBulkImportItemResult = {
  started: false,
  failed: false,
};

function attempt<A>(work: () => Promise<A>): Effect.Effect<A, unknown> {
  return Effect.tryPromise({ try: work, catch: (error) => error });
}

/** The tries of the link before this import. */
function getEarlierTries(resultPayload: unknown): number {
  const { earlierTries } = (resultPayload ?? {}) as { earlierTries?: unknown };
  return typeof earlierTries === "number" ? earlierTries : 0;
}

/** The request that the item waits for is still saving. */
function waitsForOtherItem(
  row: ContentProcessingRequestRow,
  error: unknown,
): error is ContentProcessingPendingError {
  const { afterRequest } = (row.original_payload ?? {}) as {
    afterRequest?: { requestId?: unknown };
  };
  return (
    error instanceof ContentProcessingPendingError &&
    error.requestId === afterRequest?.requestId
  );
}

/** Saves one item of an import, unless it is finished or in progress. */
export function runSaveContentBulkImportItem(
  deps: ItemRunDeps,
  params: SaveContentBulkImportItemRun,
): Effect.Effect<SaveContentBulkImportItemResult, unknown> {
  const { workOwnership } = deps.services;
  const key = getContentProcessingOwnershipKey(params.itemRequestId);
  const work = startItem(deps, params);
  if (!params.resume) return workOwnership.hold(key, work);
  return workOwnership
    .runIfFree(key, work)
    .pipe(Effect.map((owned) => (owned.acquired ? owned.result : NOT_STARTED)));
}

function loadItem(
  storage: ItemRunDeps["storage"],
  params: SaveContentBulkImportItemRun,
): Effect.Effect<ContentProcessingRequestRow | null, unknown> {
  return attempt(() =>
    storage.contentProcessing.loadRequest(params.itemRequestId),
  ).pipe(
    Effect.map((row) =>
      row?.source === SAVE_CONTENT_BULK_IMPORT_ITEM_SOURCE &&
      (params.claimUserId === undefined || row.user_id === params.claimUserId)
        ? row
        : null,
    ),
  );
}

function startItem(
  deps: ItemRunDeps,
  params: SaveContentBulkImportItemRun,
): Effect.Effect<SaveContentBulkImportItemResult, unknown> {
  return loadItem(deps.storage, params).pipe(
    Effect.flatMap((row) =>
      row ? startLoadedItem(deps, params, row) : Effect.succeed(NOT_STARTED),
    ),
  );
}

function startLoadedItem(
  deps: ItemRunDeps,
  params: SaveContentBulkImportItemRun,
  row: ContentProcessingRequestRow,
): Effect.Effect<SaveContentBulkImportItemResult, unknown> {
  const { storage } = deps;
  return Effect.gen(function* () {
    // Only a resumed call may take over an item that an earlier call started.
    const canStart =
      row.overall_status === "queued" ||
      (params.resume &&
        row.overall_status === "running" &&
        row.fetch_status === "running");
    if (!canStart) return NOT_STARTED;

    const parentRequestId = row.parent_request_id ?? undefined;
    const fail = (error: unknown) =>
      attempt(() => params.failStage({ requestId: row.id, error })).pipe(
        Effect.as({ started: true, failed: true, parentRequestId }),
      );
    const runs = row.fetch_attempts - getEarlierTries(row.result_payload);
    if (params.resume && runs >= MAX_ITEM_RUNS) {
      return yield* fail(
        new Error(
          `The import of this item stopped without finishing in ${runs} runs`,
        ),
      );
    }

    const isStarted = yield* attempt(() =>
      storage.contentProcessing.updateRequestIfUnchanged({
        requestId: row.id,
        updatedAt: row.updated_at,
        patch: {
          current_stage: "fetch",
          overall_status: "running",
          fetch_status: "running",
          fetch_attempts: row.fetch_attempts + 1,
          fetch_error: null,
          fetch_started_at: new Date().toISOString(),
          fetch_finished_at: null,
          last_error_stage: null,
          last_error_message: null,
        },
      }),
    );
    if (!isStarted) {
      // Another import can add its tags to the item at this moment.
      const latest = yield* loadItem(storage, params);
      return latest?.overall_status === row.overall_status &&
        latest.fetch_attempts === row.fetch_attempts
        ? yield* startLoadedItem(deps, params, latest)
        : NOT_STARTED;
    }

    return yield* attempt(async () => {
      assertQueuedSaveContentPayload(row.original_payload);
      await params.saveContentEntityWithProcessingRequest({
        payload: withForcedRetryProcessing(row.original_payload),
        userId: row.user_id,
        processingRequestId: row.id,
        waitForRequestMs: WAIT_FOR_REQUEST_MS,
      });
    }).pipe(
      Effect.as({ started: true, failed: false, parentRequestId }),
      Effect.catch(
        (error): Effect.Effect<SaveContentBulkImportItemResult, unknown> =>
          waitsForOtherItem(row, error)
            ? attempt(() =>
                storage.contentProcessing.updateRequest(row.id, {
                  overall_status: "queued",
                  fetch_status: "pending",
                  fetch_attempts: row.fetch_attempts,
                  fetch_started_at: null,
                }),
              ).pipe(
                Effect.as({
                  started: false,
                  failed: false,
                  pending: {
                    requestId: error.requestId,
                    currentStage: error.currentStage,
                    retryAfterMs: error.retryAfterMs,
                  },
                }),
              )
            : fail(error),
      ),
    );
  });
}
