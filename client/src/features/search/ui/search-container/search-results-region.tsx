import { MOBILE_BAR_HEIGHT } from "@/features/core/ui/mobile-glass";
import type { SearchComponentInnerProps } from "./search-component-props";
import type { getResultsLayoutFlags } from "./search-results-layout-flags";
import type { SearchResultsPaneProps } from "./search-results-pane-props";
import { SearchResultsPaneSlot } from "./search-results-pane-slot";
import type { getUnifiedSurfaceAndPromoFlags } from "./search-unified-surface-flags";
import { UrlImportLiveRegion } from "./url-import-live-region";
import type { SearchResultsCore } from "./search-results-core-types";
import type { useSearchDragSelection } from "./use-search-drag-selection";
import type { useSearchResultsListModel } from "./use-search-results-list-model";
import type { useSearchResultsScrollReset } from "./use-search-results-scroll-reset";
import { cn } from "@/features/core/ui/coss/lib/utils";
import { RotateCwIcon } from "@/features/icons/ui";
import { isNativeAppShell } from "@/features/core/utils/device-info";
import type { CSSProperties, ReactNode } from "react";

type SearchResultsRegionProps = { props: SearchComponentInnerProps } & Pick<
  SearchResultsCore,
  | "state"
  | "selectionController"
  | "logic"
  | "mobilePullRefreshIndicatorRef"
  | "savingContentEntityIds"
  | "resultsQuery"
  | "loadMoreSentinelRef"
  | "scrollContainerRef"
  | "innerViewLogic"
  | "navigationScrollRequest"
> &
  Pick<
    ReturnType<typeof getResultsLayoutFlags>,
    | "isSharedSearchMode"
    | "isMobilePhoneDashboard"
    | "shouldPadMobileDashboardResultsForFooter"
    | "currentUserId"
    | "searchResultDateFormat"
    | "sharedAssetUserId"
    | "isOverlaySelect"
    | "dashboardCardViewType"
    | "isPhoneDashboardPreview"
    | "isMobileOverlaySelect"
  > &
  Pick<
    ReturnType<typeof useSearchResultsScrollReset>,
    "handleSearchResultsScroll"
  > &
  Pick<
    ReturnType<typeof useSearchDragSelection>,
    "handleDragSelectionMouseDown"
  > &
  Pick<
    ReturnType<typeof useSearchResultsListModel>,
    | "mobilePullRefreshLogic"
    | "resultsViewMode"
    | "allResults"
    | "gridLayout"
    | "actualNumColumns"
    | "currentContentEntityId"
    | "resultsListSelection"
  > &
  Pick<
    ReturnType<typeof getUnifiedSurfaceAndPromoFlags>,
    | "resultsPaneLoadState"
    | "twitterClaimDashboardNotice"
    | "previewTwitterProfile"
    | "shouldShowInitialEmptyState"
  > &
  Pick<SearchResultsPaneProps, "resultCardActions" | "onSetUpAiSearch"> & {
    /** The menu and tag picker of the selected results, where the surface has controls that open them. */
    selectionOverlays: ReactNode;
    setSearchResultsScrollContainerElement: (
      element: HTMLDivElement | null,
    ) => void;
  };
export const SearchResultsRegion = ({
  props,
  state,
  selectionController,
  logic,
  mobilePullRefreshIndicatorRef,
  savingContentEntityIds,
  onSetUpAiSearch,
  selectionOverlays,
  resultsQuery,
  loadMoreSentinelRef,
  scrollContainerRef,
  innerViewLogic,
  navigationScrollRequest,
  isSharedSearchMode,
  isMobilePhoneDashboard,
  shouldPadMobileDashboardResultsForFooter,
  currentUserId,
  searchResultDateFormat,
  sharedAssetUserId,
  isOverlaySelect,
  dashboardCardViewType,
  isPhoneDashboardPreview,
  isMobileOverlaySelect,
  handleSearchResultsScroll,
  handleDragSelectionMouseDown,
  mobilePullRefreshLogic,
  resultsViewMode,
  allResults,
  gridLayout,
  actualNumColumns,
  currentContentEntityId,
  resultsListSelection,
  resultsPaneLoadState,
  twitterClaimDashboardNotice,
  previewTwitterProfile,
  shouldShowInitialEmptyState,
  resultCardActions,
  setSearchResultsScrollContainerElement,
}: SearchResultsRegionProps) => {
  return (
    <>
      {selectionOverlays}

      {isMobilePhoneDashboard && (
        <div
          ref={mobilePullRefreshIndicatorRef}
          aria-hidden={"true"}
          data-testid={"mobile-pull-refresh-indicator"}
          className={cn(
            "absolute",
            "inset-x-0",
            "top-(--memex-search-results-top-offset,10px)",
            "z-5",
            "flex",
            "justify-center",
            "pointer-events-none",
            "opacity-0",
            "invisible",
            undefined,
          )}
        >
          <div
            className={cn(
              "flex",
              "items-center",
              "gap-1.5",
              "h-10.5",
              undefined,
            )}
          >
            <RotateCwIcon size="20px" className="shrink-0" />
            <span className="text-xs text-muted-foreground">Refresh</span>
          </div>
        </div>
      )}

      <div
        role="presentation"
        ref={setSearchResultsScrollContainerElement}
        onScroll={handleSearchResultsScroll}
        onMouseDown={handleDragSelectionMouseDown}
        onTouchStartCapture={mobilePullRefreshLogic.handleTouchStart}
        onTouchMoveCapture={mobilePullRefreshLogic.handleTouchMove}
        onTouchEndCapture={mobilePullRefreshLogic.finish}
        onTouchCancelCapture={mobilePullRefreshLogic.cancel}
        data-testid={"search-results-scroll-container"}
        data-pad-for-mobile-dashboard-footer={
          shouldPadMobileDashboardResultsForFooter ? "true" : undefined
        }
        className={cn(
          "flex",
          "flex-col",
          "min-h-0 min-w-0",
          props.disableResultsScroll
            ? "flex-none h-auto overflow-visible"
            : "flex-1 h-0 overflow-y-auto overflow-x-hidden",
          "overscroll-y-contain",
          "gap-3.5",
          "w-full",
          "box-border",
          undefined,
        )}
        style={
          {
            "--scroll-container-pb":
              "" +
              (props.isDashboardToolbarAtBottom
                ? `var(--memex-search-results-bottom-offset, ${MOBILE_BAR_HEIGHT}px)`
                : shouldPadMobileDashboardResultsForFooter
                  ? isNativeAppShell()
                    ? "calc(72px + var(--memex-native-safe-area-inset-bottom, 0px))"
                    : "calc(72px + env(safe-area-inset-bottom, 0px))"
                  : "0px") +
              "",
          } as CSSProperties
        }
      >
        {/* TopBarContainer intentionally disabled for manual removal check. */}

        <div
          data-testid={"search-results-inner-container"}
          className={cn(
            "w-full",
            "box-border",
            "mt-(--memex-search-results-top-offset,2px)",
            "mb-(--scroll-container-pb)",
            // The last results scroll above UsageDataPrompt.
            "not-has-data-hold-usage-question:in-has-data-usage-question:mb-96",
            resultsViewMode === "list" &&
              !(props.displayContext === "dashboard") &&
              cn("self-center", "max-w-xl"),
            undefined,
          )}
        >
          <UrlImportLiveRegion announcement={state.urlImportAnnouncement} />
          <SearchResultsPaneSlot
            props={props}
            logic={logic}
            savingContentEntityIds={savingContentEntityIds}
            state={state}
            currentUserId={currentUserId}
            searchResultDateFormat={searchResultDateFormat}
            selectionController={selectionController}
            allResults={allResults}
            resultsViewMode={resultsViewMode}
            gridLayout={gridLayout}
            actualNumColumns={actualNumColumns}
            sharedAssetUserId={sharedAssetUserId}
            isOverlaySelect={isOverlaySelect}
            isSharedSearchMode={isSharedSearchMode}
            dashboardCardViewType={dashboardCardViewType}
            currentContentEntityId={currentContentEntityId}
            isMobilePhoneDashboard={isMobilePhoneDashboard}
            isPhoneDashboardPreview={isPhoneDashboardPreview}
            isMobileOverlaySelect={isMobileOverlaySelect}
            resultsPaneLoadState={resultsPaneLoadState}
            onSetUpAiSearch={onSetUpAiSearch}
            resultsQuery={resultsQuery}
            resultsListSelection={resultsListSelection}
            twitterClaimDashboardNotice={twitterClaimDashboardNotice}
            previewTwitterProfile={previewTwitterProfile}
            loadMoreSentinelRef={loadMoreSentinelRef}
            resultCardActions={resultCardActions}
            shouldShowInitialEmptyState={shouldShowInitialEmptyState}
            scrollContainerRef={scrollContainerRef}
            innerViewLogic={innerViewLogic}
            navigationScrollRequest={navigationScrollRequest}
          />
        </div>
      </div>
    </>
  );
};
