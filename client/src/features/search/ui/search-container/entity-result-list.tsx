import { useRef } from "react";
import { ConfirmationDialog } from "@/features/core/ui/components/confirmation-dialog";
import { useLogic } from "@/features/core/logic/use-logic";
import { useLogicState } from "@app/common/features/core/logic/use-logic-state";
import { EntityResultListLogic } from "./entity-result-list-logic";
import { SearchExternalAgentGate } from "./external-agent-connection-gate";
import { SearchComponentContent } from "./search-component-content";
import type {
  SearchComponentInnerProps,
  SearchComponentProps,
} from "./search-component-props";
import { SearchComponentInnerViewLogic } from "./search-component-inner-view-logic";
import { SearchContentEntitiesLogic } from "./search-content-entities-logic";
import { getContentEntitySetEntityReadinessKey } from "./search-content-entity-set";
import type { SearchLogicProps } from "./search-logic-types";
import {
  getResultsLayoutFlags,
  getResultsPaneLoadState,
} from "./search-results-layout-flags";
import { SearchResultsPaneInputsLogic } from "./search-results-pane-inputs-logic";
import { useLoadMoreSentinelChecks } from "./use-load-more-sentinel-checks";
import { useSearchComponentRuntimeProps } from "./use-search-component-runtime-props";
import { useSearchDragSelection } from "./use-search-drag-selection";
import { useSearchResultsKeyboardNavigation } from "./use-search-results-keyboard-navigation";
import { useSearchResultsListModel } from "./use-search-results-list-model";
import { useSearchResultsScrollReset } from "./use-search-results-scroll-reset";

export type EntityResultListProps = Pick<
  SearchComponentProps,
  | "contentEntitySetLoadState"
  | "currentContentEntityId"
  | "dashboardViewType"
  | "disableResultCardActions"
  | "disableResultsScroll"
  | "displayContext"
  | "forceExpandedContentEntityIds"
  | "forceSingleColumnCards"
  | "fullWidthSingleColumnCards"
  | "getResultCardOverrides"
  | "hideEndOfResultsFooter"
  | "initialEditContentEntityId"
  | "initialEditRequestKey"
  | "isResultEntityEditable"
  | "maxMountedVirtualResultItems"
  | "onDeleteResultEntity"
  | "overrideChatThreadClick"
  | "relatedContentTypes"
  | "renderLoadingState"
  | "resultCardEditorContext"
  | "resultsListGapPx"
  | "suppressedAnnotationReferenceEntityIds"
> &
  Required<Pick<SearchComponentProps, "contentEntitySet" | "onOpenNotes">>;

/** Only the search shows its promotions and its X account cards. */
const NO_PROMOS = {
  shouldShowInstallCapturePromo: false,
  shouldShowClaimTwitterAccountCard: false,
  twitterClaimDashboardNotice: null,
  previewTwitterProfile: null,
};

/**
 * Lists entities whose ids are known with the result cards of the search. It
 * shares the results surface with the search, without the search controls.
 */
export const EntityResultList = (props: EntityResultListProps) => (
  <EntityResultListInner {...useSearchComponentRuntimeProps(props)} />
);

const useEntityResultListCore = (props: SearchComponentInnerProps) => {
  const { services, bgModules, globalLogic, ...listInputs } = props;
  const globalState = useLogicState(globalLogic);
  const { logic: innerViewLogic, state: innerViewState } = useLogic({
    LogicClass: SearchComponentInnerViewLogic,
    deps: {},
    initialInputs: {
      persistence: bgModules.searchPersistence,
      initialDashboardSearchComposerOverlayHeight: 0,
    },
  });
  const selectionController = innerViewState.ownedSelectionController;
  const searchLogicProps: SearchLogicProps = {
    ...listInputs,
    contentEntitySetEntityReadinessKey: getContentEntitySetEntityReadinessKey(
      props.contentEntitySet?.ids,
      globalState.contentEntities,
    ),
    globalState: { hasAuthSession: props.hasAuthSession },
    selectionController,
    availableViews: props.globalViews,
  };
  const { logic, state } = useLogic({
    LogicClass: EntityResultListLogic,
    deps: {
      services,
      bgModules,
      globalLogic,
      tags: globalLogic.plugins.tags.reader,
    },
    inputs: searchLogicProps,
  });
  const {
    logic: resultsPaneInputsLogic,
    state: { resultsQuery },
  } = useLogic({
    LogicClass: SearchResultsPaneInputsLogic,
    deps: { searchLogic: logic },
  });
  const {
    state: { contentEntitiesById: contentEntities },
  } = useLogic({
    LogicClass: SearchContentEntitiesLogic,
    deps: { globalLogic, selectionController, searchLogic: logic },
  });
  return {
    logic,
    state,
    innerViewLogic,
    selectionController,
    contentEntities,
    searchLogicProps,
    resultsPaneInputsLogic,
    resultsQuery,
    // The cache entries the results list reads outside the result cards.
    resultsGlobalState: {
      pendingSearchEntries: globalState.pendingSearchEntries,
      currentContentEntity: globalState.currentContentEntity,
      contentEntities,
    },
    savingContentEntityIds: globalState.savingContentEntityIds,
    isDragSelectionActive: state.dragSelection != null,
    navigationScrollRequest: innerViewState.navigationScrollRequest,
    setNavigationScrollRequest: innerViewLogic.setNavigationScrollRequest,
    dashboardSearchComposerOverlayHeight: 0,
    containerRef: useRef<HTMLDivElement>(null),
    scrollContainerRef: useRef<HTMLDivElement>(null),
    loadMoreSentinelRef: useRef<HTMLDivElement | null>(null),
    mobilePullRefreshIndicatorRef: useRef<HTMLDivElement>(null),
  };
};

const EntityResultListInner = (props: SearchComponentInnerProps) => {
  const core = useEntityResultListCore(props);
  const { logic, state, innerViewLogic } = core;
  const layout = getResultsLayoutFlags(props);
  const scroll = useSearchResultsScrollReset({ props, ...core });
  const drag = useSearchDragSelection({ ...core, isSurfaceActive: true });
  useSearchResultsKeyboardNavigation({ ...core, isSurfaceActive: true });
  useLoadMoreSentinelChecks({ ...core, isSurfaceActive: true });
  const listModel = useSearchResultsListModel({
    props,
    ...core,
    ...layout,
    ...NO_PROMOS,
  });
  return (
    <>
      <SearchComponentContent
        props={props}
        {...core}
        {...layout}
        {...drag}
        {...listModel}
        {...scroll}
        {...NO_PROMOS}
        shouldUseDashboardSearchComposerOverlay={false}
        shouldShowInitialEmptyState={false}
        shouldDockFiltersInline={false}
        resultsPaneLoadState={getResultsPaneLoadState(state)}
        resultCardActions={logic.resultCardActionsWithOpenNotes}
        onSetUpAiSearch={undefined}
        searchFilterbar={null}
        inlineNotesView={null}
        selectionOverlays={null}
        setContainerElement={logic.getContainerElementRef(
          core.containerRef,
          true,
        )}
        setSearchResultsScrollContainerElement={innerViewLogic.getScrollContainerRef(
          core.scrollContainerRef,
        )}
      />
      <SearchExternalAgentGate
        {...core}
        isMobilePhone={layout.isMobilePhoneDashboard}
        shadowRoot={props.shadowRoot}
      />
      <ConfirmationDialog logic={logic.plugins.confirmation} />
    </>
  );
};
