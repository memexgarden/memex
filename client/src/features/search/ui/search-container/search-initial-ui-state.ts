import { Effect } from "effect";
import { cacheRead } from "@/features/core/utils/cache-read";
import { createSearchEntityEvents } from "./search-entity-events";
import type { SearchEntityEventsContext } from "./search-entity-events";
import type { SearchLogicCore } from "./search-logic-core";
import type { SearchLogicRuntime } from "./search-logic-runtime";
import type { SearchFilterOptions } from "./search-filter-options";
import type { SearchFilterUpdates } from "./search-filter-updates";
import type { SearchDashboardPersistence } from "./search-dashboard-persistence";
import type { SearchContainerWidth } from "./search-container-width";
import type { SearchEventStreams } from "./search-event-streams";
import type { DashboardSearchStateCache } from "@/features/dashboard/types";
import type { SearchFilterSearchMode } from "./search-logic-types";
import { DASHBOARD_SEARCH_VIEW_MODE_STORAGE_KEY } from "../../storage/search-storage";
import {
  isResultCardViewMode,
  isDashboardFilterSidebarMode,
} from "../../utils/search-initial-filter-state";
import { parsePersistedGridColumnCount } from "./grid-layout";

/** What the initial UI state load and the entity events read and change in the SearchLogic. */
export interface SearchInitialUiStateContext extends Pick<
  SearchLogicCore,
  "deps" | "executeTask" | "getInputs" | "getSignal" | "getState" | "setState"
> {
  readonly runtime: Pick<
    SearchLogicRuntime,
    "inputsReady" | "pendingExternalAgentRequest" | "unobserveContainerResize"
  >;
  readonly filterUpdates: () => Pick<
    SearchFilterUpdates,
    "applySearchFilterUpdates" | "notifyFiltersOpenChange"
  >;
  readonly filterOptions: () => Pick<
    SearchFilterOptions,
    "cancelFilterOptionReads"
  >;
  readonly persist: () => Pick<
    SearchDashboardPersistence,
    | "persistDashboardGridMaxColumnCount"
    | "shouldPersistDashboardResultViewMode"
  >;
  readonly merges: SearchEntityEventsContext["merges"];
  readonly mutations: SearchEntityEventsContext["mutations"];
  readonly container: () => Pick<
    SearchContainerWidth,
    "clearPendingContainerWidthUpdate"
  >;
  readonly streams: () => Pick<
    SearchEventStreams,
    "abortActiveSearchStreams" | "getSearchSignal"
  >;
}

/** Loads the initial UI state and the dashboard cache, applies entity events and cleans up when the Logic stops. */
export function createSearchInitialUiState(ctx: SearchInitialUiStateContext) {
  const applyDashboardSearchCacheOverrides = async (
    dashboardSearchState: DashboardSearchStateCache,
    options: { searchMode?: SearchFilterSearchMode } = {},
  ): Promise<void> => {
    const query = dashboardSearchState.query;
    const isVectorSearchRequired =
      dashboardSearchState.searchMode === "hybrid" && query.trim() !== "";

    ctx.setState({
      searchMode: dashboardSearchState.searchMode,
      searchDepthMode: "thorough",
    });
    await ctx.filterUpdates().applySearchFilterUpdates(
      {
        query,
        draftQuery: query,
        selectedIndex: undefined,
        isVectorSearchRequired,
        startDate: dashboardSearchState.filters.startDate,
        endDate: dashboardSearchState.filters.endDate,
        relativeTimeRange: dashboardSearchState.filters.relativeTimeRange,
        contentTypes: dashboardSearchState.filters.contentTypes,
        excludedContentTypes: dashboardSearchState.filters.excludedContentTypes,
        selectedTagIds: dashboardSearchState.filters.selectedTagIds,
        tagFilterMode: dashboardSearchState.filters.tagFilterMode,
      },
      {
        searchMode: options.searchMode,
      },
    );
  };

  /** Gives whether the start of the page can continue. */
  const loadInitialUiState = async (): Promise<boolean> => {
    const signal = ctx.getSignal();
    let didInitialize = false;
    await ctx.executeTask("initLoad", () =>
      Effect.gen(function* () {
        const shouldForceClosedOnMobileDashboard =
          ctx.getInputs().displayContext === "dashboard" &&
          ctx.getInputs().dashboardViewType === "mobilePhone";
        const [
          _selectionInit,
          isFiltersOpen,
          persistedDashboardViewMode,
          persistedGridMaxColumnCount,
          persistedDashboardFilterSidebarMode,
          persistedSelectedContentIds,
        ] = yield* cacheRead(() =>
          Promise.all([
            ctx.getInputs().selectionController?.initializeFromStorage() ??
              Promise.resolve(),
            ctx.getInputs().displayContext === "dashboard"
              ? Promise.resolve(
                  ctx.getInputs().initialDashboardFilterSidebarState?.isOpen,
                )
              : ctx.deps.bgModules.settings.getLocalSetting(
                  "isSearchFiltersOpen",
                ),
            ctx.persist().shouldPersistDashboardResultViewMode()
              ? ctx.deps.bgModules.dashboard.getPersistedValue(
                  DASHBOARD_SEARCH_VIEW_MODE_STORAGE_KEY,
                )
              : Promise.resolve(null),
            ctx.deps.bgModules.searchPersistence.getGridMaxColumnCount(),
            ctx.getInputs().displayContext === "dashboard"
              ? Promise.resolve(
                  ctx.getInputs().initialDashboardFilterSidebarState?.mode,
                )
              : Promise.resolve(null),
            !ctx.getInputs().selectionController
              ? ctx.deps.bgModules.searchPersistence.getSelectedContentIds()
              : Promise.resolve(null),
          ]),
        );
        yield* Effect.try({
          try: () => {
            if (
              !ctx.getInputs().selectionController &&
              Array.isArray(persistedSelectedContentIds)
            ) {
              ctx.setState({
                selectedContentIds: persistedSelectedContentIds,
              });
            }

            if (
              !shouldForceClosedOnMobileDashboard &&
              typeof isFiltersOpen === "boolean"
            ) {
              ctx.filterUpdates().notifyFiltersOpenChange(isFiltersOpen);
              ctx.setState({ isFiltersOpen });
            }

            if (
              ctx.getInputs().displayContext === "dashboard" &&
              ctx.getInputs().persistDashboardViewMode !== false &&
              isResultCardViewMode(persistedDashboardViewMode)
            ) {
              ctx.setState({
                viewMode: persistedDashboardViewMode,
              });
            }

            const gridMaxColumnCount = parsePersistedGridColumnCount(
              persistedGridMaxColumnCount,
            );
            if (
              gridMaxColumnCount != null &&
              gridMaxColumnCount !== ctx.getState().gridMaxColumnCount
            ) {
              ctx.setState({ gridMaxColumnCount });
              // The dashboard's copy was missing or out of date, so the
              // next first render takes this one.
              if (
                ctx.getInputs().displayContext === "dashboard" &&
                ctx.getInputs().persistDashboardViewMode !== false &&
                ctx.getInputs().initialDashboardSearchState != null
              ) {
                ctx
                  .persist()
                  .persistDashboardGridMaxColumnCount(gridMaxColumnCount);
              }
            }

            if (ctx.getInputs().displayContext === "dashboard") {
              ctx.setState({
                dashboardFilterSidebarMode: isDashboardFilterSidebarMode(
                  persistedDashboardFilterSidebarMode,
                )
                  ? persistedDashboardFilterSidebarMode
                  : "locked",
              });
            }
          },
          catch: (error) => error,
        });
        didInitialize = true;
      }).pipe(
        Effect.tapError((error) =>
          Effect.sync(() => {
            if (signal.aborted) return;
            ctx.deps.bgModules.errorHandling.events.emitDetached({
              type: "captureError",
              error,
              options: {
                context: "search-initial-preferences-load-failed",
                errorClass: "yellow",
              },
            });
          }),
        ),
      ),
    );
    return didInitialize;
  };

  const onCleanup = async (): Promise<void> => {
    ctx.runtime.inputsReady = false;
    ctx.deps.globalLogic.releaseDeferredBootBundle?.();
    ctx.runtime.pendingExternalAgentRequest?.window?.close();
    ctx.runtime.pendingExternalAgentRequest = null;
    ctx.filterOptions().cancelFilterOptionReads();
    ctx.container().clearPendingContainerWidthUpdate();
    ctx.runtime.unobserveContainerResize?.();
    ctx.runtime.unobserveContainerResize = null;
    await ctx.streams().abortActiveSearchStreams();
  };

  return {
    ...createSearchEntityEvents(ctx),
    applyDashboardSearchCacheOverrides,
    loadInitialUiState,
    onCleanup,
  };
}

export type SearchInitialUiState = ReturnType<
  typeof createSearchInitialUiState
>;
