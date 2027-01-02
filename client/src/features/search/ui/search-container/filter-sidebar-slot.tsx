import { Suspense } from "react";
import { Effect } from "effect";
import { runBoundaryEffect } from "@app/common/features/core/utils/boundary-effect";
import { cacheRead } from "@/features/core/utils/cache-read";
import { getContextSidebarSurface } from "@/features/core/ui/components/context-sidebar";
import { lazySurface } from "@/features/core/ui/lazy-surface";
import { LazyTagPicker } from "@/features/core/live/ui/lazy-tag-picker";
import { ScrollArea } from "@/features/core/ui/coss/scroll-area";
import { MobileBottomSheetPortal } from "@/features/mobile-bottom-sheet/ui/lazy";
import type { SearchFilterSidebarProps } from "../search-filter-sidebar/search-filter-sidebar-types";

let filterSidebarModulePromise: Promise<
  typeof import("../search-filter-sidebar")
> | null = null;

export function preloadFilterSidebarModule(): Promise<
  typeof import("../search-filter-sidebar")
> {
  if (filterSidebarModulePromise == null) {
    // The sidebar shows tag pickers at once, so both load together.
    filterSidebarModulePromise = Promise.all([
      import("../search-filter-sidebar"),
      LazyTagPicker.preload(),
    ]).then(
      ([module]) => module,
      (error) => {
        filterSidebarModulePromise = null;
        throw error;
      },
    );
  }
  return filterSidebarModulePromise;
}

export { scheduleAfterIdle } from "@/features/core/utils/schedule-after-idle";

const SearchFilterSidebar = lazySurface(
  async () => (await preloadFilterSidebarModule()).SearchFilterSidebar,
);
const SearchFilterSidebarContent = lazySurface(
  async () => (await preloadFilterSidebarModule()).default,
);

/** Loads all code of the filter sheet of a phone, so its first open renders at once. */
export function preloadFilterSheet(): Promise<void> {
  return runBoundaryEffect(
    Effect.all(
      [
        cacheRead(() => SearchFilterSidebarContent.preload()),
        cacheRead(() => MobileBottomSheetPortal.preload()),
      ],
      { concurrency: "unbounded", discard: true },
    ),
  );
}

export function FilterSidebarSlot({
  sidebar,
  layout,
  shouldMountClosed = false,
}: {
  sidebar: SearchFilterSidebarProps;
  layout: "controlled" | "standalone" | "mobile";
  /**
   * Mounts the lazy sidebar content while closed once the rest of the surface
   * is ready, so opening the sidebar does not wait for the chunk or initial
   * mount.
   */
  shouldMountClosed?: boolean;
}) {
  if (!sidebar.isOpen && !shouldMountClosed) return null;

  return (
    <Suspense fallback={null}>
      {layout === "mobile" ? (
        <SearchFilterSidebarContent
          {...sidebar}
          hasHeader={false}
          noTopPadding
          surface="popover"
        />
      ) : layout === "controlled" ? (
        <ScrollArea scrollFade className="flex flex-col relative z-30 min-w-0">
          <SearchFilterSidebarContent
            {...sidebar}
            hasHeader={false}
            surface={getContextSidebarSurface(sidebar)}
          />
        </ScrollArea>
      ) : (
        <SearchFilterSidebar {...sidebar} />
      )}
    </Suspense>
  );
}
