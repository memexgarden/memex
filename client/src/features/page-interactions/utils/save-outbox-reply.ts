import { READ_ONLY_DEMO_ACCOUNT_ERROR_CODE } from "@app/common/features/demo-mode/types";
import { STALE_ANNOTATION_CONFLICT_ERROR_CODE } from "@app/common/features/annotations/types";
import { YOUTUBE_VIDEO_UNAVAILABLE_ERROR_CODE } from "@app/common/features/youtube/types";
import type { PageInteractionsEvent } from "../logic/types";
import { isSaveCreditsErrorCode } from "@app/common/features/core/utils/billing/save-credits-error-code";
import { SOCIAL_PROVIDER_NOT_CONFIGURED_ERROR_CODE } from "@app/common/features/core/utils/social-provider-error-code";
import type {
  QueuedSaveRequest,
  SaveRequestCounter,
} from "@/features/save-outbox/storage/types";
import type {
  SaveContentBatchInput,
  SaveContentFunctionInput,
} from "@app/common/features/page-interactions/handlers/types";
import { normalizeContentEntityForClient } from "./normalize-content-entity";
import {
  isSaveContentBatchOutput,
  isSaveContentOutput,
  normalizeSaveContentOutputForClient,
} from "./save-content-output";

export const SAVE_OUTBOX_RETRY_INTERVAL_MS = 5 * 60 * 1000;
const SAVE_CONTENT_FETCH_MAX_ATTEMPTS = 3;
const SAVE_OUTBOX_MAX_REPLAY_FAILURES = SAVE_CONTENT_FETCH_MAX_ATTEMPTS - 1;
export const SAVE_OUTBOX_STOPPED_RETRYING_AT = Number.MAX_SAFE_INTEGER;
const SAVE_OUTBOX_MAX_PAUSE_INTERVALS = 12;

export const isNonRetryableSaveErrorCode = (code: unknown): boolean =>
  isSaveCreditsErrorCode(code) ||
  code === "SAVE_CONTENT_NOT_ALLOWED" ||
  code === STALE_ANNOTATION_CONFLICT_ERROR_CODE ||
  code === READ_ONLY_DEMO_ACCOUNT_ERROR_CODE ||
  code === SOCIAL_PROVIDER_NOT_CONFIGURED_ERROR_CODE ||
  code === YOUTUBE_VIDEO_UNAVAILABLE_ERROR_CODE;

function hasSaveReceipt(error: unknown): boolean {
  const id = (error as { processingRequestId?: unknown } | null)
    ?.processingRequestId;
  return typeof id === "string" && id.length > 0;
}

/**
 * The server stored the save and a repeat would fail the same way, so the local
 * copy can go. A stale-annotation conflict was not stored, so the outbox stops
 * retrying it without deleting the local copy.
 */
export const isStoredForGood = (error: unknown): boolean => {
  const code = getSaveErrorCode(error);
  return (
    code !== STALE_ANNOTATION_CONFLICT_ERROR_CODE &&
    hasSaveReceipt(error) &&
    isNonRetryableSaveErrorCode(code)
  );
};

/** An empty or truncated response must not release the only local copy. */
export function isSaveReply(
  payload: SaveContentFunctionInput,
  result: unknown,
): boolean {
  if (result == null || typeof result !== "object") return false;
  if (!("items" in payload))
    return (
      isSaveContentOutput(result) ||
      ("ok" in result && result.ok === true && hasSaveReceipt(result))
    );
  return (
    isSaveContentBatchOutput(result) &&
    result.results.length === payload.items.length &&
    result.results.every(
      (item) =>
        item &&
        (item.ok === false
          ? typeof item.error === "string"
          : item.ok === true &&
            ("queued" in item
              ? hasSaveReceipt(item)
              : !!item.entity && typeof item.isNew === "boolean")),
    )
  );
}

export function getSaveErrorCode(error: unknown): string | undefined {
  const errorCode =
    error != null && typeof error === "object"
      ? (error as { errorCode?: unknown }).errorCode
      : undefined;

  return typeof errorCode === "string" ? errorCode : undefined;
}

export type OutboxReplayFailure = {
  error: unknown;
  remainingBatch?: SaveContentBatchInput;
  stoppedBatch?: { payload: SaveContentBatchInput; errorMessage: string };
  stopRetrying?: boolean;
  skipErrorReporting?: boolean;
};

/** True for a refused save, and for a batch with a refused item. */
export function isSocialProviderMissing(reply: unknown): boolean {
  const results = (reply as { results?: unknown } | null | undefined)?.results;
  return [reply, ...(Array.isArray(results) ? results : [])].some(
    (item) =>
      getSaveErrorCode(item) === SOCIAL_PROVIDER_NOT_CONFIGURED_ERROR_CODE,
  );
}

export function readSaveReply(
  payload: SaveContentFunctionInput,
  result: unknown,
  events: PageInteractionsEvent[],
): OutboxReplayFailure | undefined {
  if (result == null) {
    return { error: new Error("Missing queued save response") };
  }
  if (!isSaveReply(payload, result))
    return { error: new Error("Invalid queued save response") };
  if (!("items" in payload)) {
    if (isSaveContentOutput(result)) {
      events.push({
        type: result.isNew ? "entityCreated" : "entityUpdated",
        entity: normalizeSaveContentOutputForClient(result),
      });
    }
    return;
  }
  if (
    !isSaveContentBatchOutput(result) ||
    result.results.length !== payload.items.length
  ) {
    return { error: new Error("Invalid queued save batch response") };
  }
  const retryableItems: SaveContentBatchInput["items"] = [];
  // These stay in the outbox with their message and are not sent again.
  const stoppedItems: SaveContentBatchInput["items"] = [];
  let retryableMessage: string | undefined;
  let stoppedMessage: string | undefined;
  for (const [index, item] of result.results.entries()) {
    if (!item.ok) {
      if (isStoredForGood(item)) continue;
      if (isNonRetryableSaveErrorCode(item.errorCode)) {
        stoppedItems.push(payload.items[index]);
        stoppedMessage ??= item.error;
      } else {
        retryableItems.push(payload.items[index]);
        retryableMessage ??= item.error;
      }
    } else if (!("queued" in item)) {
      events.push({
        type: item.isNew ? "entityCreated" : "entityUpdated",
        entity: normalizeContentEntityForClient(item.entity),
      });
    }
  }
  const stoppedBatch = stoppedItems.length
    ? {
        payload: { ...payload, items: stoppedItems },
        errorMessage:
          stoppedMessage ??
          "Saving YouTube and X content is not set up on this server.",
      }
    : undefined;
  if (retryableItems.length > 0) {
    return {
      error: new Error(retryableMessage),
      remainingBatch: { ...payload, items: retryableItems },
      stoppedBatch,
    };
  }
  if (stoppedBatch) {
    return {
      error: new Error(stoppedBatch.errorMessage),
      remainingBatch: stoppedBatch.payload,
      stopRetrying: true,
      skipErrorReporting: true,
    };
  }
}

/** The count that sets the pause of an outage. */
export const outageCounterOf = (row: QueuedSaveRequest): SaveRequestCounter =>
  // Every failure of an image upload counts as an attempt.
  row.functionName === "upload-image" ? "attemptCount" : "outageCount";

/** An outage gets longer pauses without an end. Other failures stop soon. */
export function planRetry(
  request: QueuedSaveRequest,
  { isDown, failedAt }: { isDown: boolean; failedAt: number },
) {
  const { attemptCount, outageCount = 0 } = request;
  const after = (intervals: number) =>
    failedAt +
    SAVE_OUTBOX_RETRY_INTERVAL_MS *
      Math.min(SAVE_OUTBOX_MAX_PAUSE_INTERVALS, intervals);
  if (request.functionName === "upload-image") {
    // Asset bytes exist only on this device, so an upload never stops.
    return {
      counter: outageCounterOf(request),
      nextRetryAt: after(2 ** attemptCount),
    };
  }
  if (isDown) {
    // The timer already waits one interval before the first repeat.
    return {
      counter: outageCounterOf(request),
      nextRetryAt: after(2 ** outageCount - 1),
    };
  }
  return {
    counter: "attemptCount",
    nextRetryAt:
      attemptCount + 1 >= SAVE_OUTBOX_MAX_REPLAY_FAILURES
        ? SAVE_OUTBOX_STOPPED_RETRYING_AT
        : failedAt,
  } as const;
}
