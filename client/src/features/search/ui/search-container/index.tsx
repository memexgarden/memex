import { getDashboardSearchBarLayout } from "./dashboard-search-bar-layout";
import { getDashboardSearchBarState } from "./dashboard-search-bar-state";
import { DashboardSearchToolbar } from "./dashboard-search-toolbar";
import { DashboardTopBarSearchControl } from "./dashboard-top-bar-search-control";
import { SearchExternalAgentGate } from "./external-agent-connection-gate";
import { FilterSidebarSlot } from "./filter-sidebar-slot";
import { SearchComponentContent } from "./search-component-content";
import { SearchComponentExternalSurfaces } from "./search-component-external-surfaces";
import type {
  SearchComponentInnerProps,
  SearchComponentProps,
} from "./search-component-props";
import { SearchComposerBody } from "./search-composer-body";
import { getDashboardLayoutFlags } from "./search-dashboard-layout-flags";
import { getSearchFilterAndShareFlags } from "./search-filter-and-share-flags";
import { getSearchFilterSidebarModel } from "./search-filter-sidebar-props";
import {
  FailedSavesControl,
  SelectionCountControl,
  SortControl,
} from "./search-toolbar-controls";
import { SearchInlineNotesView } from "./search-inline-notes-view";
import { SearchSelectionOverlaysSlot } from "./search-selection-overlays-slot";
import { getSearchToolbarDropdownOptions } from "./search-toolbar-dropdown-options";
import { getUnifiedSurfaceAndPromoFlags } from "./search-unified-surface-flags";
import { normalizeArray } from "./shared-search-refinements";
import { UnifiedSearchComposer } from "./unified-search-composer";
import { useDashboardComposerOverlayHeight } from "./use-dashboard-composer-overlay-height";
import { useFilterSidebarWarmMount } from "./use-filter-sidebar-warm-mount";
import { useGridColumnDropdown } from "./use-grid-column-dropdown";
import { useLoadMoreSentinelChecks } from "./use-load-more-sentinel-checks";
import { useSearchComponentInnerCore } from "./use-search-component-inner-core";
import { useSearchComponentRuntimeProps } from "./use-search-component-runtime-props";
import { useSearchDragSelection } from "./use-search-drag-selection";
import { useSearchInputFocusEffects } from "./use-search-input-focus-effects";
import { useSearchResultsKeyboardNavigation } from "./use-search-results-keyboard-navigation";
import { useSearchResultsListModel } from "./use-search-results-list-model";
import { useSearchResultsScrollReset } from "./use-search-results-scroll-reset";
import { useSearchToolbarPopovers } from "./use-search-toolbar-popovers";
import { CONTEXT_SIDEBAR_WIDTH as SEARCH_FILTER_SIDEBAR_WIDTH } from "@/features/core/ui/components/context-sidebar/types";
import { ConfirmationDialog } from "@/features/core/ui/components/confirmation-dialog";
import { useOverlay } from "@/features/core/ui/components/overlay";
import { Dialog, DialogPopup } from "@/features/core/ui/coss/dialog";
import { cn } from "@/features/core/ui/coss/lib/utils";
import type { SharedSearchScopeDefinition } from "@app/common/features/sharing/types";
import { useEffect } from "react";

export { buildSharedSearchDefinitionFromState } from "../../utils/search-shared-definition";
export { type SearchNotesViewState } from "./search-logic-types";
export { SEARCH_CENTER_COLUMN_MAX_WIDTH } from "./constants";
export const FILTER_WIDTH = SEARCH_FILTER_SIDEBAR_WIDTH;
export {
  getMobileSharedItemsFromPayload,
  type MobileSharedPayloadItem,
} from "./mobile-share";
export type { DragSelectionRect } from "./search-drag-selection-logic";
export const hasSharedSearchRefinements = (params: {
  current: SharedSearchScopeDefinition;
  sharedBase: SharedSearchScopeDefinition;
}): boolean => {
  const currentTimeRange = params.current.timeRange ?? {};
  const sharedTimeRange = params.sharedBase.timeRange ?? {};
  return (
    params.current.query !== params.sharedBase.query ||
    params.current.sortBy !== params.sharedBase.sortBy ||
    currentTimeRange.start !== sharedTimeRange.start ||
    currentTimeRange.end !== sharedTimeRange.end ||
    JSON.stringify(normalizeArray(params.current.contentTypes)) !==
      JSON.stringify(normalizeArray(params.sharedBase.contentTypes)) ||
    JSON.stringify(normalizeArray(params.current.tag_ids)) !==
      JSON.stringify(normalizeArray(params.sharedBase.tag_ids))
  );
};
export const SearchComponent = (props: SearchComponentProps) => (
  <SearchComponentInner {...useSearchComponentRuntimeProps(props)} />
);

const SearchComponentInner = (props: SearchComponentInnerProps) => {
  const core = useSearchComponentInnerCore({ props });
  const { logic, containerRef, innerViewLogic, scrollContainerRef } = core;
  const setContainerElement = logic.getContainerElementRef(
    containerRef,
    props.isSurfaceActive,
  );
  const setSearchResultsScrollContainerElement =
    innerViewLogic.getScrollContainerRef(scrollContainerRef);
  const scroll = useSearchResultsScrollReset({ props, ...core });
  const layout = getDashboardLayoutFlags({ props, ...core });
  const filterFlags = getSearchFilterAndShareFlags({
    props,
    ...layout,
    ...core,
  });
  const surfaceFlags = getUnifiedSurfaceAndPromoFlags({
    props,
    ...layout,
    ...core,
    ...filterFlags,
  });
  useDashboardComposerOverlayHeight({ props, ...surfaceFlags, ...core });
  const { benchmark } = core;
  // Effect: performance marks and an animation frame that time the first frame of the mounted search view.
  useEffect(() => {
    benchmark?.mark("search-component:mounted");
    const frameId = window.requestAnimationFrame(() => {
      benchmark?.mark("search-component:first-frame");
    });
    return () => {
      window.cancelAnimationFrame(frameId);
    };
  }, [benchmark]);
  const usesFilterSheet =
    layout.isMobilePhoneDashboard || props.isDashboardToolbarAtBottom === true;
  const { shouldWarmMountFilterSidebar } = useFilterSidebarWarmMount({
    ...core,
    ...surfaceFlags,
    ...layout,
    usesFilterSheet,
  });
  useSearchInputFocusEffects({ props, ...surfaceFlags, ...layout, ...core });
  const drag = useSearchDragSelection({ ...core, ...surfaceFlags });
  useSearchResultsKeyboardNavigation({ ...surfaceFlags, ...core });
  useLoadMoreSentinelChecks({ ...surfaceFlags, ...core });
  const listModel = useSearchResultsListModel({
    props,
    ...core,
    ...layout,
    ...surfaceFlags,
  });
  const searchComposerBody = (
    <SearchComposerBody props={props} {...layout} {...core} {...surfaceFlags} />
  );
  const sidebarModel = getSearchFilterSidebarModel({
    props,
    usesFilterSheet,
    shouldWarmMountFilterSidebar,
    ...layout,
    ...core,
    ...listModel,
    ...filterFlags,
  });
  const { shouldHideSearchChrome } = core;
  const {
    shouldRenderFilterSidebarAsMobileBottomSheet,
    searchFilterSidebarProps,
    usesControlledFilterSidebar,
  } = sidebarModel;
  const shouldRenderSearchFilterbar =
    !shouldHideSearchChrome && !shouldRenderFilterSidebarAsMobileBottomSheet;
  const searchFilterbar = shouldRenderSearchFilterbar ? (
    <FilterSidebarSlot
      sidebar={searchFilterSidebarProps}
      layout={usesControlledFilterSidebar ? "controlled" : "standalone"}
      shouldMountClosed={shouldWarmMountFilterSidebar}
    />
  ) : null;
  const barLayout = getDashboardSearchBarLayout({
    props,
    ...core,
    ...listModel,
    ...layout,
    searchComposerBody,
  });
  const dropdownOptions = getSearchToolbarDropdownOptions({
    ...barLayout,
    ...core,
    ...listModel,
    ...surfaceFlags,
  });
  const gridDropdown = useGridColumnDropdown({
    ...core,
    ...barLayout,
    ...surfaceFlags,
  });
  const barState = getDashboardSearchBarState({
    props,
    ...core,
    ...barLayout,
    ...layout,
  });
  const dashboardTopBarSearchControl = (
    <DashboardTopBarSearchControl
      keepsSearchModeSheetMounted={shouldWarmMountFilterSidebar}
      props={props}
      {...barState}
      {...layout}
      {...barLayout}
      {...core}
      {...filterFlags}
    />
  );
  const popovers = useSearchToolbarPopovers({
    props,
    ...core,
    ...barState,
    ...layout,
    ...surfaceFlags,
    ...gridDropdown,
  });
  const selectionCountControl = (
    <SelectionCountControl {...core} {...layout} {...popovers} />
  );
  const failedSavesControl = <FailedSavesControl {...core} {...popovers} />;
  const sortControl = (
    <SortControl {...core} {...dropdownOptions} {...popovers} {...barState} />
  );
  const { isDashboard } = layout;
  const { showUnifiedFooter } = surfaceFlags;
  const dashboardSearchToolbar =
    (isDashboard || props.displayContext === "sidebar") && showUnifiedFooter ? (
      <DashboardSearchToolbar
        props={props}
        {...layout}
        {...barState}
        {...gridDropdown}
        {...core}
        {...popovers}
        {...filterFlags}
        {...barLayout}
        {...dropdownOptions}
        dashboardTopBarSearchControl={dashboardTopBarSearchControl}
        failedSavesControl={failedSavesControl}
        selectionCountControl={selectionCountControl}
        sortControl={sortControl}
      />
    ) : null;
  const {
    usesParentOwnedUnifiedSearchSurface,
    shouldRenderUnifiedComposerExternally,
  } = surfaceFlags;
  const unifiedSearchComposer =
    showUnifiedFooter &&
    (!usesParentOwnedUnifiedSearchSurface ||
      shouldRenderUnifiedComposerExternally) ? (
      <UnifiedSearchComposer
        props={props}
        {...layout}
        {...core}
        {...surfaceFlags}
        {...barLayout}
      />
    ) : null;
  const { inlineNotesContentViewId } = listModel;
  const inlineNotesView =
    inlineNotesContentViewId != null && props.renderNotesInline !== false ? (
      <SearchInlineNotesView
        props={props}
        {...core}
        {...layout}
        {...listModel}
        inlineNotesContentViewId={inlineNotesContentViewId}
      />
    ) : null;
  const content = (
    <SearchComponentContent
      props={props}
      {...surfaceFlags}
      {...core}
      {...layout}
      {...drag}
      {...listModel}
      {...scroll}
      {...barLayout}
      searchFilterbar={usesControlledFilterSidebar ? null : searchFilterbar}
      inlineNotesView={inlineNotesView}
      selectionOverlays={
        <SearchSelectionOverlaysSlot props={props} {...core} {...layout} />
      }
      onSetUpAiSearch={
        props.hasAuthSession === true ? core.aiSearchSetup.open : undefined
      }
      setContainerElement={setContainerElement}
      setSearchResultsScrollContainerElement={
        setSearchResultsScrollContainerElement
      }
    />
  );
  const { isOverlaySelect } = layout;
  const { isUnifiedComposerActive } = surfaceFlags;
  const { state, aiSearchSetupState, aiSearchSetupWarning } = core;
  const { selfHosting, sharing } = props.uiCapabilities;
  const {
    currentSharedDefinition,
    canShareCurrentSearch,
    hasEquivalentPublicSharedLink,
  } = filterFlags;
  const searchOverlay25 = useOverlay({
    kind: "dialog",
    deferClose: true,
    isOpen: !!isOverlaySelect,
    onClose: props.onEscape,
    portalContainer: props.shadowRoot ?? undefined,
    documentSurface: props.shadowRoot ? "injected" : "owned",
  });
  if (isOverlaySelect) {
    return (
      <>
        <Dialog {...searchOverlay25.rootProps} {...searchOverlay25.modalProps}>
          <DialogPopup
            {...searchOverlay25.popupProps}
            {...searchOverlay25.focusProps}
            portalProps={searchOverlay25.portalProps}
            aria-label={"Select content"}
            showCloseButton={false}
          >
            <div
              role="presentation"
              onClick={(e) => e.stopPropagation()}
              className={cn(
                "max-w-full",
                "w-full",
                "h-160",
                "max-h-full",
                "flex",
                "md:min-w-lg",
                "flex-col",
                "overflow-hidden",
                "fade-in-0 slide-in-from-bottom-5 zoom-in-98",
                "max-md:w-screen",
                "max-md:max-w-screen",
                "max-md:h-dvh",
                undefined,
              )}
            >
              {content}
            </div>
          </DialogPopup>
        </Dialog>
        <ConfirmationDialog logic={logic.plugins.confirmation} />
      </>
    );
  }
  return (
    <>
      <SearchComponentExternalSurfaces
        props={props}
        {...surfaceFlags}
        {...core}
        {...popovers}
        {...sidebarModel}
        {...layout}
        unifiedSearchComposer={unifiedSearchComposer}
        failedSavesControl={failedSavesControl}
        sortControl={sortControl}
        selectionCountControl={selectionCountControl}
        searchFilterbar={searchFilterbar}
      />
      {props.renderUnifiedSurface
        ? props.renderUnifiedSurface({
            topBar:
              isUnifiedComposerActive && state.notesContentViewId == null
                ? dashboardSearchToolbar
                : null,
            content,
          })
        : content}
      <SearchExternalAgentGate
        {...core}
        isMobilePhone={usesFilterSheet}
        shadowRoot={props.shadowRoot}
      />
      {state.isShareModalOpen && (
        <sharing.SearchShareModal
          isOpen={state.isShareModalOpen}
          onClose={logic.closeShareModal}
          onCreateLink={logic.createSharedSearchLink}
          onCopyLink={logic.copySharedSearchLink}
          existingLinks={state.sharedLinks}
          existingLinksLoadState={
            state.sharedLinksLoadState === "pristine"
              ? "success"
              : state.sharedLinksLoadState
          }
          existingLinksError={state.sharedLinksLoadError}
          deletingSharedResourceId={state.deletingSharedResourceId}
          buildExistingLinkUrl={logic.buildPublicSharedSearchUrlForLink}
          onCopyExistingLink={logic.copyExistingSharedSearchLink}
          onDeleteExistingLink={logic.deleteExistingSharedSearchLink}
          onUpdateExistingLink={logic.updateExistingSharedSearchLink}
          title={state.shareTitle}
          description={state.shareDescription}
          onTitleChange={logic.setShareTitle}
          onDescriptionChange={logic.setShareDescription}
          definition={currentSharedDefinition}
          canCreateLink={canShareCurrentSearch}
          hasEquivalentPublicLink={hasEquivalentPublicSharedLink}
          shareUrl={state.shareUrl}
          creationState={
            state.shareCreationState === "pristine"
              ? "idle"
              : state.shareCreationState
          }
          errorMessage={state.shareCreationError}
        />
      )}
      {aiSearchSetupState.isNeeded && (
        <selfHosting.AiSearchSetup
          services={props.services}
          bgModules={props.bgModules}
          warning={aiSearchSetupWarning}
          openRequest={aiSearchSetupState.openRequest}
          onReady={logic.refreshContentFromPullGesture}
        />
      )}
      <ConfirmationDialog logic={logic.plugins.confirmation} />
    </>
  );
};
