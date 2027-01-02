import { DeferredSearchResultsPane } from "./deferred-results-pane";
import type { SearchComponentInnerProps } from "./search-component-props";
import type { getResultsLayoutFlags } from "./search-results-layout-flags";
import { SearchResultsPane } from "./search-results-pane";
import type { SearchResultsPaneProps } from "./search-results-pane-props";
import type { getUnifiedSurfaceAndPromoFlags } from "./search-unified-surface-flags";
import type { SearchResultsCore } from "./search-results-core-types";
import type { useSearchResultsListModel } from "./use-search-results-list-model";

type SearchResultsPaneSlotProps = { props: SearchComponentInnerProps } & Pick<
  SearchResultsCore,
  | "logic"
  | "savingContentEntityIds"
  | "state"
  | "selectionController"
  | "resultsQuery"
  | "loadMoreSentinelRef"
  | "scrollContainerRef"
  | "innerViewLogic"
  | "navigationScrollRequest"
> &
  Pick<
    ReturnType<typeof getResultsLayoutFlags>,
    | "currentUserId"
    | "searchResultDateFormat"
    | "sharedAssetUserId"
    | "isOverlaySelect"
    | "isSharedSearchMode"
    | "dashboardCardViewType"
    | "isMobilePhoneDashboard"
    | "isPhoneDashboardPreview"
    | "isMobileOverlaySelect"
  > &
  Pick<
    ReturnType<typeof useSearchResultsListModel>,
    | "allResults"
    | "resultsViewMode"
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
  Pick<SearchResultsPaneProps, "resultCardActions" | "onSetUpAiSearch">;
const NOOP = () => {};
export const SearchResultsPaneSlot = ({
  props,
  logic,
  savingContentEntityIds,
  state,
  selectionController,
  onSetUpAiSearch,
  resultsQuery,
  loadMoreSentinelRef,
  scrollContainerRef,
  innerViewLogic,
  navigationScrollRequest,
  currentUserId,
  searchResultDateFormat,
  sharedAssetUserId,
  isOverlaySelect,
  isSharedSearchMode,
  dashboardCardViewType,
  isMobilePhoneDashboard,
  isPhoneDashboardPreview,
  isMobileOverlaySelect,
  allResults,
  resultsViewMode,
  gridLayout,
  actualNumColumns,
  currentContentEntityId,
  resultsListSelection,
  resultsPaneLoadState,
  twitterClaimDashboardNotice,
  previewTwitterProfile,
  shouldShowInitialEmptyState,
  resultCardActions,
}: SearchResultsPaneSlotProps) => {
  return (
    <DeferredSearchResultsPane
      Pane={SearchResultsPane}
      services={props.services}
      bgModules={props.bgModules}
      globalLogic={props.globalLogic}
      searchLogic={logic}
      events={props.events}
      savingContentEntityIds={savingContentEntityIds}
      searchResultReferencesByContentEntityId={
        state.searchResultReferencesByContentEntityId
      }
      currentUserId={currentUserId}
      deviceInfo={props.deviceInfo}
      searchResultDateFormat={searchResultDateFormat}
      hasShadowRoot={props.shadowRoot != null}
      shadowRoot={props.shadowRoot}
      selectionController={selectionController}
      allResults={allResults}
      resultsViewMode={resultsViewMode}
      gridLayout={gridLayout}
      actualNumColumns={actualNumColumns}
      selectedIndex={state.selectedIndex}
      hasFocusedResult={state.selectedIndex != null}
      snippets={state.snippets}
      sharedAssetUserId={sharedAssetUserId}
      isOverlaySelect={isOverlaySelect}
      isSharedSearchMode={isSharedSearchMode}
      resultPreviewMode={state.resultPreviewMode}
      selectedReferenceMode={state.selectedReferenceMode}
      isReferenceModeLoading={state.selectSummaryState === "running"}
      selectOnlyResultInteractions={props.selectOnlyResultInteractions}
      displayContext={props.displayContext}
      resultCardEditorContext={props.resultCardEditorContext}
      resultsListGapPx={props.resultsListGapPx}
      fullWidthSingleColumnCards={props.fullWidthSingleColumnCards}
      disableResultCardActions={props.disableResultCardActions}
      maxMountedVirtualResultItems={props.maxMountedVirtualResultItems}
      dashboardCardViewType={dashboardCardViewType}
      overrideChatThreadClick={props.overrideChatThreadClick}
      currentContentEntityId={currentContentEntityId}
      suppressedAnnotationReferenceEntityIds={
        props.suppressedAnnotationReferenceEntityIds
      }
      isMobilePhoneDashboard={isMobilePhoneDashboard}
      isPhoneDashboardPreview={isPhoneDashboardPreview}
      isMobileOverlaySelect={isMobileOverlaySelect}
      isUnifiedSurface={props.isUnifiedSurface}
      useExternalInnerColumn={props.useExternalInnerColumn}
      contentEntitySetUpdateMode={props.contentEntitySet?.updateMode}
      loadState={resultsPaneLoadState}
      loadMoreState={state.loadMoreState}
      errorMessage={state.errorMessage}
      searchQualityWarning={state.searchQualityWarning}
      searchPaginationWarning={state.searchPaginationWarning}
      onSetUpAiSearch={onSetUpAiSearch}
      query={resultsQuery}
      filteredResultsCount={state.filteredResults.length}
      canLoadMore={state.canLoadMore}
      isSelectionViewActive={resultsListSelection.isSelectionViewActive}
      hideEndOfResultsFooter={props.hideEndOfResultsFooter}
      twitterClaimDashboardNotice={twitterClaimDashboardNotice}
      previewTwitterProfile={previewTwitterProfile}
      isClaimingTwitterAccount={state.claimTwitterAccountState === "running"}
      loadMoreSentinelRef={loadMoreSentinelRef}
      resultCardActions={resultCardActions}
      addContentEntitiesToCache={logic.addContentEntitiesToCache}
      openVideoMiniPlayer={logic.openVideoMiniPlayer}
      emitEvent={logic.emitResultCardEvent}
      onRequestModeChange={props.onRequestModeChange}
      onClaimTwitterAccount={logic.claimTwitterAccount ?? NOOP}
      onDeleteEntity={props.onDeleteResultEntity ?? logic.deleteEntity}
      onSelectEntity={logic.selectResultEntity}
      getResultLinkUrl={
        props.onSelect == null && props.displayContext === "dashboard"
          ? logic.getResultLinkUrl
          : undefined
      }
      onFocusResultIndex={logic.focusResultIndex}
      onClearFocusedResultSelection={logic.clearFocusedResultSelection}
      onVisibleResultIdsChange={logic.setVisibleResultIds}
      onGridNavigationItemsChange={logic.setGridNavigationItems}
      onReferenceModeChange={logic.setSelectedReferenceMode}
      onDismissTwitterClaimDashboardNotice={
        logic.dismissTwitterClaimDashboardNotice ?? NOOP
      }
      onOpenPromoLearnMore={logic.openPromoLearnMore ?? NOOP}
      getResultCardOverrides={props.getResultCardOverrides}
      isResultEntityEditable={props.isResultEntityEditable}
      initialEditContentEntityId={props.initialEditContentEntityId}
      initialEditRequestKey={props.initialEditRequestKey}
      forceExpandedContentEntityIds={props.forceExpandedContentEntityIds}
      maxExpandedResultCardHeight={props.maxExpandedResultCardHeight}
      renderResultsHeader={props.renderResultsHeader}
      renderInitialEmptyState={
        shouldShowInitialEmptyState
          ? () =>
              props.renderInitialEmptyState?.(
                state.selectedContentScope,
                !shouldShowInitialEmptyState,
              )
          : undefined
      }
      renderLoadingState={props.renderLoadingState}
      scrollContainerRef={scrollContainerRef}
      scrollHost={innerViewLogic.scrollHost}
      navigationScrollRequest={navigationScrollRequest}
      onRegisterAnnotationEnterEdit={
        innerViewLogic.registerAnnotationEnterEditHandler
      }
      onRegisterAnnotationEditing={innerViewLogic.registerEditingAnnotation}
    />
  );
};
