import { Effect } from "effect";
import { Logic } from "@app/common/features/core/logic/logic";
import type { BackendLogicProps } from "../../core/logic/types";
import type {
  ContentProcessingRequestRow,
  InterruptedContentProcessingRequestRow,
} from "../storage/types";
import type {
  ContentProcessingRecoveryLogicInterface,
  ContentProcessingRecoveryResult,
} from "../types";
import { OLD_ITEM_LIMIT } from "../../core/utils/end-old-items";
import {
  continueRequest,
  PROCESSING_DATABASE_RETRY,
  RECOVERY_WINDOW_MS,
  type ContentProcessingStageOperations,
  type RequestOutcome,
} from "../utils/continue-request";
import { endOldContentProcessingRequests } from "../utils/end-old-requests";
import { getContentProcessingOwnershipKey } from "../../core/utils/content-processing-ownership";

// A save marks its request as live just after it created the row. A younger
// row can belong to a save that another process is only starting.
const SETTLE_MS = 10_000;

export interface ContentProcessingRecoveryDeps
  extends
    ContentProcessingStageOperations,
    BackendLogicProps<
      "contentProcessing" | "search",
      "backendSentry" | "logger" | "workOwnership"
    > {
  concurrency: number;
  sources: {
    /** Work that another recovery continues. */
    excluded: string[];
    /** Items whose fetch the bulk import runner starts again. */
    bulkImportItem: string;
  };
  areEmbeddingsDisabled: () => boolean;
  /** A PDF save waits for its PDF, which has its own recovery. */
  isWaitingForPdf: (
    request: ContentProcessingRequestRow,
  ) => Effect.Effect<boolean, unknown>;
  /** The content is stored and searchable, and only its tagging is open. */
  isSavedWithoutTags: (
    request: ContentProcessingRequestRow,
  ) => Effect.Effect<boolean, unknown>;
  /** The user saved the item again, so the old save must not show as failed. */
  isReplaced: (
    request: ContentProcessingRequestRow,
  ) => Effect.Effect<boolean, unknown>;
  /** Shows a save that ended as failed to its user. */
  recordFailure: (
    request: ContentProcessingRequestRow,
    error: unknown,
  ) => Effect.Effect<void, unknown>;
  embedPendingEntity: (entity: {
    entityId: string;
    userId: string | null;
  }) => Effect.Effect<unknown, unknown>;
}

function attempt<T>(work: () => Promise<T>): Effect.Effect<T, unknown> {
  return Effect.tryPromise({ try: work, catch: (error) => error });
}

/**
 * Continues an open fetch, or the open tagging of a PDF, that a stopped process
 * left, and ends old saves. The queue in the workers does the other stages.
 */
export class ContentProcessingRecoveryLogic
  extends Logic<ContentProcessingRecoveryDeps, Record<string, never>>
  implements ContentProcessingRecoveryLogicInterface
{
  constructor(deps: ContentProcessingRecoveryDeps) {
    super({ deps, initialState: {} });
  }

  /** An interruption lets the items that already run finish and starts no other. */
  recover(): Effect.Effect<ContentProcessingRecoveryResult, unknown> {
    return Effect.gen({ self: this }, function* () {
      const { concurrency, sources } = this.deps;
      const updatedSince = Date.now() - RECOVERY_WINDOW_MS;
      const ended = yield* this.endOldRequests(
        new Date(updatedSince).toISOString(),
      );
      const requests = yield* this.deps.storage.contentProcessing
        .listInterruptedRequests({
          updatedSince: new Date(updatedSince).toISOString(),
          excludedSources: sources.excluded,
        })
        .pipe(Effect.retry(PROCESSING_DATABASE_RETRY));
      const outcomes = yield* Effect.forEach(
        requests,
        (request) => this.recoverRequest(request, updatedSince),
        { concurrency },
      );
      const embeddings = yield* this.embedPendingEntities(concurrency);
      const count = (outcome: RequestOutcome) =>
        outcomes.filter((entry) => entry === outcome).length;
      const result = {
        unfinishedRequestCount: requests.length,
        resumedRequestCount: count("resumed"),
        endedRequestCount: ended.length,
        failedRequestCount: count("failed"),
        ...embeddings,
      };
      this.deps.services.logger.info(
        "[content-processing-recovery] completed",
        result,
      );
      return result;
    });
  }

  private endOldRequests(updatedBefore: string): Effect.Effect<string[]> {
    const {
      storage,
      services,
      sources,
      isWaitingForPdf,
      isSavedWithoutTags,
      isReplaced,
      recordFailure,
    } = this.deps;
    const error = new Error(
      "This save stopped before it finished. Save the item again to retry.",
    );
    return storage.contentProcessing
      .listOldRequests({
        updatedBefore,
        excludedSources: sources.excluded,
        limit: OLD_ITEM_LIMIT,
      })
      .pipe(
        Effect.retry(PROCESSING_DATABASE_RETRY),
        Effect.flatMap((requestIds) =>
          endOldContentProcessingRequests({
            deps: { storage, services },
            kind: "content-processing-recovery",
            requestIds,
            updatedBefore,
            error,
            isOwnedElsewhere: isWaitingForPdf,
            isSavedWithoutTags,
            isReplaced,
            onEnded: (request) => recordFailure(request, error),
          }),
        ),
        // The recent saves must continue all the same.
        Effect.catch((cause) =>
          this.report(cause, "old-requests", {}).pipe(Effect.as([])),
        ),
      );
  }

  private recoverRequest(
    listed: InterruptedContentProcessingRequestRow,
    updatedSince: number,
  ): Effect.Effect<RequestOutcome> {
    const age = Date.now() - Date.parse(listed.updated_at);
    return Effect.sleep(Math.max(0, SETTLE_MS - age)).pipe(
      Effect.andThen(() =>
        Effect.uninterruptible(
          this.deps.services.workOwnership.runIfFree(
            getContentProcessingOwnershipKey(listed.id),
            this.continueRequest(listed, updatedSince),
          ),
        ),
      ),
      Effect.map((owned) => (owned.acquired ? owned.result : "skipped")),
      Effect.catch((error) =>
        this.report(error, "request", { processingRequestId: listed.id }).pipe(
          Effect.as("failed" as const),
        ),
      ),
    );
  }

  private continueRequest(
    listed: InterruptedContentProcessingRequestRow,
    updatedSince: number,
  ): Effect.Effect<RequestOutcome, unknown> {
    return continueRequest({
      requestId: listed.id,
      storage: this.deps.storage,
      operations: this.deps,
      report: (...args) => this.report(...args),
      canContinue: (request, stage, isFirst) => {
        // The listing can be old by now. No older request may start again, and
        // a new try of the save took a request whose count of tries changed.
        if (
          isFirst &&
          (Date.parse(request.updated_at) < updatedSince ||
            request.fetch_attempts !== listed.fetch_attempts)
        ) {
          return false;
        }
        // The bulk import runner takes its items again with their import.
        return (
          stage === "auto_tagging" ||
          (stage === "fetch" &&
            request.source !== this.deps.sources.bulkImportItem)
        );
      },
    });
  }

  /** Embeds chunks without a save, such as those an admin backfill queued. */
  private embedPendingEntities(concurrency: number) {
    return Effect.gen({ self: this }, function* () {
      const { search } = this.deps.storage;
      if (this.deps.areEmbeddingsDisabled()) {
        return { embeddedEntityCount: 0, failedEmbeddingEntityCount: 0 };
      }
      const pending = yield* attempt(() =>
        search.listEntitiesWithPendingSearchChunkEmbeddings(),
      );
      const indexing = yield* attempt(() =>
        search.listRunningContentIndexingEntityIds(
          pending.map(({ entityId }) => entityId),
        ),
      );
      const outcomes = yield* Effect.forEach(
        pending.filter(({ entityId }) => !indexing.has(entityId)),
        (entity) => this.embedPendingEntity(entity),
        { concurrency },
      );
      return {
        embeddedEntityCount: outcomes.filter((entry) => entry === "resumed")
          .length,
        failedEmbeddingEntityCount: outcomes.filter(
          (entry) => entry === "failed",
        ).length,
      };
    });
  }

  private embedPendingEntity(entity: {
    entityId: string;
    userId: string | null;
  }): Effect.Effect<RequestOutcome> {
    return Effect.uninterruptible(
      this.deps.services.workOwnership.runIfFree(
        `content-embedding:${entity.entityId}`,
        this.deps.embedPendingEntity(entity),
      ),
    ).pipe(
      Effect.map((owned) =>
        owned.acquired ? ("resumed" as const) : ("skipped" as const),
      ),
      Effect.catch((error) =>
        this.report(error, "pending-chunks", {
          entityId: entity.entityId,
        }).pipe(Effect.as("failed" as const)),
      ),
    );
  }

  private report(
    error: unknown,
    step: string,
    extras: Record<string, string>,
  ): Effect.Effect<void> {
    return Effect.sync(() => {
      this.deps.services.logger.error("[content-processing-recovery] failed", {
        step,
        error,
        ...extras,
      });
      this.deps.services.backendSentry.captureException(error, {
        context: `content-processing-recovery:${step}`,
        extras,
      });
    });
  }
}
