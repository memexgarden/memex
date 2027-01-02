import { prepareSearchRequestBase } from "@app/common/features/search/utils/prepare-search-request";
import { Effect } from "effect";
import {
  type NamedEntityQueryMention,
  NAMED_ENTITY_QUERY_POLICY_VERSION,
} from "@app/common/features/named-entities/types";
import { normalizeNamedEntityQueryMentions } from "@app/common/features/core/utils/search/named-entity-query-mentions";
import type { PreparedSearchRequest } from "@app/common/features/search/utils/stream-search";
import {
  extractDeterministicSearchDateFilter,
  intersectSearchDateFilter,
} from "@app/common/features/core/utils/search/search-query-date-filter";
import {
  isLikelyNaturalLanguageSearchQuery,
  countSearchQueryTerms,
} from "@app/common/features/search/utils";
import { runBoundaryEffect } from "../../core/utils/boundary-effect";
import { readEffect } from "../../core/utils/read-effect";
import { isReadOnlyDemoSearch } from "./resolve-effective-search-user";
import { hasJevKeyEffect } from "./has-jev-key";
import type { FunctionHandlerDeps } from "../../core/handlers/types";
import type { SearchRewriteResult } from "../../open-router/types";
import {
  resolveSearchRewriteDecision,
  type SearchRewriteDecisionMode,
} from "./search-rewrite-decision";
import type { SearchPreparationTimingsCallback } from "./search-server-timing";
import { buildQdrantSearchScopeKey } from "./qdrant-scope-key";
import {
  type CompiledSearchPlan,
  buildCompiledSearchPlan,
} from "./compiled-search-plan";
import {
  getSearchRewriteDecisionMode,
  isSearchRewriteCacheEnabled,
  shouldIncludeSearchTimingDebug,
} from "./search-configuration";
import { buildSearchRewriteCacheContext } from "./search-rewrite-cache";
import {
  applyJevClassificationToRewriteIntent,
  mergeSearchRewriteMetadata,
  resolveDetectedSearchFilters,
  resolveIntentAwareSearchText,
} from "./search-rewrite-intent";
import { resolveSearchRewritePlanning } from "./search-rewrite-planning";
import { suppressUnhandledRejection } from "./promise-tracking";
import {
  type SpeculativeSearchPrefetchSlot,
  startSpeculativeQdrantSearchScope,
  buildSpeculativeQdrantScopePayload,
  type SpeculativeSearchPrefetch,
  rememberSpeculativePrefetch,
} from "./search-prefetch";
import {
  type SpeculativeQueryEmbeddingHandle,
  createMidstreamEmbeddingTracker,
  normalizeSpeculativeEmbeddingQueryText,
  startSpeculativeQueryEmbedding,
} from "./search-query-embedding";
import {
  resolveNamedEntitySearchAccess,
  resolveQueryNamedEntitiesEffect,
} from "./named-entity-search";
import type {
  PreResolvedQdrantSearchScope,
  SearchContentInput,
  SearchRewriteMetadata,
} from "../logic/types";

/**
 * The preparation of a keyword-mode search, which skips query rewriting and
 * embeddings but still looks up the keyword rules of saved views in Qdrant.
 */
export function prepareLexicalSearchRequest(
  input: SearchContentInput,
  deps: FunctionHandlerDeps,
  userId: string,
  namedEntityIndexingEnabled: boolean | undefined,
): Effect.Effect<PreparedSearchRequest, unknown> {
  return Effect.gen(function* () {
    const { requiresServerSideSearchPrep: _, ...prepared } = yield* readEffect(
      () =>
        prepareSearchRequestBase(
          {
            userId,
            getTagIdsByName: (resolvedUserId, tagNames) =>
              deps.storage.pageInteractions.getTagIdsByName(
                resolvedUserId,
                tagNames,
              ),
          },
          input,
        ),
    );
    if (!namedEntityIndexingEnabled) {
      prepared.searchParams.peopleSearchTerms = [];
    }
    prepared.searchParams.filters = yield* readEffect((signal) =>
      deps.searchWorkflow.resolveSearchFilterViewKeywords({
        userId,
        filters: prepared.searchParams.filters,
        signal,
      }),
    );
    return prepared;
  });
}

type PrepareSearchRequestOptions = {
  deferUncertainRewrite?: boolean;
  namedEntityIndexingEnabled?: boolean;
  speculativePrefetchSlot?: SpeculativeSearchPrefetchSlot;
  existingQueryEmbedding?: SpeculativeQueryEmbeddingHandle;
  existingScope?: PreResolvedQdrantSearchScope;
  onPreparationTimings?: SearchPreparationTimingsCallback;
  now?: Date;
  rewriteDecisionMode?: SearchRewriteDecisionMode;
};

export function prepareSearchRequestEffect(
  input: SearchContentInput,
  deps: FunctionHandlerDeps,
  options?: PrepareSearchRequestOptions,
): Effect.Effect<PreparedSearchRequest, unknown> {
  return Effect.gen(function* () {
    const preparationStartedAt = Date.now();
    const { services, userId, storage } = deps;
    if (!userId) {
      return yield* Effect.fail(new Error("User not authenticated"));
    }

    const basePreparationStartedAt = Date.now();
    const basePrepared = yield* Effect.tryPromise({
      try: () =>
        prepareSearchRequestBase(
          {
            userId,
            getTagIdsByName: (resolvedUserId, tagNames) =>
              storage.pageInteractions.getTagIdsByName(
                resolvedUserId,
                tagNames,
              ),
          },
          input,
        ),
      catch: (error) => error,
    });
    basePrepared.searchParams.filters = yield* Effect.tryPromise({
      try: (signal) =>
        deps.searchWorkflow.resolveSearchFilterViewKeywords({
          userId,
          filters: basePrepared.searchParams.filters,
          signal,
        }),
      catch: (error) => error,
    });
    const basePreparationMs = Date.now() - basePreparationStartedAt;
    let rewritePreparationMs = 0;
    let deterministicPlanningMs = 0;

    let resolvedContentTypes = basePrepared.searchParams.filters.contentTypes;
    let mediaIntent = basePrepared.searchParams.filters.mediaIntent;
    const queryText = basePrepared.searchParams.queryText;
    const deterministicDateMatch =
      basePrepared.requiresServerSideSearchPrep && queryText
        ? extractDeterministicSearchDateFilter(queryText, options?.now)
        : null;
    const effectiveQueryText =
      deterministicDateMatch?.strippedDatePhrase === true
        ? deterministicDateMatch.cleanedQuery
        : queryText;
    const speculativeFilters = deterministicDateMatch
      ? {
          ...basePrepared.searchParams.filters,
          timeRange: intersectSearchDateFilter(
            basePrepared.searchParams.filters.timeRange,
            deterministicDateMatch.dateFilter,
          ),
        }
      : basePrepared.searchParams.filters;
    let resolvedQueryText = effectiveQueryText;
    let resolvedQueryTextMatchMode =
      basePrepared.searchParams.queryTextMatchMode ?? "OR";
    let strictIntentApplied = basePrepared.searchParams.strictIntentApplied;
    let intentConfidence = basePrepared.searchParams.intentConfidence;
    let anchorGroups = basePrepared.searchParams.anchorGroups;
    let phraseGroups = basePrepared.searchParams.phraseGroups;
    let compiledSearchPlan: CompiledSearchPlan | undefined;
    let searchRewrite: SearchRewriteMetadata | undefined;
    let queryDateFilter: SearchRewriteResult["dateFilter"] =
      deterministicDateMatch?.dateFilter;
    let namedEntityMentions: NamedEntityQueryMention[] | undefined;

    yield* Effect.try({
      try: () => deps.request?.signal?.throwIfAborted(),
      catch: (error) => error,
    });
    const isHybridNonEmptyQuery =
      Boolean(effectiveQueryText) && basePrepared.searchMode === "hybrid";
    const namedEntityIndexingEnabledPromise =
      options?.namedEntityIndexingEnabled == null &&
      (isHybridNonEmptyQuery ||
        basePrepared.searchParams.peopleSearchTerms.length > 0 ||
        input.namedEntityIds?.length)
        ? suppressUnhandledRejection(
            resolveNamedEntitySearchAccess(input, deps, userId),
          )
        : undefined;
    const normalizedRawQueryText = effectiveQueryText
      ? normalizeSpeculativeEmbeddingQueryText(effectiveQueryText)
      : "";
    const speculativeQueryEmbedding:
      SpeculativeQueryEmbeddingHandle | undefined =
      isHybridNonEmptyQuery &&
      basePrepared.requiresServerSideSearchPrep &&
      normalizedRawQueryText.length > 0 &&
      typeof services.openRouter?.generateEmbedding === "function"
        ? options?.existingQueryEmbedding?.normalizedQueryText ===
          normalizedRawQueryText
          ? options.existingQueryEmbedding
          : startSpeculativeQueryEmbedding({
              semanticQueryText: normalizedRawQueryText,
              deps,
            })
        : undefined;
    const midstreamEmbedding = createMidstreamEmbeddingTracker({
      enabled:
        isHybridNonEmptyQuery &&
        typeof services.openRouter?.generateEmbedding === "function",
      rawNormalizedQueryText: normalizedRawQueryText,
      deps,
    });
    const speculativeScope: PreResolvedQdrantSearchScope | undefined =
      isHybridNonEmptyQuery
        ? startSpeculativeQdrantSearchScope({
            userId,
            filters: speculativeFilters,
            deps,
            existingScope: options?.existingScope,
          })
        : undefined;

    if (basePrepared.requiresServerSideSearchPrep && queryText) {
      const effectiveQuery = effectiveQueryText ?? queryText;
      const rewritePreparationStartedAt = Date.now();
      const legacyShouldRewrite =
        isLikelyNaturalLanguageSearchQuery(queryText) ||
        countSearchQueryTerms(queryText) > 1;
      const rewriteDecision = resolveSearchRewriteDecision({
        query: queryText,
        mode: options?.rewriteDecisionMode ?? getSearchRewriteDecisionMode(),
        explicitRewrite: input.rewriteQuery,
        legacyShouldRewrite,
        contentTypes: input.contentTypes,
        now: options?.now,
      });
      const shouldRewriteQuery = rewriteDecision.effectiveAction === "rewrite";
      const shouldCheckCacheBeforeSelectiveSkip =
        input.rewriteQuery == null &&
        rewriteDecision.mode === "selective" &&
        rewriteDecision.classification === "skip";
      const rewriteCache =
        input.rewriteQuery !== false &&
        !isReadOnlyDemoSearch(deps) &&
        isSearchRewriteCacheEnabled() &&
        (shouldRewriteQuery || shouldCheckCacheBeforeSelectiveSkip)
          ? yield* Effect.tryPromise({
              try: () =>
                buildSearchRewriteCacheContext({
                  deps,
                  userId,
                  queryText: effectiveQuery,
                  searchMode: basePrepared.searchMode,
                  contentTypes: input.contentTypes,
                }),
              catch: (error) => error,
            })
          : undefined;
      const billingContext =
        deps.aiBillingWorkflow.getRequestUserActionBillingContext({
          request: deps.request,
          userId,
        });
      const deferProviderRewriteOnCacheMiss =
        options?.deferUncertainRewrite === true &&
        input.rewriteQuery == null &&
        rewriteDecision.mode === "selective" &&
        rewriteDecision.classification === "uncertain";
      const canClassifyWithJev = yield* hasJevKeyEffect(deps);
      const rewritePlanning = yield* resolveSearchRewritePlanning({
        logger: services.logger,
        backendSentry: services.backendSentry,
        queryText: effectiveQuery,
        shouldRewriteQuery,
        decision: rewriteDecision,
        billingContext,
        openRouter: services.openRouter,
        onEmbeddingQuery: midstreamEmbedding.onEmbeddingQuery,
        cache: rewriteCache,
        deferProviderRewriteOnCacheMiss,
        classifyQuery: canClassifyWithJev
          ? (signal) =>
              deps.searchWorkflow.classifyJev({
                query: effectiveQuery,
                billingContext,
                signal,
              })
          : undefined,
      });
      const jevClassification = rewritePlanning.jevClassification;
      const resolvedRewriteIntent = applyJevClassificationToRewriteIntent({
        queryText: effectiveQuery,
        rewriteResult: rewritePlanning.rewriteResult,
        normalizedRewriteResult:
          rewritePlanning.metadata.debug?.normalizedRewriteResult,
        jevClassification,
      });
      namedEntityMentions =
        rewritePlanning.metadata.status === "llm_succeeded"
          ? normalizeNamedEntityQueryMentions(
              resolvedRewriteIntent.namedEntityMentions,
            )
          : undefined;
      queryDateFilter =
        deterministicDateMatch?.dateFilter ?? resolvedRewriteIntent.dateFilter;
      const resolvedRewriteIntentWithDate =
        queryDateFilter && !resolvedRewriteIntent.dateFilter
          ? {
              ...resolvedRewriteIntent,
              dateFilter: queryDateFilter,
            }
          : resolvedRewriteIntent;
      if (
        rewriteDecision.reason === "retrieval_time_frame" &&
        !queryDateFilter
      ) {
        return yield* Effect.fail(
          new Error(
            "Could not resolve the search time frame. Please select the dates in the date filter.",
          ),
        );
      }
      searchRewrite = yield* Effect.try({
        try: () =>
          mergeSearchRewriteMetadata({
            metadata: rewritePlanning.metadata,
            resolvedRewriteIntent: resolvedRewriteIntentWithDate,
            jevClassification,
            hasDeterministicDate: Boolean(deterministicDateMatch),
          }),
        catch: (error) => error,
      });
      rewritePreparationMs = Date.now() - rewritePreparationStartedAt;

      const deterministicPlanningStartedAt = Date.now();
      const detectedFilters = resolveDetectedSearchFilters(
        input.contentTypes,
        effectiveQuery,
        resolvedRewriteIntentWithDate,
      );
      resolvedContentTypes = detectedFilters.contentTypes;
      // The flags of the request win over the flags that the query implies.
      mediaIntent = input.mediaIntent
        ? { ...detectedFilters.mediaIntent, ...input.mediaIntent }
        : detectedFilters.mediaIntent;
      const resolvedIntentAwareSearchText = resolveIntentAwareSearchText(
        effectiveQuery,
        resolvedRewriteIntentWithDate,
      );
      resolvedQueryText = resolvedIntentAwareSearchText.queryText;
      resolvedQueryTextMatchMode =
        resolvedIntentAwareSearchText.queryTextMatchMode;
      strictIntentApplied = resolvedIntentAwareSearchText.strictIntentApplied;
      intentConfidence = resolvedRewriteIntentWithDate.intentConfidence;
      anchorGroups = resolvedIntentAwareSearchText.anchorGroups;
      phraseGroups = resolvedIntentAwareSearchText.phraseGroups;
      compiledSearchPlan = buildCompiledSearchPlan({
        originalQueryText: effectiveQuery,
        rewriteResult: resolvedRewriteIntentWithDate,
        plannerApplied: rewritePlanning.plannerApplied,
      });
      deterministicPlanningMs = Date.now() - deterministicPlanningStartedAt;
    }

    const {
      requiresServerSideSearchPrep: _requiresServerSideSearchPrep,
      ...prepared
    } = basePrepared;

    const resolvedFilters = {
      ...prepared.searchParams.filters,
      contentTypes: resolvedContentTypes,
      mediaIntent,
      timeRange: intersectSearchDateFilter(
        prepared.searchParams.filters.timeRange,
        queryDateFilter,
      ),
    };
    yield* Effect.try({
      try: () => deps.request?.signal?.throwIfAborted(),
      catch: (error) => error,
    });
    const namedEntityIndexingEnabled =
      options?.namedEntityIndexingEnabled ??
      (namedEntityIndexingEnabledPromise
        ? yield* Effect.tryPromise({
            try: () => namedEntityIndexingEnabledPromise,
            catch: (error) => error,
          })
        : false);
    yield* Effect.try({
      try: () => deps.request?.signal?.throwIfAborted(),
      catch: (error) => error,
    });
    const entityResolution =
      effectiveQueryText &&
      prepared.searchMode === "hybrid" &&
      namedEntityIndexingEnabled
        ? yield* resolveQueryNamedEntitiesEffect({
            deps,
            userId,
            queryText: effectiveQueryText,
            filters: resolvedFilters,
            mentions: namedEntityMentions,
            anchorGroups,
            allowModelResolution: input.rewriteQuery !== false,
          })
        : undefined;

    if (
      entityResolution?.plan.entities.length &&
      compiledSearchPlan &&
      effectiveQueryText
    ) {
      // Identity qualifiers and relationships remain part of vector relevance.
      compiledSearchPlan = {
        ...compiledSearchPlan,
        semanticQueryText: effectiveQueryText,
      };
    }

    const resolvedScopeKey = speculativeScope
      ? buildQdrantSearchScopeKey(
          buildSpeculativeQdrantScopePayload({
            userId,
            filters: resolvedFilters,
            namedEntityRetrieval: entityResolution?.plan,
          }),
        )
      : undefined;
    const reusableSpeculativeScope =
      speculativeScope && speculativeScope.scopeKey === resolvedScopeKey
        ? speculativeScope
        : undefined;

    const requestPreparationMs = Date.now() - preparationStartedAt;
    options?.onPreparationTimings?.({
      preparationMs: requestPreparationMs,
      rewriteMs: searchRewrite?.debug?.timings?.rewriteMs,
      classificationMs: searchRewrite?.debug?.timings?.classificationMs,
    });

    const preparedResult: PreparedSearchRequest = {
      ...prepared,
      ...(shouldIncludeSearchTimingDebug()
        ? {
            preparationTimings: {
              basePreparationMs,
              rewritePreparationMs,
              deterministicPlanningMs,
              requestPreparationMs,
            },
          }
        : {}),
      searchParams: {
        ...prepared.searchParams,
        compiledSearchPlan,
        searchRewrite,
        peopleSearchTerms: namedEntityIndexingEnabled
          ? prepared.searchParams.peopleSearchTerms
          : [],
        namedEntityRetrieval: entityResolution?.plan,
        namedEntityResolution: entityResolution
          ? {
              version: NAMED_ENTITY_QUERY_POLICY_VERSION,
              requestedMentions: entityResolution.mentions.length,
              resolvedEntities: entityResolution.plan.entities.length,
              unresolvedMentions: entityResolution.resolutions.filter(
                (resolution) => resolution.status === "unresolved",
              ).length,
              durationMs: entityResolution.durationMs,
            }
          : undefined,
        queryText: resolvedQueryText,
        queryTextMatchMode: resolvedQueryTextMatchMode,
        strictIntentApplied,
        intentConfidence,
        anchorGroups,
        phraseGroups,
        filters: resolvedFilters,
      },
    };

    const activeSpeculativeQueryEmbedding = midstreamEmbedding.selectActive(
      compiledSearchPlan?.semanticQueryText,
      speculativeQueryEmbedding,
    );
    const speculativePrefetch: SpeculativeSearchPrefetch | undefined =
      activeSpeculativeQueryEmbedding || reusableSpeculativeScope
        ? {
            queryEmbedding: activeSpeculativeQueryEmbedding,
            scope: reusableSpeculativeScope,
          }
        : undefined;
    if (speculativePrefetch) {
      if (options?.speculativePrefetchSlot) {
        options.speculativePrefetchSlot.prefetch = speculativePrefetch;
      }
      rememberSpeculativePrefetch(preparedResult, speculativePrefetch);
    }

    return preparedResult;
  });
}

export function prepareSearchRequest(
  input: SearchContentInput,
  deps: FunctionHandlerDeps,
  options?: PrepareSearchRequestOptions,
): Promise<PreparedSearchRequest> {
  return runBoundaryEffect(prepareSearchRequestEffect(input, deps, options), {
    signal: deps.request?.signal,
  });
}
