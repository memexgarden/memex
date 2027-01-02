import type { SearchComponentInnerProps } from "./search-component-props";
import type { SearchLogicState } from "./search-logic-types";

/**
 * The layout of the results list, which does not depend on the search controls.
 * Never add "use memo": the compiler then puts a hook in it, and its compiled
 * callers skip the call for equal props, which changes the order of the hooks.
 */
export const getResultsLayoutFlags = (props: SearchComponentInnerProps) => {
  const isOverlaySelect = props.displayContext === "overlay-select";
  const isNarrowViewport =
    typeof window !== "undefined" && window.innerWidth <= 768;
  const isDashboard = props.displayContext === "dashboard";
  const dashboardViewType = props.dashboardViewType ?? "desktop";
  const shouldUseDashboardTouchInteractions =
    isDashboard && props.deviceInfo.isTouchDevice;
  const isMobilePhoneDashboard =
    isDashboard && dashboardViewType === "mobilePhone";
  return {
    isSharedSearchMode: props.sharedSearchScope != null,
    sharedAssetUserId: props.sharedSearchScope?.ownerUserId,
    currentUserId: props.currentUserId,
    searchResultDateFormat: props.searchResultDateFormat,
    isOverlaySelect,
    isMobileOverlaySelect: isOverlaySelect && isNarrowViewport,
    isDashboard,
    dashboardViewType,
    isMobilePhoneDashboard,
    dashboardCardViewType: shouldUseDashboardTouchInteractions
      ? dashboardViewType
      : undefined,
    isPhoneDashboardPreview:
      props.isMobileDashboardPreview === true && isMobilePhoneDashboard,
    shouldPadMobileDashboardResultsForFooter:
      isDashboard && dashboardViewType !== "desktop",
  };
};

export const getResultsPaneLoadState = (
  state: Pick<SearchLogicState, "loadState" | "initLoadState" | "query">,
): SearchLogicState["loadState"] =>
  // `pristine` only lasts until `onInitialize` starts the first load, in
  // every display context, so the pane shows it as loading.
  state.loadState === "pristine" ||
  state.loadState === "running" ||
  (state.initLoadState === "running" &&
    !(state.loadState === "success" && !state.query.trim()))
    ? "running"
    : state.loadState;
