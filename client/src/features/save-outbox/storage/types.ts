import type { Effect } from "effect";
import type { UploadImageInput } from "@app/common/features/images/types";
import type { SaveContentFunctionInput } from "@app/common/features/page-interactions/handlers/types";

type SaveOutboxOperation =
  | {
      functionName: "save-content-entity";
      payload: SaveContentFunctionInput;
      // Older saves predate origin scoping.
      publicOrigin?: string;
    }
  | {
      functionName: "upload-image";
      payload: UploadImageInput & { skipContentEntitySave: true };
      publicOrigin: string;
    };

type SaveOutboxFunctionName = SaveOutboxOperation["functionName"];

type SaveOutboxSource = "direct-save" | "batch-save" | "replay";

export type QueuedSaveRequest = SaveOutboxOperation & {
  id: string;
  userId: string;
  createdAt: number;
  updatedAt: number;
  /**
   * Failed replays. Those of an outage count in `outageCount`, except for an
   * image upload, which counts every failure here.
   */
  attemptCount: number;
  /** Replays of a content save that did not reach a working server. */
  outageCount?: number;
  /** `Number.MAX_SAFE_INTEGER` when no replay follows. */
  nextRetryAt: number;
  lastErrorMessage?: string;
  source?: SaveOutboxSource;
};

export type SaveRequestCounter = "attemptCount" | "outageCount";

export type EnqueueSaveRequestParams = SaveOutboxOperation & {
  userId: string;
  source?: SaveOutboxSource;
  now: number;
  attemptCount: number;
  nextRetryAt: number;
};

export interface SaveOutboxStorageInterface {
  listAnnotationRequests(params: {
    userId: string;
    publicOrigin: string;
    /** Without it, the result has the saves of all notes. */
    annotationId?: string;
  }): Effect.Effect<QueuedSaveRequest[], unknown>;
  enqueueSaveRequest(
    params: EnqueueSaveRequestParams,
  ): Effect.Effect<QueuedSaveRequest, unknown>;
  /**
   * Returns the oldest saves of the user for which `isDue` is true. The same
   * transaction moves their next retry to `leaseUntil`, so that no other tab
   * takes them.
   */
  claimSaveRequests(params: {
    userId: string;
    publicOrigin: string;
    isDue: (row: QueuedSaveRequest) => boolean;
    leaseUntil: number;
    limit?: number;
    /** The count of each save that the claim sets back to zero. */
    resetsCounter?: (row: QueuedSaveRequest) => SaveRequestCounter;
  }): Effect.Effect<QueuedSaveRequest[], unknown>;
  getSaveRequest(
    id: string,
  ): Effect.Effect<QueuedSaveRequest | undefined, unknown>;
  markSaveRequestFailed(params: {
    id: string;
    /** The count that the failure adds to. */
    counter?: SaveRequestCounter;
    errorMessage: string;
    now: number;
    nextRetryAt: number;
    payload?: SaveContentFunctionInput;
    /** Split off refused items in the same transaction that schedules the retry. */
    stoppedBatch?: { payload: SaveContentFunctionInput; errorMessage: string };
  }): Effect.Effect<void, unknown>;
  deleteSaveRequest(id: string): Effect.Effect<void, unknown>;
  listContentSaves(params: {
    userId: string;
    publicOrigin: string;
  }): Effect.Effect<QueuedSaveRequest[], unknown>;
  /** Read the current payload again under the sender's lock. Null removes the row. */
  rewriteContentSave(params: {
    id: string;
    userId: string;
    publicOrigin: string;
    rewrite: (
      payload: SaveContentFunctionInput,
    ) => SaveContentFunctionInput | null;
  }): Effect.Effect<void, unknown>;
}
