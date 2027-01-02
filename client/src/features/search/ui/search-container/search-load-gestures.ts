import type { SearchPerformanceTrigger } from "@app/common/features/search-performance/types";
import type { SearchLogicCore } from "./search-logic-core";
import type { SearchLogicRuntime } from "./search-logic-runtime";

/** What the load gestures read and change in their Logic. */
export interface SearchLoadGesturesContext extends Pick<
  SearchLogicCore,
  "getState"
> {
  readonly runtime: Pick<SearchLogicRuntime, "hasPendingLoadMoreRequest">;
  readonly loadMore: () => Promise<void>;
  readonly loadContent: (options?: {
    reuseSearchSession?: boolean;
    performance?: SearchPerformanceTrigger;
  }) => Promise<void>;
}

/** Starts load more from the scroll position and a reload from the pull gesture. */
export function createSearchLoadGestures(ctx: SearchLoadGesturesContext) {
  /** A pull-to-refresh reload is running. */
  let isPullRefreshLoadPending = false;

  /**
   * Loads the next page when the load-more sentinel is near the visible area
   * and no load is running. The results view measures the sentinel.
   */
  const tryTriggerLoadMore = (isNearLoadMoreThreshold: boolean): void => {
    if (!isNearLoadMoreThreshold) {
      ctx.runtime.hasPendingLoadMoreRequest = false;
      return;
    }
    if (
      ctx.runtime.hasPendingLoadMoreRequest ||
      ctx.getState().loadState === "running" ||
      ctx.getState().loadMoreState === "running" ||
      !ctx.getState().canLoadMore
    ) {
      return;
    }
    ctx.runtime.hasPendingLoadMoreRequest = true;
    void ctx.loadMore();
  };

  const clearPendingLoadMoreRequest = (): void => {
    ctx.runtime.hasPendingLoadMoreRequest = false;
  };

  /** Reloads the results after the mobile pull-to-refresh gesture. */
  const refreshContentFromPullGesture = (): void => {
    if (ctx.getState().loadState === "running" || isPullRefreshLoadPending) {
      return;
    }
    isPullRefreshLoadPending = true;
    void ctx
      .loadContent({
        reuseSearchSession: false,
        performance: "refresh",
      })
      .catch(() => undefined)
      .finally(() => {
        isPullRefreshLoadPending = false;
      });
  };

  return {
    tryTriggerLoadMore,
    clearPendingLoadMoreRequest,
    refreshContentFromPullGesture,
  };
}
