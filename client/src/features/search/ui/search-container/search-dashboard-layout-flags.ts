import type { ResolvedDashboardFilterSidebarMode } from "../search-filter-sidebar/search-filter-sidebar-types";
import { DASHBOARD_FULLSCREEN_FILTER_MAX_WIDTH_PX } from "./search-logic-constants";
import type { SearchComponentInnerProps } from "./search-component-props";
import { DASHBOARD_ACTION_LABEL_MIN_CONTAINER_WIDTH_PX } from "./search-container-constants";
import { getSearchPlaceholder } from "./search-placeholder";
import { getResultsLayoutFlags } from "./search-results-layout-flags";
import type { useSearchComponentInnerCore } from "./use-search-component-inner-core";

type GetDashboardLayoutFlagsInputs = {
  props: SearchComponentInnerProps;
} & Pick<
  ReturnType<typeof useSearchComponentInnerCore>,
  "logic" | "state" | "innerViewState"
>;
export const getDashboardLayoutFlags = ({
  props,
  logic,
  state,
  innerViewState,
}: GetDashboardLayoutFlagsInputs) => {
  "use memo";
  const resultsLayout = getResultsLayoutFlags(props);
  const {
    isOverlaySelect,
    isDashboard,
    dashboardViewType,
    isMobilePhoneDashboard,
  } = resultsLayout;
  const isMobile = props.isMobile;
  const isTouchDevice = props.deviceInfo.isTouchDevice;
  const isNarrowViewport =
    typeof window !== "undefined" && window.innerWidth <= 768;
  const searchPlaceholder = getSearchPlaceholder({
    isOverlaySelect,
    isPhoneLayout: isMobile || isNarrowViewport,
    mobileSearchPlaceholder: props.mobileSearchPlaceholder,
    pageScopeContentEntityId: props.pageScopeContentEntityId,
    selectedContentScope: state.selectedContentScope,
  });
  const hasImportableDraftUrls = logic.hasImportableQueryUrls(state.draftQuery);
  const shouldUseDashboardTouchInteractions = isDashboard && isTouchDevice;
  const isMobileSelectionAction =
    isMobile || shouldUseDashboardTouchInteractions;
  const isMobileTabletPortraitDashboard =
    isDashboard &&
    dashboardViewType === "mobileTablet" &&
    props.dashboardOrientation === "portrait";
  const isSingleColumnDashboard =
    isMobilePhoneDashboard || isMobileTabletPortraitDashboard;
  const shouldDeferStartupFocus =
    isDashboard &&
    dashboardViewType === "desktop" &&
    !props.isMobileDashboardPreview;
  const shouldAutoFocusSearchInput =
    props.autoFocusSearchInput === true ||
    (props.autoFocusSearchInput !== false && !props.isMobileDashboardPreview);
  const isAutomaticDashboardFocusRequest =
    shouldDeferStartupFocus &&
    shouldAutoFocusSearchInput &&
    props.focusSearchInputRequestKey === innerViewState.initialFocusRequestKey;
  const dashboardFilterAvailableWidth =
    props.dashboardViewportWidth == null
      ? state.containerWidth
      : Math.min(props.dashboardViewportWidth, state.containerWidth);
  const shouldUseFullscreenDashboardFilters =
    isSingleColumnDashboard ||
    dashboardFilterAvailableWidth < DASHBOARD_FULLSCREEN_FILTER_MAX_WIDTH_PX;
  const shouldHideDashboardActionLabels =
    state.containerWidth < DASHBOARD_ACTION_LABEL_MIN_CONTAINER_WIDTH_PX;
  const dashboardFilterSidebarMode: ResolvedDashboardFilterSidebarMode =
    isDashboard
      ? shouldUseFullscreenDashboardFilters
        ? "fullscreen"
        : state.dashboardFilterSidebarMode
      : "overlay";
  const controlledFilterSidebarState = props.controlledFilterSidebarState;
  const effectiveFilterSidebarMode =
    controlledFilterSidebarState?.mode ?? dashboardFilterSidebarMode;
  const effectiveIsFiltersOpen =
    controlledFilterSidebarState?.isOpen ?? state.isFiltersOpen;
  const effectiveToggleFilters =
    controlledFilterSidebarState?.onToggleOpen ?? logic.toggleFilters;
  const shouldDockFiltersInline =
    isDashboard && effectiveFilterSidebarMode === "locked";
  return {
    ...resultsLayout,
    effectiveIsFiltersOpen,
    shouldAutoFocusSearchInput,
    shouldDeferStartupFocus,
    isAutomaticDashboardFocusRequest,
    isMobile,
    searchPlaceholder,
    controlledFilterSidebarState,
    effectiveFilterSidebarMode,
    shouldDockFiltersInline,
    isTouchDevice,
    shouldHideDashboardActionLabels,
    isSingleColumnDashboard,
    isMobileSelectionAction,
    effectiveToggleFilters,
    hasImportableDraftUrls,
  };
};
