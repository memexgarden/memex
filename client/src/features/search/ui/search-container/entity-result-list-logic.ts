import { Effect } from "effect";
import { LatestRequest } from "@app/common/features/cancellation/utils/latest-request";
import { Logic } from "@app/common/features/core/logic/logic";
import { ConfirmationDialogPlugin } from "@/features/core/ui/components/confirmation-dialog";
import { cacheRead } from "@/features/core/utils/cache-read";
import { createInitialSearchState } from "../../utils/search-initial-state";
import { normalizeErrorMessage } from "../utils/normalize-error-message";
import { createEntityResultListParts } from "./entity-result-list-parts";
import { parsePersistedGridColumnCount } from "./grid-layout";
import { runSearch } from "./run-search";
import type { SearchLogicDeps, SearchLogicPlugins } from "./search-logic-core";
import { createSearchLogicRuntime } from "./search-logic-runtime";
import type {
  SearchLogicEvents,
  SearchLogicProps,
  SearchLogicState,
} from "./search-logic-types";
import {
  createSummaryScrollClaim,
  getSummaryErrorCount,
} from "./search-summary-failure";

const hasEntitySetChanged = (
  previous: Readonly<SearchLogicProps>,
  next: Readonly<SearchLogicProps>,
): boolean =>
  previous.contentEntitySet?.key !== next.contentEntitySet?.key ||
  previous.contentEntitySet?.ids.join("\0") !==
    next.contentEntitySet?.ids.join("\0") ||
  previous.contentEntitySetLoadState !== next.contentEntitySetLoadState ||
  previous.contentEntitySetEntityReadinessKey !==
    next.contentEntitySetEntityReadinessKey;

/**
 * Shows a list of known entities from the global cache with the same result
 * parts as the search. It has no query, filters, views or requests for
 * results, so their code does not load with the list.
 */
export class EntityResultListLogic extends Logic<
  SearchLogicDeps,
  SearchLogicState,
  SearchLogicEvents,
  Pick<SearchLogicPlugins, "confirmation">
> {
  private readonly runtime = createSearchLogicRuntime(this.signal);
  private readonly parts = createEntityResultListParts({
    core: {
      deps: this.deps,
      events: this.events,
      plugins: this.plugins,
      getState: () => this.state,
      setState: (updates) => this.setState(updates),
      getSignal: () => this.signal,
      getInputs: () => this.currentInputs,
      executeTask: (name, task) => this.executeTask(name, task),
      listen: (emitter, listener) => this.listen(emitter, listener),
      registerCleanup: (cleanup) => this.registerCleanup(cleanup),
      subscribe: (listener) => this.subscribe(listener),
    },
    runtime: this.runtime,
    loadContent: () => this.loadContent(),
    loadMore: () => this.loadMore(),
    addTagFilter: (tagId) => this.addTagFilter(tagId),
  });

  constructor(deps: SearchLogicDeps) {
    super({
      deps,
      initialState: createInitialSearchState({
        ...deps,
        ...deps.initialInputs,
      }),
      plugins: { confirmation: () => new ConfirmationDialogPlugin({}) },
    });
  }

  protected async onInitialize(): Promise<void> {
    this.runtime.summaryRequestOwner = this.signal;
    this.runtime.summaryRequest = new LatestRequest(this.signal);
    // The element's ref is not set again when this Logic restarts.
    this.parts.container.syncContainerResizeObserver();
    this.listen(this.currentInputs.events, (event) => {
      if (event.type === "contentEntitiesChanged") {
        this.parts.entityEvents.refreshResultsChangedElsewhere(
          new Set(event.entityIds),
        );
      } else if (event.type === "contentEntitiesResyncRequired") {
        this.parts.entityEvents.refreshResultsChangedElsewhere(null);
      } else if (
        event.type === "entityCreated" ||
        event.type === "entityUpdated"
      ) {
        this.parts.entityEvents.applyEntityEvent(event);
      }
    });
    this.runtime.inputsReady = true;
    await Promise.all([this.loadContent(), this.loadListSettings()]);
  }

  protected onInputsChange(previous: Readonly<SearchLogicProps>): void {
    // `onInitialize` shows the set of the inputs that it finds.
    if (!this.runtime.inputsReady) return;
    const inputs = this.currentInputs;
    const hasSetChanged = hasEntitySetChanged(previous, inputs);
    if (inputs.contentEntitySet?.updateMode !== "patch") {
      if (hasSetChanged) void this.loadContent();
      return;
    }
    if (hasSetChanged || previous.contentEntitySet?.updateMode !== "patch") {
      void this.showSet(
        cacheRead(() =>
          this.parts.scoped.patchScopedContentEntitySetFromCache(),
        ),
      );
    }
  }

  protected async onCleanup(): Promise<void> {
    this.runtime.inputsReady = false;
    this.deps.globalLogic.releaseDeferredBootBundle?.();
    this.runtime.pendingExternalAgentRequest?.window?.close();
    this.runtime.pendingExternalAgentRequest = null;
    this.parts.container.clearPendingContainerWidthUpdate();
    this.runtime.unobserveContainerResize?.();
    this.runtime.unobserveContainerResize = null;
    this.parts.requests.cancelSearch();
  }

  private readonly loadContent = (): Promise<void> =>
    this.showSet(
      Effect.try({
        try: () => {
          const { scoped, requests, keyboard } = this.parts;
          keyboard.clearSummarySelection();
          const searchId = requests.startSearch();
          requests.resetAnnotationHydrationTracking();
          if (
            this.currentInputs.contentEntitySetLoadState === "running" ||
            !scoped.showScopedContentEntitySet(searchId)
          ) {
            scoped.showPendingContentEntitySet();
            return;
          }
          this.deps.globalLogic.releaseDeferredBootBundle?.();
        },
        catch: (error) => error,
      }),
    );

  private showSet(show: Effect.Effect<void, unknown>): Promise<void> {
    return this.runList(show, "entity-result-list:show-set", (error) => ({
      loadState: "error",
      errorMessage: normalizeErrorMessage(error, "Search failed"),
    }));
  }

  private readonly loadMore = async (): Promise<void> => {
    const { loadState, loadMoreState, canLoadMore } = this.state;
    if (
      loadState === "running" ||
      loadMoreState === "running" ||
      loadMoreState === "error" ||
      !canLoadMore
    ) {
      return;
    }
    await this.runList(
      Effect.try({
        try: () => {
          this.setState({ loadMoreState: "running" });
          this.parts.scoped.loadScopedContentEntitySetFromCache({
            searchId: this.runtime.latestSearchId,
            offset: this.state.filteredResults.length,
            mode: "append",
          });
        },
        catch: (error) => error,
      }),
      "entity-result-list:load-more",
      () => ({ loadMoreState: "error" }),
    );
    this.parts.gestures.clearPendingLoadMoreRequest();
  };

  private runList(
    work: Effect.Effect<void, unknown>,
    context: string,
    getErrorState: (error: unknown) => Partial<SearchLogicState>,
  ): Promise<void> {
    const { signal } = this;
    return runSearch(
      work.pipe(
        Effect.catch((error) =>
          Effect.sync(() => {
            if (signal.aborted) return;
            this.setState(getErrorState(error));
            this.captureError(error, context);
          }),
        ),
      ),
      signal,
      undefined,
    );
  }

  /** Shows only the entities with the tag, as in the search, but without filters to open. */
  private async addTagFilter(tagId: string): Promise<void> {
    if (this.state.selectedTagIds.includes(tagId)) return;
    this.setState({ selectedTagIds: [...this.state.selectedTagIds, tagId] });
    await this.loadContent();
  }

  /** The selection and the column limit that the user set in the library. */
  private loadListSettings(): Promise<void> {
    const { signal } = this;
    return this.executeTask("initLoad", () =>
      cacheRead(() =>
        Promise.all([
          this.deps.bgModules.searchPersistence.getGridMaxColumnCount(),
          this.currentInputs.selectionController?.initializeFromStorage(),
        ]),
      ).pipe(
        Effect.map(([persistedGridMaxColumnCount]) => {
          const gridMaxColumnCount = parsePersistedGridColumnCount(
            persistedGridMaxColumnCount,
          );
          if (gridMaxColumnCount != null) this.setState({ gridMaxColumnCount });
        }),
        Effect.tapError((error) =>
          Effect.sync(() => {
            if (signal.aborted) return;
            this.captureError(error, "search-initial-preferences-load-failed");
          }),
        ),
      ),
    );
  }

  private captureError(error: unknown, context: string): void {
    this.deps.bgModules.errorHandling.events.emitDetached({
      type: "captureError",
      error,
      options: { context, errorClass: "yellow" },
    });
  }

  setSelectedReferenceMode = (
    selectedReferenceMode: SearchLogicState["selectedReferenceMode"],
  ): void => {
    if (this.state.selectedReferenceMode === selectedReferenceMode) return;
    this.parts.keyboard.clearSummarySelection();
    this.setState({ selectedReferenceMode });
  };

  claimSummaryScroll = createSummaryScrollClaim();
  selectSummaryErrorForEntity = this.select(getSummaryErrorCount, {
    keyed: true,
  });
  getContainerElementRef = this.parts.container.getContainerElementRef;
  tryTriggerLoadMore = this.parts.gestures.tryTriggerLoadMore;
  clearPendingLoadMoreRequest = this.parts.gestures.clearPendingLoadMoreRequest;
  refreshContentFromPullGesture =
    this.parts.gestures.refreshContentFromPullGesture;
  setDragSelection = this.parts.selection.setDragSelection;
  updateDragSelection = this.parts.selection.updateDragSelection;
  cancelDragSelection = this.parts.selection.cancelDragSelection;
  finishDragSelection = this.parts.selection.finishDragSelection;
  closeExternalAgentConnectionGate =
    this.parts.agent.closeExternalAgentConnectionGate;
  resumeExternalAgentRequest = this.parts.agent.resumeExternalAgentRequest;
  continueRequestWithOpenRouter =
    this.parts.agent.continueRequestWithOpenRouter;
  deleteEntity = this.parts.mutations.deleteEntity;
  readonly resultCardActions = this.parts.mutations.resultCardActions;
  readonly resultCardActionsWithOpenNotes =
    this.parts.mutations.resultCardActionsWithOpenNotes;
  addContentEntitiesToCache = this.parts.mutations.addContentEntitiesToCache;
  openVideoMiniPlayer = this.parts.mutations.openVideoMiniPlayer;
  emitResultCardEvent = this.parts.mutations.emitResultCardEvent;
  getAllResults = this.parts.resultList.getAllResults;
  reportCommittedSearchResults =
    this.parts.resultList.reportCommittedSearchResults;
  setVisibleResultIds = this.parts.resultList.setVisibleResultIds;
  setGridNavigationItems = this.parts.resultList.setGridNavigationItems;
  focusResultIndex = this.parts.nav.focusResultIndex;
  clearFocusedResultSelection = this.parts.nav.clearFocusedResultSelection;
  getSelectedNavigableResultId = this.parts.nav.getSelectedNavigableResultId;
  selectResultEntity = this.parts.keyboard.selectResultEntity;
  getResultLinkUrl = this.parts.keyboard.getResultLinkUrl;
  handleKeyboardEvent = this.parts.keyboard.handleKeyboardEvent;
}
