import { Cause, Effect } from "effect";
import type { SearchLogicCore } from "./search-logic-core";
import type { SearchLogicRuntime } from "./search-logic-runtime";
import type { SearchSourceParams } from "./search-source-params";
import { createSearchRequestTracking } from "./search-request-tracking";
import type { ContentType } from "@app/common/features/page-interactions/types";
import type { ViewExpression } from "@app/common/features/views/types";
import type { SearchLogicState } from "./search-logic-types";
import type { SearchStreamEvent } from "@app/common/features/cloud-functions/services/types";
import { buildFallbackSearchMeta } from "../../utils/search-fallback-meta";
import { recordDashboardSearchActivity } from "@/features/search/utils/dashboard-search-warm-up";

/** What the search event streams read and change in the SearchLogic. */
export interface SearchEventStreamsContext extends Pick<
  SearchLogicCore,
  "deps" | "getSignal" | "getInputs" | "getState" | "setState"
> {
  readonly runtime: Pick<
    SearchLogicRuntime,
    | "activeSearchStreams"
    | "hasAnnotationHydrationError"
    | "latestSearchId"
    | "pendingAnnotationHydrationCount"
  >;
  readonly source: () => Pick<SearchSourceParams, "withTwitterBotDashboardTid">;
}

/** Opens the search event streams, with fallbacks, and tracks the current search. */
export function createSearchEventStreams(ctx: SearchEventStreamsContext) {
  const requests = createSearchRequestTracking(ctx);
  const { getSearchSignal } = requests;
  const closing = new Set<Promise<void>>();

  const closeStream = (stop: Effect.Effect<void, unknown>) => {
    if (!ctx.runtime.activeSearchStreams.delete(stop)) return;
    const signal = ctx.getSignal();
    // The close finishes after cleanup starts, so it takes no signal.
    const pending = Effect.runPromise(
      stop.pipe(
        Effect.catchCause((cause) =>
          Effect.sync(() => {
            if (signal.aborted) return;
            ctx.deps.services.logger.error("Failed to close search stream", {
              error: Cause.squash(cause),
            });
          }),
        ),
      ),
    );
    closing.add(pending);
    void pending.then(() => closing.delete(pending));
  };

  const abortActiveSearchStreams = async (): Promise<void> => {
    requests.cancelSearch();
    await Promise.all(closing);
  };

  async function* createSearchEventFallback(params: {
    query?: string;
    libraryBrowseCursor?: string;
    siteDomains?: string[];
    searchSessionId?: string;
    rewriteQuery?: boolean;
    forceFullQueryProcessing?: boolean;
    debugSearchRetrieval?: boolean;
    enableRerank?: boolean;
    rerankWindow?: number;
    includeFields?: string[];
    excludeFields?: string[];
    tag?: string;
    tag_ids?: string[];
    tagMatchStrategy?: "AND" | "OR";
    dateFrom?: string;
    dateTo?: string;
    contentTypes?: ContentType[];
    namedEntityIds?: string[];
    timeRange?: { start?: number; end?: number };
    dateBasis?: "saved" | "published";
    sortBy?: "date-asc" | "date-desc";
    offset?: number;
    limit?: number;
    relevanceThreshold?: number;
    contentEntityIds?: string[];
    viewIds?: string[];
    scopeExpression?: ViewExpression;
    includeUserLibrary?: boolean;
    searchMode?: SearchLogicState["searchMode"];
  }): AsyncIterableIterator<SearchStreamEvent> {
    const response = await ctx.deps.bgModules.search.searchContent(params, {
      signal: getSearchSignal(),
    });
    const meta = buildFallbackSearchMeta({
      offset: params.offset,
      limit: params.limit,
      results: response.results,
      meta: response.meta,
    });

    yield {
      type: "results",
      results: response.results,
      referencesByResultId: response.referencesByResultId,
      referencedEntities: response.referencedEntities,
      referencedTags: response.referencedTags,
      chunkContextsByResultId: response.chunkContextsByResultId,
      chunkMatchContextsByResultId: response.chunkMatchContextsByResultId,
      meta: {
        offset: meta.offset,
        limit: meta.limit,
        returnedCount: meta.returnedCount,
        hasMore: meta.hasMore,
        nextLibraryBrowseCursor: meta.nextLibraryBrowseCursor,
        searchSessionId: meta.searchSessionId,
        searchSessionExpiresAt: meta.searchSessionExpiresAt,
        searchSessionReused: meta.searchSessionReused,
        searchRewriteStatus: meta.searchRewriteStatus,
        searchRewriteWarning: meta.searchRewriteWarning,
        goodMatchResultIds: meta.goodMatchResultIds,
        searchQualityWarning: meta.searchQualityWarning,
        searchPaginationWarning: meta.searchPaginationWarning,
      },
    };

    yield {
      type: "complete",
      meta,
    };
  }

  async function* createSharedSearchEventFallback(params: {
    tag_ids?: string[];
    contentTypes?: ContentType[];
    namedEntityIds?: string[];
    timeRange?: { start?: number; end?: number };
    sortBy?: "date-asc" | "date-desc";
    offset?: number;
    limit?: number;
  }): AsyncIterableIterator<SearchStreamEvent> {
    const { sharedSearchScope } = ctx.getInputs();
    if (!sharedSearchScope) {
      throw new Error("Shared search scope is required");
    }

    const publicToken = getSharedSearchToken();
    const response = publicToken
      ? await ctx.deps.bgModules.search.searchContent(
          {
            publicToken,
            tag_ids: params.tag_ids,
            contentTypes: params.contentTypes,
            timeRange: params.timeRange,
            sortBy: params.sortBy,
            offset: params.offset,
            limit: params.limit,
            includeNotes: sharedSearchScope.definition.includeNotes,
            includeChunkContext: true,
          },
          { signal: getSearchSignal() },
        )
      : await ctx.deps.bgModules.search.executeSharedSearch(
          {
            sharedResourceId: sharedSearchScope.sharedResourceId,
            refinement: {
              tag_ids: params.tag_ids,
              contentTypes: params.contentTypes,
              timeRange: params.timeRange,
              sortBy: params.sortBy,
              offset: params.offset,
              limit: params.limit,
              includeChunkContext: true,
            },
          },
          { signal: getSearchSignal() },
        );
    const meta = buildFallbackSearchMeta({
      offset: params.offset,
      limit: params.limit,
      results: response.results,
      meta: response.meta,
    });

    yield {
      type: "results",
      results: response.results,
      referencesByResultId: response.referencesByResultId,
      referencedEntities: response.referencedEntities,
      referencedTags: response.referencedTags,
      chunkContextsByResultId: response.chunkContextsByResultId,
      chunkMatchContextsByResultId: response.chunkMatchContextsByResultId,
      meta: {
        offset: meta.offset,
        limit: meta.limit,
        returnedCount: meta.returnedCount,
        hasMore: meta.hasMore,
        searchSessionId: meta.searchSessionId,
        searchSessionExpiresAt: meta.searchSessionExpiresAt,
        searchSessionReused: meta.searchSessionReused,
        searchRewriteStatus: meta.searchRewriteStatus,
        searchRewriteWarning: meta.searchRewriteWarning,
        goodMatchResultIds: meta.goodMatchResultIds,
        searchQualityWarning: meta.searchQualityWarning,
        searchPaginationWarning: meta.searchPaginationWarning,
      },
    };

    yield {
      type: "complete",
      meta,
    };
  }

  const getSharedSearchToken = (): string | undefined => {
    if (typeof window === "undefined") {
      return undefined;
    }

    return (
      ctx.getInputs().sharedSearchToken?.trim() ||
      new URLSearchParams(window.location.search).get("t")?.trim() ||
      undefined
    );
  };

  const getSearchEventStream = (params: {
    query?: string;
    libraryBrowseCursor?: string;
    siteDomains?: string[];
    searchSessionId?: string;
    searchRequestId?: string;
    reuseSearchSession?: boolean;
    rewriteQuery?: boolean;
    forceFullQueryProcessing?: boolean;
    debugSearchRetrieval?: boolean;
    enableRerank?: boolean;
    rerankWindow?: number;
    includeFields?: string[];
    excludeFields?: string[];
    tag?: string;
    tag_ids?: string[];
    tagMatchStrategy?: "AND" | "OR";
    dateFrom?: string;
    dateTo?: string;
    contentTypes?: ContentType[];
    namedEntityIds?: string[];
    timeRange?: { start?: number; end?: number };
    dateBasis?: "saved" | "published";
    sortBy?: "date-asc" | "date-desc";
    offset?: number;
    limit?: number;
    relevanceThreshold?: number;
    contentEntityIds?: string[];
    viewIds?: string[];
    scopeExpression?: ViewExpression;
    includeUserLibrary?: boolean;
    searchMode?: SearchLogicState["searchMode"];
  }): AsyncIterableIterator<SearchStreamEvent> => {
    const scopedParams = ctx.source().withTwitterBotDashboardTid(params);

    if (ctx.getInputs().sharedSearchScope) {
      return createSharedSearchEventFallback({
        tag_ids: scopedParams.tag_ids,
        contentTypes: scopedParams.contentTypes,
        timeRange: scopedParams.timeRange,
        sortBy: scopedParams.sortBy,
        offset: scopedParams.offset,
        limit: scopedParams.limit,
      });
    }
    const streamSearchContent = ctx.deps.bgModules.search.streamSearchContent;

    if (typeof streamSearchContent === "function") {
      const stream = streamSearchContent(scopedParams, {
        signal: getSearchSignal(),
      });
      if (
        stream &&
        typeof stream === "object" &&
        Symbol.asyncIterator in stream
      ) {
        // The background can run in a separate JS context. Throttle
        // activation here as soon as the UI dispatches the search.
        recordDashboardSearchActivity();
        return stream;
      }
    }

    return createSearchEventFallback(scopedParams);
  };

  return {
    ...requests,
    closeStream,
    abortActiveSearchStreams,
    getSearchEventStream,
  };
}

export type SearchEventStreams = ReturnType<typeof createSearchEventStreams>;
