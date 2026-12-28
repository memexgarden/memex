import { Effect } from "effect";
import { cacheRead } from "@/features/core/utils/cache-read";
import { runRpcRead } from "@/features/core/utils/rpc/run-rpc-read";
import type { CommonAppDependencies } from "@/features/core/live/setup/types";
import type { SearchStreamEvent } from "@app/common/features/cloud-functions/services/types";
import { hydrateCompactTagEntities } from "@app/common/features/core/utils/content/compact-tag";
import { prepareSearchRequestBase } from "@app/common/features/search/utils/prepare-search-request";
import {
  streamPreparedSearchEvents,
  type PreparedSearchStreamDeps,
} from "@app/common/features/search/utils/stream-prepared-search-events";
import type { PreparedSearchRequestBase } from "@app/common/features/search/utils/stream-search";
import type { SearchBackgroundContentInput } from "../logic/types";
import { recordDashboardSearchActivity } from "./dashboard-search-warm-up";
import {
  buildStreamSearchFunctionInput,
  isDirectClientSearch,
  isPrivateLibraryBrowse,
  shouldPrepareStreamSearchOnClient,
  withExperimentalCoverageRanking,
} from "./stream-search-request";

interface StreamSearchContentInput {
  params: SearchBackgroundContentInput;
  signal: AbortSignal;
  services: Pick<CommonAppDependencies["services"], "auth" | "cloudFunctions">;
  storage: {
    pageInteractions: Pick<
      CommonAppDependencies["storage"]["pageInteractions"],
      "getTagIdsByName" | "lexicalSearch" | "hybridSearch"
    >;
  };
  isCoverageRankingEnabled: () => Promise<boolean>;
}

type PreparedStreamSearch =
  | {
      resolvedParams: SearchBackgroundContentInput;
      user: { uid: string } | null;
      userLoaded: true;
      prepared: PreparedSearchRequestBase | null;
    }
  | {
      resolvedParams: SearchBackgroundContentInput;
      user: null;
      userLoaded: false;
      prepared: null;
    };

function needsTagOwnerUserId(rawTags: unknown): boolean {
  return (
    Array.isArray(rawTags) &&
    rawTags.some(
      (raw) =>
        raw != null &&
        typeof raw === "object" &&
        !Array.isArray(raw) &&
        typeof (raw as { id?: unknown }).id === "string" &&
        (raw as { id: string }).id.length > 0 &&
        typeof (raw as { name?: unknown }).name === "string" &&
        (raw as { name: string }).name.length > 0 &&
        !(
          typeof (raw as { user_id?: unknown }).user_id === "string" &&
          (raw as { user_id: string }).user_id.length > 0
        ),
    )
  );
}

/**
 * Resolves search options and, only when a direct database read is eligible,
 * the account and tags. A cancelled search gives null.
 */
function prepareStreamSearch({
  params,
  signal,
  services,
  storage,
  isCoverageRankingEnabled,
}: StreamSearchContentInput): Promise<PreparedStreamSearch | null> {
  return runRpcRead(
    Effect.gen(function* () {
      const resolvedParams = isPrivateLibraryBrowse(params)
        ? params
        : yield* cacheRead(() =>
            withExperimentalCoverageRanking(params, isCoverageRankingEnabled),
          );
      if (!shouldPrepareStreamSearchOnClient(resolvedParams)) {
        return {
          resolvedParams,
          user: null,
          userLoaded: false as const,
          prepared: null,
        };
      }
      const user = yield* cacheRead(() => services.auth.getCurrentUser());
      const prepared = user
        ? yield* cacheRead(() =>
            prepareSearchRequestBase(
              {
                userId: user.uid,
                getTagIdsByName: (resolvedUserId, tagNames) =>
                  storage.pageInteractions.getTagIdsByName(
                    resolvedUserId,
                    tagNames,
                  ),
              },
              resolvedParams,
            ),
          )
        : null;
      return {
        resolvedParams,
        user,
        userLoaded: true as const,
        prepared,
      };
    }),
    signal,
  ).catch((error: unknown) => {
    if (signal.aborted) return null;
    throw error;
  });
}

/**
 * Streams the events of one search. A direct library read comes from the
 * database, each other search from the stream-search function.
 */
export async function* streamSearchContent(
  input: StreamSearchContentInput,
): AsyncIterableIterator<SearchStreamEvent> {
  const { signal, services, storage } = input;
  const preparation = await prepareStreamSearch(input);
  if (!preparation) return;
  const { resolvedParams, prepared } = preparation;
  if (prepared && isDirectClientSearch(prepared)) {
    const {
      requiresServerSideSearchPrep: _requiresServerSideSearchPrep,
      ...directPrepared
    } = prepared;

    const streamDeps: PreparedSearchStreamDeps = {
      executePreparedSearch: (nextPrepared, options) => {
        const executeSearch =
          nextPrepared.searchMode === "lexical"
            ? storage.pageInteractions.lexicalSearch
            : storage.pageInteractions.hybridSearch;

        return executeSearch(nextPrepared.searchParams, {
          user_id: nextPrepared.userId,
          projection: nextPrepared.projection,
          includeExtraEntities: options?.includeExtraEntities,
          includeNotes: resolvedParams.includeNotes,
          libraryBrowseCursor: resolvedParams.libraryBrowseCursor ?? null,
        });
      },
    };
    for await (const event of streamPreparedSearchEvents(
      streamDeps,
      directPrepared,
    )) {
      yield event;
    }
    return;
  }

  recordDashboardSearchActivity();
  const { stream } =
    await services.cloudFunctions.streamJsonCall<SearchStreamEvent>(
      "stream-search",
      buildStreamSearchFunctionInput(resolvedParams),
      {
        signal,
        skipJwtCheck: resolvedParams.demoSlug != null,
      },
    );

  let userLoaded = preparation.userLoaded;
  let ownerUserId = preparation.user?.uid;
  const loadTagOwnerUserId = () =>
    runRpcRead(
      cacheRead(() => services.auth.getCurrentUser()).pipe(
        Effect.map((currentUser) => {
          userLoaded = true;
          ownerUserId = currentUser?.uid;
          return ownerUserId;
        }),
      ),
      signal,
    );

  for await (const event of stream) {
    if (event.type === "results" && event.referencedTags != null) {
      const tagOwnerUserId =
        userLoaded || !needsTagOwnerUserId(event.referencedTags)
          ? ownerUserId
          : await loadTagOwnerUserId();
      yield {
        ...event,
        referencedTags: hydrateCompactTagEntities(
          event.referencedTags,
          tagOwnerUserId,
        ),
      };
      continue;
    }
    if (event.type === "browse_tags") {
      const tagOwnerUserId =
        userLoaded || !needsTagOwnerUserId(event.tags)
          ? ownerUserId
          : await loadTagOwnerUserId();
      yield {
        ...event,
        tags: hydrateCompactTagEntities(event.tags, tagOwnerUserId),
      };
      continue;
    }
    yield event;
  }
}
