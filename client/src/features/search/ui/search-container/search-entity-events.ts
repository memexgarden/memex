import { Effect } from "effect";
import { cacheRead } from "@/features/core/utils/cache-read";
import type { ContentEntity } from "@app/common/features/page-interactions/types";
import { runSearch } from "./run-search";
import type { SearchLogicCore } from "./search-logic-core";
import type { SearchRequestTracking } from "./search-request-tracking";
import type { SearchResultMerges } from "./search-result-merges";
import type { SearchResultMutations } from "./search-result-mutations";

/** What the entity events read and change in their Logic. */
export interface SearchEntityEventsContext extends Pick<
  SearchLogicCore,
  "deps" | "getInputs" | "getSignal" | "getState" | "setState"
> {
  readonly merges: () => Pick<
    SearchResultMerges,
    "mergeCreatedEntityIntoResults" | "mergeUpdatedEntityIntoResults"
  >;
  readonly mutations: () => Pick<
    SearchResultMutations,
    "removePendingSearchEntriesForResultIds"
  >;
  readonly streams: () => Pick<SearchRequestTracking, "getSearchSignal">;
}

/** Keeps the shown results in step with entities that are created or changed. */
export function createSearchEntityEvents(ctx: SearchEntityEventsContext) {
  /**
   * Loads the note presence of the shown results that changed on another
   * touchpoint or on the server. Without ids every shown result reloads,
   * its entity included; with ids the global logic already reloads those.
   */
  const refreshResultsChangedElsewhere = (
    entityIds: Set<string> | null,
  ): void => {
    const results = ctx
      .getState()
      .filteredResults.filter(
        (result) =>
          !result.isFake && (entityIds == null || entityIds.has(result.id)),
      );
    if (results.length === 0) {
      return;
    }
    const { deps } = ctx;
    const signal = ctx.getSignal();
    void runSearch(
      Effect.all(
        [
          cacheRead((signal) =>
            deps.bgModules.search.loadSearchResultNotePresence(
              { results },
              { signal },
            ),
          ),
          entityIds == null
            ? cacheRead(async () =>
                deps.globalLogic.refreshContentEntities(
                  results.map((result) => result.id),
                ),
              )
            : Effect.void,
        ],
        { concurrency: "unbounded" },
      ).pipe(
        Effect.map(([notePresence]) =>
          ctx.setState({
            searchResultNotePresenceByContentEntityId: {
              ...ctx.getState().searchResultNotePresenceByContentEntityId,
              ...notePresence,
            },
          }),
        ),
        Effect.catch((error) =>
          Effect.sync(() => {
            if (signal.aborted) return;
            deps.bgModules.errorHandling.events.emitDetached({
              type: "captureError",
              error,
              options: {
                context: "search-results:refresh-changed-elsewhere",
                errorClass: "yellow",
              },
            });
          }),
        ),
      ),
      // A new search replaces the results that this read belongs to.
      ctx.streams().getSearchSignal(),
      undefined,
    );
  };

  const applyEntityEvent = (event: {
    type: "entityCreated" | "entityUpdated";
    entity: ContentEntity;
  }): void => {
    if (event.type === "entityCreated") {
      const shouldMergePendingPdfImport =
        ctx.getInputs().displayContext === "dashboard" &&
        event.entity.type === "pdf" &&
        ctx
          .getState()
          .filteredResults.some(
            (result) =>
              result.fakeType === "pending-pdf-import" &&
              result.pendingPdfImport?.status === "uploading",
          );
      const nextResults = shouldMergePendingPdfImport
        ? ctx.merges().mergeUpdatedEntityIntoResults(event.entity)
        : ctx.merges().mergeCreatedEntityIntoResults(event.entity);
      if (nextResults !== ctx.getState().filteredResults) {
        ctx.setState({ filteredResults: nextResults });
      }
      ctx
        .mutations()
        .removePendingSearchEntriesForResultIds(
          nextResults.map((result) => result.id),
        );
    } else {
      const nextResults = ctx
        .merges()
        .mergeUpdatedEntityIntoResults(event.entity);
      if (nextResults !== ctx.getState().filteredResults) {
        ctx.setState({ filteredResults: nextResults });
      }
    }
  };

  return { refreshResultsChangedElsewhere, applyEntityEvent };
}
