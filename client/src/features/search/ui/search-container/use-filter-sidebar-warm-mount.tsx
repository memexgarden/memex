import {
  preloadFilterSheet,
  preloadFilterSidebarModule,
  scheduleAfterIdle,
} from "./filter-sidebar-slot";
import { FilterSidebarWarmMountLogic } from "./filter-sidebar-warm-mount-logic";
import {
  lazyUniversalResultCard,
  preloadLazyUIModule,
} from "@/features/core/live/ui/lazy-ui-modules";
import { loadSearchResultCardsModule } from "./prepaint-text-height";
import type { getDashboardLayoutFlags } from "./search-dashboard-layout-flags";
import type { getUnifiedSurfaceAndPromoFlags } from "./search-unified-surface-flags";
import type { useSearchComponentInnerCore } from "./use-search-component-inner-core";
import { useLogic } from "@/features/core/logic/use-logic";
import { startTransition, useEffect } from "react";

type UseFilterSidebarWarmMountInputs = Pick<
  ReturnType<typeof useSearchComponentInnerCore>,
  "state" | "shouldHideSearchChrome" | "logic"
> &
  Pick<ReturnType<typeof getUnifiedSurfaceAndPromoFlags>, "isSurfaceActive"> &
  Pick<ReturnType<typeof getDashboardLayoutFlags>, "effectiveIsFiltersOpen"> & {
    /** The filters open as a bottom sheet instead of a sidebar. */
    usesFilterSheet: boolean;
  };
export const useFilterSidebarWarmMount = ({
  state,
  shouldHideSearchChrome,
  logic,
  isSurfaceActive,
  effectiveIsFiltersOpen,
  usesFilterSheet,
}: UseFilterSidebarWarmMountInputs) => {
  const {
    logic: filterSidebarWarmMountLogic,
    state: filterSidebarWarmMountState,
  } = useLogic({
    LogicClass: FilterSidebarWarmMountLogic,
    deps: { storage: {}, services: {}, api: {} },
  });
  const shouldWarmMountFilterSidebar =
    filterSidebarWarmMountState.shouldWarmMountFilterSidebar;
  const hasInitialSearchStarted = state.loadState !== "pristine";
  // Effect: starts loading the result cards of all content types immediately when the surface becomes active.
  useEffect(() => {
    if (!isSurfaceActive) {
      return;
    }
    void loadSearchResultCardsModule().catch(() => undefined);
    preloadLazyUIModule(
      lazyUniversalResultCard,
      logic.reportResultCardsPreloadFailure,
    );
  }, [isSurfaceActive, logic]);
  // Effect: animation frame and idle callbacks that preload and warm-mount the lazy filter sidebar in parallel once first paint, result cards, and initial search dispatch are underway, or latch it mounted once opened.
  useEffect(() => {
    if (shouldWarmMountFilterSidebar || shouldHideSearchChrome) {
      return;
    }
    if (
      !effectiveIsFiltersOpen &&
      (!isSurfaceActive ||
        !hasInitialSearchStarted ||
        // A phone has less time to spare, so its first results come first.
        (usesFilterSheet && !state.hasPaintedFirstResults))
    ) {
      return;
    }
    let cancelled = false;
    let cancelPreloadIdle: (() => void) | null = null;
    let cancelMountIdle: (() => void) | null = null;
    const frameId = window.requestAnimationFrame(() => {
      if (effectiveIsFiltersOpen) {
        if (!cancelled) {
          filterSidebarWarmMountLogic.markWarmMounted();
        }
        return;
      }
      void loadSearchResultCardsModule()
        .finally(() => {
          if (cancelled) {
            return;
          }
          cancelPreloadIdle = scheduleAfterIdle(() => {
            void (
              usesFilterSheet
                ? preloadFilterSheet()
                : preloadFilterSidebarModule()
            )
              .then(() => {
                if (cancelled) {
                  return;
                }
                cancelMountIdle = scheduleAfterIdle(() => {
                  if (cancelled) {
                    return;
                  }
                  startTransition(() => {
                    filterSidebarWarmMountLogic.markWarmMounted();
                  });
                });
              })
              .catch(() => undefined);
          });
        })
        .catch(logic.reportResultCardsPreloadFailure);
    });
    return () => {
      cancelled = true;
      window.cancelAnimationFrame(frameId);
      cancelPreloadIdle?.();
      cancelMountIdle?.();
    };
  }, [
    effectiveIsFiltersOpen,
    filterSidebarWarmMountLogic,
    hasInitialSearchStarted,
    isSurfaceActive,
    logic,
    shouldHideSearchChrome,
    shouldWarmMountFilterSidebar,
    state.hasPaintedFirstResults,
    usesFilterSheet,
  ]);
  return { shouldWarmMountFilterSidebar };
};
