import { createSearchContainerWidth } from "./search-container-width";
import { createSearchEntityEvents } from "./search-entity-events";
import { createSearchExternalAgent } from "./search-external-agent";
import { createSearchLoadGestures } from "./search-load-gestures";
import type { SearchLogicCore, SearchLogicPlugins } from "./search-logic-core";
import type { SearchLogicRuntime } from "./search-logic-runtime";
import { createSearchRelatedContent } from "./search-related-content";
import { createSearchRequestTracking } from "./search-request-tracking";
import { createSearchResultDeletion } from "./search-result-deletion";
import { createSearchResultKeyboard } from "./search-result-keyboard";
import { createSearchResultList } from "./search-result-list";
import { createSearchResultMerges } from "./search-result-merges";
import { createSearchResultMutations } from "./search-result-mutations";
import { createSearchResultNavigation } from "./search-result-navigation";
import { createSearchResultProcessing } from "./search-result-processing";
import { createSearchResultSelection } from "./search-result-selection";
import { createSearchScopedContentSet } from "./search-scoped-content-set";

export interface EntityResultListPartsContext {
  readonly core: Omit<SearchLogicCore, "plugins" | "searchPerformance"> & {
    readonly plugins: Pick<SearchLogicPlugins, "confirmation">;
  };
  readonly runtime: SearchLogicRuntime;
  readonly loadContent: () => Promise<void>;
  readonly loadMore: () => Promise<void>;
  readonly addTagFilter: (tagId: string) => Promise<void>;
}

/** A list of known entities has no search box, so there is no query to submit. */
const submitNoQuery = async (): Promise<void> => undefined;

/**
 * Creates the parts of the SearchLogic that a list of known entities needs,
 * and connects them. The parts that search, filter and manage views stay out.
 */
export function createEntityResultListParts({
  core,
  runtime,
  loadContent,
  loadMore,
  addTagFilter,
}: EntityResultListPartsContext) {
  // The search records its own performance; a list of known entities does not search.
  const searchPerformance = {
    noteSubmitKey: () => undefined,
    reportCommittedResults: () => undefined,
  };
  const merges = createSearchResultMerges(core);
  const requests = createSearchRequestTracking({ ...core, runtime });
  const container = createSearchContainerWidth({
    ...core,
    runtime,
    setViewMode: (viewMode) => core.setState({ viewMode }),
  });
  const related = createSearchRelatedContent({
    ...core,
    runtime,
    hydrateMissingTagEntities: (...args) =>
      results.hydrateMissingTagEntities(...args),
    streams: () => requests,
  });
  const results = createSearchResultProcessing({
    ...core,
    getSignal: requests.getSearchSignal,
    runtime,
    related: () => related,
  });
  const scoped = createSearchScopedContentSet({
    ...core,
    startSearch: requests.startSearch,
    runtime,
    results: () => results,
    loadContent,
  });
  const agent = createSearchExternalAgent({
    ...core,
    runtime,
    source: () => ({
      getAllContentSearchSourceParams: () => ({ includeUserLibrary: true }),
    }),
    getSelectionState: (...args) => selection.getSelectionState(...args),
  });
  const selection = createSearchResultSelection({
    ...core,
    runtime,
    getNavigableResults: (...args) => nav.getNavigableResults(...args),
    deletion: () => deletion,
    saveTags: (...args) => mutations.saveTags(...args),
  });
  const deletion = createSearchResultDeletion({
    ...core,
    runtime,
    selection: () => selection,
  });
  const mutations = createSearchResultMutations({
    ...core,
    deletion: () => deletion,
    selection: () => selection,
    merges: () => merges,
    getOpenSearchResultContext: (...args) =>
      keyboard.getOpenSearchResultContext(...args),
    agent: () => agent,
    addTagFilterAndOpenSidebar: addTagFilter,
    // Only the library shows failed saves.
    inbox: () => ({
      removeFailedUrlInboxEntry: async () => undefined,
      retryFailedUrlInboxEntry: async () => undefined,
    }),
    view: () => ({
      showNotes: (...args) => core.getInputs().onOpenNotes?.(...args),
    }),
    submitNamedEntityFeedback: async (params) => {
      await core.deps.bgModules.search.submitNamedEntityFeedback(params);
    },
  });
  const resultList = createSearchResultList({
    ...core,
    searchPerformance,
    runtime,
    selection: () => selection,
  });
  const nav = createSearchResultNavigation({
    ...core,
    resultList: () => resultList,
    selection: () => selection,
    loadMore,
  });
  const keyboard = createSearchResultKeyboard({
    ...core,
    searchPerformance,
    runtime,
    mutations: () => mutations,
    nav: () => nav,
    submitQuery: async () => "submitted",
    submitCurrentQuery: submitNoQuery,
    submitDraftQuery: submitNoQuery,
  });
  const gestures = createSearchLoadGestures({
    ...core,
    runtime,
    loadContent,
    loadMore,
  });
  const entityEvents = createSearchEntityEvents({
    ...core,
    merges: () => merges,
    mutations: () => mutations,
    streams: () => requests,
  });
  return {
    requests,
    container,
    scoped,
    agent,
    selection,
    mutations,
    resultList,
    nav,
    keyboard,
    gestures,
    entityEvents,
  };
}
