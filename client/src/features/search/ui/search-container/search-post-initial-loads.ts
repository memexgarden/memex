import { runCacheRead } from "@/features/core/utils/cache-read";
import { TAG_PAGE_SIZE } from "@/features/tag-picker/types";
import type { SearchLogicCore } from "./search-logic-core";
import type { SearchLogicRuntime } from "./search-logic-runtime";
import type { SearchFilterOptions } from "./search-filter-options";
import type { SearchFailedUrlInbox } from "./search-failed-url-inbox";
import type { SearchFilterSearchMode } from "./search-logic-types";

/** What the post-search loads read and change in the SearchLogic. */
export interface SearchPostInitialLoadsContext extends Pick<
  SearchLogicCore,
  "deps" | "getInputs" | "getSignal"
> {
  readonly runtime: Pick<
    SearchLogicRuntime,
    | "hasLoadedNamedEntityFilterOptions"
    | "hasStartedDomainFilterLoad"
    | "initialSearchSettled"
    | "userRequestedFilterDataEarly"
  >;
  readonly filterOptions: () => Pick<
    SearchFilterOptions,
    | "loadNamedEntityFilterOptionsWhenVisible"
    | "loadWebDomainFilterOptions"
    | "requestNamedEntityFilterOptions"
  >;
  readonly inbox: () => Pick<
    SearchFailedUrlInbox,
    "loadFailedUrlInboxEntries" | "shouldLoadFailedUrlInboxEntries"
  >;
  readonly loadDashboardViews: (options?: {
    searchMode?: SearchFilterSearchMode;
  }) => Promise<void>;
}

/** Defers the filter sidebar data and the secondary loads until the first search has settled. */
export function createSearchPostInitialLoads(
  ctx: SearchPostInitialLoadsContext,
) {
  let pendingPostInitialSearchLoads: {
    includeDashboardViews: boolean;
  } | null = null;
  let isPreloadingTags = false;

  const schedulePostInitialSearchLoads = (options: {
    includeDashboardViews: boolean;
  }): void => {
    if (ctx.runtime.initialSearchSettled) {
      runPostSearchSecondaryLoads(options);
      return;
    }
    pendingPostInitialSearchLoads = {
      includeDashboardViews:
        (pendingPostInitialSearchLoads?.includeDashboardViews ?? false) ||
        options.includeDashboardViews,
    };
  };

  const runPostSearchSecondaryLoads = (options: {
    includeDashboardViews: boolean;
    forceDomainsReload?: boolean;
  }): void => {
    if (ctx.getSignal().aborted) {
      return;
    }
    ctx.filterOptions().requestNamedEntityFilterOptions();
    if (options.forceDomainsReload || !ctx.runtime.hasStartedDomainFilterLoad) {
      void ctx.filterOptions().loadWebDomainFilterOptions();
    }
    if (ctx.inbox().shouldLoadFailedUrlInboxEntries()) {
      void ctx.inbox().loadFailedUrlInboxEntries();
    }
    if (options.includeDashboardViews) {
      void ctx.loadDashboardViews({ searchMode: "none" });
    }
    if (ctx.getInputs().displayContext === "dashboard") {
      preloadFirstTagPage();
    }
  };

  /**
   * Releases secondary dashboard requests (boot bundle, views, domains,
   * named entities, failed-links inbox) once the initial search stream's
   * `complete` event or failure has settled. Safe to call multiple times.
   */
  const markInitialSearchSettled = (): void => {
    if (ctx.runtime.initialSearchSettled) {
      return;
    }
    ctx.runtime.initialSearchSettled = true;
    ctx.deps.globalLogic.releaseDeferredBootBundle?.();
    if (!pendingPostInitialSearchLoads || ctx.getSignal().aborted) {
      return;
    }
    const pending = pendingPostInitialSearchLoads;
    pendingPostInitialSearchLoads = null;
    runPostSearchSecondaryLoads(pending);
  };

  /**
   * Reads the first tags after the first search of the dashboard, so the
   * filters show them on a tap. An open reads them again after a tag change.
   */
  const preloadFirstTagPage = (): void => {
    const { tags } = ctx.deps;
    if (
      isPreloadingTags ||
      ctx.getInputs().sharedSearchScope != null ||
      tags.getCachedFirstTagPage() != null
    ) {
      return;
    }
    const signal = ctx.getSignal();
    isPreloadingTags = true;
    void runCacheRead(
      tags.searchUserTags({ query: "", limit: TAG_PAGE_SIZE, offset: 0 }),
      signal,
    )
      .catch((error: unknown) => {
        if (signal.aborted) return;
        // The section reads the tags again when it opens and shows its own error.
        ctx.deps.bgModules.errorHandling.events.emitDetached({
          type: "captureError",
          error,
          options: {
            context: "search-filters:preload-tags",
            errorClass: "yellow",
          },
        });
      })
      .finally(() => {
        isPreloadingTags = false;
      });
  };

  /**
   * Loads filter sidebar data immediately when the user opens filters or
   * interacts with a filter section before the initial search settles.
   */
  const releaseDeferredFilterSidebarData = (): void => {
    ctx.runtime.userRequestedFilterDataEarly = true;
    ctx.deps.globalLogic.releaseDeferredBootBundle?.();
    preloadFirstTagPage();
    if (
      !ctx.runtime.hasStartedDomainFilterLoad &&
      !ctx.getInputs().sharedSearchScope
    ) {
      void ctx.filterOptions().loadWebDomainFilterOptions();
    }
    if (!ctx.runtime.hasLoadedNamedEntityFilterOptions) {
      ctx.filterOptions().requestNamedEntityFilterOptions();
    } else {
      ctx.filterOptions().loadNamedEntityFilterOptionsWhenVisible();
    }
    if (ctx.getInputs().displayContext === "dashboard") {
      void ctx.loadDashboardViews({ searchMode: "none" });
    }
  };

  return {
    schedulePostInitialSearchLoads,
    runPostSearchSecondaryLoads,
    markInitialSearchSettled,
    releaseDeferredFilterSidebarData,
  };
}

export type SearchPostInitialLoads = ReturnType<
  typeof createSearchPostInitialLoads
>;
