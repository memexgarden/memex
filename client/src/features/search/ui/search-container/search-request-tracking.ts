import { LatestRequest } from "@app/common/features/cancellation/utils/latest-request";
import type { SearchLogicCore } from "./search-logic-core";
import type { SearchLogicRuntime } from "./search-logic-runtime";

/** What the request tracking reads and changes in its Logic. */
export interface SearchRequestTrackingContext extends Pick<
  SearchLogicCore,
  "getSignal" | "getState" | "setState"
> {
  readonly runtime: Pick<
    SearchLogicRuntime,
    | "hasAnnotationHydrationError"
    | "latestSearchId"
    | "pendingAnnotationHydrationCount"
  >;
}

/** Gives each search its id and signal, and tracks the annotation hydration of the current search. */
export function createSearchRequestTracking(ctx: SearchRequestTrackingContext) {
  const request = new LatestRequest(ctx.getSignal);
  let searchSignal: AbortSignal | undefined;

  const getSearchSignal = () => searchSignal ?? ctx.getSignal();

  const startSearch = () => {
    const searchId = ++ctx.runtime.latestSearchId;
    searchSignal = request.start();
    // Superseded reads never settle, so their count must not hold this search.
    ctx.runtime.pendingAnnotationHydrationCount = 0;
    ctx.runtime.hasAnnotationHydrationError = false;
    return searchId;
  };

  const cancelSearch = () => request.cancel();

  const resetAnnotationHydrationTracking = () => {
    ctx.runtime.pendingAnnotationHydrationCount = 0;
    ctx.runtime.hasAnnotationHydrationError = false;
    ctx.setState({
      annotationHydrationState: "idle",
      searchResultNotePresenceByContentEntityId: {},
      browsePendingTagNamesByContentEntityId: {},
      browseReferenceStateByContentEntityId: {},
      searchResultReferencesByContentEntityId: {},
    });
  };

  const beginAnnotationHydration = () => {
    ctx.runtime.pendingAnnotationHydrationCount += 1;
    if (ctx.getState().annotationHydrationState !== "running") {
      ctx.setState({
        annotationHydrationState: "running",
      });
    }
  };

  const settleAnnotationHydration = (
    result: "success" | "partial-error",
    searchId: number,
  ) => {
    if (searchId !== ctx.runtime.latestSearchId) {
      return;
    }

    if (ctx.runtime.pendingAnnotationHydrationCount > 0) {
      ctx.runtime.pendingAnnotationHydrationCount -= 1;
    }
    if (result === "partial-error") {
      ctx.runtime.hasAnnotationHydrationError = true;
    }
    if (ctx.runtime.pendingAnnotationHydrationCount > 0) {
      ctx.setState({
        annotationHydrationState: "running",
      });
      return;
    }

    ctx.setState({
      annotationHydrationState: ctx.runtime.hasAnnotationHydrationError
        ? "partial-error"
        : "success",
    });
  };

  return {
    startSearch,
    getSearchSignal,
    cancelSearch,
    resetAnnotationHydrationTracking,
    beginAnnotationHydration,
    settleAnnotationHydration,
  };
}

export type SearchRequestTracking = ReturnType<
  typeof createSearchRequestTracking
>;
