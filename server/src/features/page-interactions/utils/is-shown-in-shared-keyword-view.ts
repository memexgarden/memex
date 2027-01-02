import { Effect } from "effect";
import type { ViewScopeV1 } from "@app/common/features/views/types";
import { attempt } from "../../core/utils/attempt";
import { hasViewExpressionQueryNode } from "../../core/utils/qdrant-keyword-match";
import type { FunctionHandlerDeps } from "./save-content-entity-shared";

export type SharedKeywordViewDeps = Pick<
  FunctionHandlerDeps,
  "searchWorkflow"
> & {
  storage: Pick<
    FunctionHandlerDeps["storage"],
    "pageInteractions" | "searchViewKeywords" | "views"
  >;
};

/**
 * Filters content entity IDs to those shown to the user by at least one shared
 * view with a text query. The database access rule omits keyword views because
 * only the search index knows their matches. Owned and granted views load once
 * per call, and unowned selectors resolve to their linked pages.
 */
export function filterShownInSharedKeywordViews(params: {
  deps: SharedKeywordViewDeps;
  userId: string;
  contentEntityIds: string[];
}): Effect.Effect<string[], unknown> {
  return Effect.gen(function* () {
    const { deps, userId } = params;
    const requestedIds = [...new Set(params.contentEntityIds)];
    if (requestedIds.length === 0) return [];

    const { pageInteractions, views, searchViewKeywords } = deps.storage;
    if (!views) {
      return yield* Effect.fail(new Error("Views storage is not configured"));
    }
    const [owned, granted] = yield* Effect.all(
      [views.listOwnedViews(userId), views.listGrantedViewResources(userId)],
      { concurrency: "unbounded" },
    );
    const viewsById = new Map(
      [...owned, ...granted.map(({ view }) => view)].map((view) => [
        view.id,
        view,
      ]),
    );
    const keywordViews = [...viewsById.values()].filter((view) =>
      hasViewExpressionQueryNode((view.scope as ViewScopeV1).expression),
    );
    if (keywordViews.length === 0) return [];

    const candidateIdsByRequestedId = new Map<string, string[]>();
    for (const contentEntityId of requestedIds) {
      const stored = yield* attempt(() =>
        pageInteractions.getStoredContentEntity({ contentEntityId }),
      );
      const candidateIds =
        stored?.type === "selector" && stored.user_id === null
          ? [
              ...new Set(
                yield* pageInteractions.listPagesOfHighlight(contentEntityId),
              ),
            ]
          : [contentEntityId];
      if (candidateIds.length > 0) {
        candidateIdsByRequestedId.set(contentEntityId, candidateIds);
      }
    }
    if (candidateIdsByRequestedId.size === 0) return [];

    const matchedIds = new Set<string>();
    for (const view of keywordViews) {
      const remainingIds = [...candidateIdsByRequestedId.keys()].filter(
        (id) => !matchedIds.has(id),
      );
      if (remainingIds.length === 0) break;

      const { expression } = view.scope as ViewScopeV1;
      // Any account can put its own tag on an item. As in the rule of the
      // database, the item must be in the library of the owner or of a writer.
      const writerUserIds = yield* searchViewKeywords.listViewWriterUserIds(
        view.id,
      );
      const libraryUserIds = [view.user_id, ...writerUserIds];
      const matchedCandidateCache = new Map<string, boolean>();

      for (const contentEntityId of remainingIds) {
        const candidateIds =
          candidateIdsByRequestedId.get(contentEntityId) ?? [];
        for (const candidateId of candidateIds) {
          let isShown = matchedCandidateCache.get(candidateId);
          if (isShown === undefined) {
            const isInLibrary = yield* Effect.forEach(
              libraryUserIds,
              (libraryUserId) =>
                searchViewKeywords.isContentEntityInLibrary({
                  userId: libraryUserId,
                  contentEntityId: candidateId,
                }),
              { concurrency: 5 },
            );
            if (!isInLibrary.includes(true)) {
              isShown = false;
            } else {
              const shownIds = yield* attempt((signal) =>
                deps.searchWorkflow.resolveViewExpressionContentEntityIds({
                  viewId: view.id,
                  viewOwnerId: view.user_id,
                  expression,
                  restrictToContentEntityId: candidateId,
                  writerUserIds,
                  signal,
                }),
              );
              isShown = shownIds.includes(candidateId);
            }
            matchedCandidateCache.set(candidateId, isShown);
          }
          if (isShown) {
            matchedIds.add(contentEntityId);
            break;
          }
        }
      }
    }

    return requestedIds.filter((id) => matchedIds.has(id));
  });
}

export function isShownInSharedKeywordView(params: {
  deps: SharedKeywordViewDeps;
  userId: string;
  contentEntityId: string;
}): Effect.Effect<boolean, unknown> {
  return filterShownInSharedKeywordViews({
    deps: params.deps,
    userId: params.userId,
    contentEntityIds: [params.contentEntityId],
  }).pipe(Effect.map((matched) => matched.includes(params.contentEntityId)));
}
