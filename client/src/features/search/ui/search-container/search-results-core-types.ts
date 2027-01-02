import type { SearchLogic } from "./logic";
import type { useSearchComponentInnerCore } from "./use-search-component-inner-core";

/** What the results list uses of its Logic. The search and the list of known entities both provide it. */
export type SearchResultsLogic = Pick<
  SearchLogic,
  | "addContentEntitiesToCache"
  | "cancelDragSelection"
  | "claimSummaryScroll"
  | "clearFocusedResultSelection"
  | "clearPendingLoadMoreRequest"
  | "closeExternalAgentConnectionGate"
  | "continueRequestWithOpenRouter"
  | "deleteEntity"
  | "emitResultCardEvent"
  | "finishDragSelection"
  | "focusResultIndex"
  | "getAllResults"
  | "getContainerElementRef"
  | "getResultLinkUrl"
  | "getSelectedNavigableResultId"
  | "handleKeyboardEvent"
  | "openVideoMiniPlayer"
  | "refreshContentFromPullGesture"
  | "reportCommittedSearchResults"
  | "resultCardActions"
  | "resultCardActionsWithOpenNotes"
  | "resumeExternalAgentRequest"
  | "selectResultEntity"
  | "selectSummaryErrorForEntity"
  | "setDragSelection"
  | "setGridNavigationItems"
  | "setSelectedReferenceMode"
  | "setVisibleResultIds"
  | "state"
  | "subscribe"
  | "tryTriggerLoadMore"
  | "updateDragSelection"
> &
  /** Only the search shows the X account cards. */
  Partial<
    Pick<
      SearchLogic,
      | "claimTwitterAccount"
      | "dismissTwitterClaimDashboardNotice"
      | "openPromoLearnMore"
    >
  >;

/** The core of the search with the part of its Logic that the results list uses. */
export type SearchResultsCore = Omit<
  ReturnType<typeof useSearchComponentInnerCore>,
  "logic"
> & { logic: SearchResultsLogic };
