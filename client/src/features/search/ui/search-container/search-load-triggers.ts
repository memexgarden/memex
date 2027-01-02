import { Effect } from "effect";
import { cacheRead } from "@/features/core/utils/cache-read";
import { runSearch } from "./run-search";
import type { SearchLogicCore } from "./search-logic-core";
import type { SearchLogicRuntime } from "./search-logic-runtime";
import type { SearchPerformanceTrigger } from "@app/common/features/search-performance/types";
import type { SearchPostInitialLoads } from "./search-post-initial-loads";
import { createSearchLoadGestures } from "./search-load-gestures";

/** What the load triggers read and change in the SearchLogic. */
export interface SearchLoadTriggersContext extends Pick<
  SearchLogicCore,
  "getSignal" | "getState" | "setState"
> {
  readonly runtime: Pick<
    SearchLogicRuntime,
    | "hasPendingLoadMoreRequest"
    | "initialSearchSettled"
    | "inputsReady"
    | "pendingScopeRefresh"
  >;
  readonly loadMore: () => Promise<void>;
  readonly loadContent: (options?: {
    reuseSearchSession?: boolean;
    performance?: SearchPerformanceTrigger;
  }) => Promise<void>;
  readonly syncStateToCurrentSharedScope: () => void;
  readonly getPendingDashboardViewDeepLinkId: () => string | undefined;
  readonly resolveInitialDashboardView: (viewId: string) => Promise<void>;
  readonly postInitial: () => Pick<
    SearchPostInitialLoads,
    "runPostSearchSecondaryLoads" | "schedulePostInitialSearchLoads"
  >;
}

/** Starts load more and refreshes from the scroll position, the pull gesture and a changed search scope. */
export function createSearchLoadTriggers(ctx: SearchLoadTriggersContext) {
  const refreshChangedSearchScope = (): void => {
    if (!ctx.runtime.inputsReady || !ctx.runtime.pendingScopeRefresh) {
      return;
    }
    ctx.runtime.pendingScopeRefresh = false;
    ctx.syncStateToCurrentSharedScope();
    const pendingDashboardViewId = ctx.getPendingDashboardViewDeepLinkId();
    if (pendingDashboardViewId != null) {
      ctx.setState({ loadState: "running" });
      void runSearch(
        cacheRead(() =>
          ctx.resolveInitialDashboardView(pendingDashboardViewId),
        ).pipe(
          Effect.andThen(
            cacheRead(() => ctx.loadContent({ performance: "page-load" })),
          ),
        ),
        ctx.getSignal(),
        undefined,
      );
    } else {
      void ctx.loadContent({ performance: "page-load" });
    }
    if (ctx.runtime.initialSearchSettled) {
      ctx.postInitial().runPostSearchSecondaryLoads({
        includeDashboardViews: pendingDashboardViewId == null,
        forceDomainsReload: true,
      });
    } else {
      ctx.postInitial().schedulePostInitialSearchLoads({
        includeDashboardViews: pendingDashboardViewId == null,
      });
    }
  };

  return { ...createSearchLoadGestures(ctx), refreshChangedSearchScope };
}

export type SearchLoadTriggers = ReturnType<typeof createSearchLoadTriggers>;
