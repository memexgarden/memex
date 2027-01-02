import type { Effect } from "effect";
import type { FunctionHandlerDeps } from "../core/handlers/types";
import type { ContentProcessingRequestRow } from "./storage/types";

export type { ContentProcessingRequestRow } from "./storage/types";

export type ContentProcessingRetryPayload<T> = T & {
  forceProcessing?: boolean;
};

export class ContentProcessingPendingError extends Error {
  readonly code = "CONTENT_PROCESSING_PENDING";
  readonly retryable = true;

  constructor(
    message: string,
    readonly requestId: string,
    readonly currentStage: string,
    readonly retryAfterMs: number,
  ) {
    super(message);
    this.name = "ContentProcessingPendingError";
  }
}

export type AiConnectionUnavailableStage = "auto_tagging" | "summary";

/** The operations on the processing requests of saved content. */
export type ContentProcessingOperations = {
  /**
   * Keeps which AI connection a save's auto-tagging or summary could not use.
   * Does nothing for any other error.
   */
  recordAiConnectionUnavailable: (params: {
    deps: Pick<FunctionHandlerDeps, "storage">;
    requestId?: string;
    contentEntityId?: string;
    stage: AiConnectionUnavailableStage;
    error: unknown;
  }) => Promise<void>;
  /** Counts a run of a stage that does not start the stage again. */
  countContentProcessingStageAttempt: (params: {
    deps: ContentProcessingStorageDeps;
    requestId: string;
    stage: ContentProcessingStage;
  }) => Effect.Effect<void, unknown>;
  reconcileContentProcessingRequest: (params: {
    deps: ContentProcessingStorageDeps;
    requestId?: string;
  }) => Promise<void>;
  failCurrentContentProcessingStage: (params: {
    deps: ContentProcessingStorageDeps;
    requestId?: string;
    error: unknown;
  }) => Promise<void>;
  /**
   * Ends requests that are too old for a recovery. Returns the ones it ended.
   * `updatedBefore` keeps a request that changed after it was listed.
   */
  endOldContentProcessingRequests: (params: {
    deps: ContentProcessingStorageDeps & {
      services: Pick<
        FunctionHandlerDeps["services"],
        "backendSentry" | "logger" | "workOwnership"
      >;
    };
    kind: string;
    requestIds: string[];
    updatedBefore?: string;
    error: Error;
    isOwnedElsewhere?: (
      request: ContentProcessingRequestRow,
    ) => Effect.Effect<boolean, unknown>;
    /** Only the tags of the item are missing, so it ends as completed. */
    isSavedWithoutTags?: (
      request: ContentProcessingRequestRow,
    ) => Effect.Effect<boolean, unknown>;
    /** The item is fine by a newer save, so its failure must not show. */
    isReplaced?: (
      request: ContentProcessingRequestRow,
    ) => Effect.Effect<boolean, unknown>;
    /** Runs for a request that ended and that no newer save replaced. */
    onEnded?: (
      request: ContentProcessingRequestRow,
    ) => Effect.Effect<void, unknown>;
  }) => Effect.Effect<string[]>;
  findActiveContentProcessingRequestForContentEntity: (params: {
    deps: FunctionHandlerDeps;
    contentEntityId: string;
    excludeRequestId?: string;
    /** Leaves out imported items that wait in the queue or are on hold. */
    ignoreWaitingImports?: boolean;
  }) => Promise<Pick<
    ContentProcessingRequestRow,
    "id" | "current_stage" | "overall_status" | "source"
  > | null>;
  loadContentProcessingRequest: (params: {
    deps: ContentProcessingStorageDeps;
    requestId: string;
  }) => Promise<ContentProcessingRequestRow | null>;
  markContentProcessingPipelineCompleted: (params: {
    deps: FunctionHandlerDeps;
    requestId?: string;
    contentEntityId?: string | null;
    contentType?: string | null;
    resultPatch?: Record<string, unknown>;
  }) => Promise<void>;
  markContentProcessingStageCompleted: (params: {
    deps: ContentProcessingStorageDeps;
    requestId?: string;
    stage: ContentProcessingStage;
    contentEntityId?: string | null;
    contentType?: string | null;
    resultPatch?: Record<string, unknown>;
    completeOverall?: boolean;
    preserveCurrentStage?: boolean;
  }) => Promise<void>;
  markContentProcessingStageFailed: (params: {
    deps: ContentProcessingStorageDeps;
    requestId?: string;
    stage: ContentProcessingStage;
    error: unknown;
    resultPatch?: Record<string, unknown>;
  }) => Promise<void>;
  markContentProcessingStageFailedAndContinue: (params: {
    deps: ContentProcessingStorageDeps;
    requestId?: string;
    stage: ContentProcessingStage;
    error: unknown;
    resultPatch?: Record<string, unknown>;
  }) => Promise<void>;
  markContentProcessingStageRunning: (params: {
    deps: ContentProcessingStorageDeps;
    requestId?: string;
    stage: ContentProcessingStage;
  }) => Promise<void>;
  markContentProcessingStageSkipped: (params: {
    deps: ContentProcessingStorageDeps;
    requestId?: string;
    stage: ContentProcessingStage;
    completeOverall?: boolean;
    resultPatch?: Record<string, unknown>;
  }) => Promise<void>;
  patchContentProcessingResult: (params: {
    deps: ContentProcessingStorageDeps;
    requestId: string;
    resultPatch: Record<string, unknown>;
  }) => Promise<void>;
  /**
   * For a summary failure, which never fails a stage: records an unavailable AI
   * connection and reports a failure to record it instead of throwing.
   */
  recordSummaryAiConnectionUnavailable: (params: {
    deps: Pick<FunctionHandlerDeps, "storage" | "services">;
    requestId?: string;
    contentEntityId: string;
    error: unknown;
  }) => Promise<void>;
  createContentProcessingRequest: (params: {
    deps: ContentProcessingStorageDeps & Pick<FunctionHandlerDeps, "userId">;
    payload: unknown;
    source?: string;
    parentRequestId?: string | null;
    userId?: string | null;
    contentEntityId?: string | null;
    contentType?: string | null;
    status?: ContentProcessingOverallStatus;
    currentStage?: ContentProcessingStage | "completed";
    resultPayload?: Record<string, unknown>;
    skipAutoTagging?: boolean;
    skipAutoTaggingReason?: string;
    retryFailedMatchingPayload?: boolean;
    migration?: {
      runId: string;
      itemId: string;
      itemKind: string;
    };
  }) => Promise<{ id: string; retried?: boolean }>;
  storeSavePayload: (
    deps: ContentProcessingStorageDeps,
    id: string,
    payload: unknown,
  ) => Effect.Effect<boolean, unknown>;
  createSaveRequestTurn: (params: {
    deps: ContentProcessingStorageDeps &
      Pick<FunctionHandlerDeps, "userId"> & {
        services: Pick<FunctionHandlerDeps["services"], "workOwnership">;
      };
    payload: unknown;
    source?: string;
    /**
     * Another save brings this item and has it in its own request. It leaves
     * the payload of a save that the user made as it is.
     */
    isContained?: boolean;
  }) => SaveRequestTurn;
  createImportItemTurn: (params: {
    deps: FunctionHandlerDeps;
    parentRequestId: string;
    payload: unknown;
    resultPayload?: Record<string, unknown>;
  }) => SaveRequestTurn;
  createFailedSaveRetryTurn: (params: {
    deps: FunctionHandlerDeps;
    request: ContentProcessingRequestRow;
    userId: string;
  }) => SaveRequestTurn;
  /** Whether the user saved the item of the request again, without a failure. */
  hasNewerSave: (params: {
    deps: ContentProcessingStorageDeps;
    request: ContentProcessingRequestRow;
  }) => Effect.Effect<boolean, unknown>;
  /**
   * All tags of a save when an import added some, or null. The save must apply
   * them before it stores the end of its fetch. No import adds tags after this.
   */
  takeSharedSaveTags: (params: {
    deps: ContentProcessingStorageDeps;
    requestId: string;
    payload: unknown;
  }) => Effect.Effect<SaveTags | null, unknown>;
  waitForContentProcessingStage: (params: {
    deps: FunctionHandlerDeps;
    requestId?: string;
    stage: ContentProcessingStage;
    timeoutMs?: number;
    pollIntervalMs?: number;
    stopWhenCanonicalChunksReady?: boolean;
    expectedImageFailure?: string;
    signal?: AbortSignal;
  }) => Promise<void>;
};

/** The request of a try, or the request of the try that fetches the item now. */
export type SaveRequestClaim = ClaimedSaveRequest | { fetchingId: string };

export type ClaimedSaveRequest = {
  id: string;
  retried?: boolean;
  /** Another unfinished save does the work. */
  isShared?: boolean;
  /** The tags to save, with those of the queued save that this one replaces. */
  tags?: SaveTags;
};

export type SaveTags = { tags: string[]; tag_ids: string[] };

export type SaveRequestTurn = {
  storeRefusal?: (message: string) => Effect.Effect<{ id: string }, unknown>;
  /**
   * The same for each try of an item with the same user and source. A payload
   * that names no item gets a key of its own each time.
   */
  key: string;
  /** Two claims with the same key must not run at the same time. */
  claim: Effect.Effect<SaveRequestClaim, unknown>;
};

/** The source of a save that a user can find in the failed saves. */
export const SAVE_SOURCE = "save-content-entity";

/** The source of a link that an import still has to save. */
export const IMPORT_ITEM_SOURCE = "save-content-bulk-import-item";

export type ContentProcessingStorageDeps = {
  storage: Pick<FunctionHandlerDeps["storage"], "contentProcessing">;
};

export type ContentProcessingStage =
  "fetch" | "enrichment" | "indexing" | "auto_tagging";

export type ContentProcessingOverallStatus =
  "queued" | "running" | "completed" | "failed";

export type ContentProcessingRecoveryResult = {
  unfinishedRequestCount: number;
  resumedRequestCount: number;
  endedRequestCount: number;
  failedRequestCount: number;
  embeddedEntityCount: number;
  failedEmbeddingEntityCount: number;
};

export interface ContentProcessingRecoveryLogicInterface {
  recover(): Effect.Effect<ContentProcessingRecoveryResult, unknown>;
}

export interface ContentProcessingRunnerServiceInterface {
  /** Tells the queue in the workers that a request waits, and wakes them. */
  trigger(input: { processingRequestId: string }): Effect.Effect<void, unknown>;
}
