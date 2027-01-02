import { Effect } from "effect";
import { cacheRead, runCacheRead } from "@/features/core/utils/cache-read";
import {
  preloadAgentChatView,
  preloadNotesSidebarSurface,
  preloadSearchComponent,
} from "@/features/core/live/ui/app-ui-capabilities";
import {
  lazyNotesList,
  lazySearchContainer,
} from "@/features/core/live/ui/lazy-app-ui-modules";
import { LazyTagPicker } from "@/features/core/live/ui/lazy-tag-picker";
import {
  lazyMemexEditor,
  lazyMemexStaticContent,
  lazyTagPicker,
} from "@/features/core/live/ui/lazy-ui-modules";
import type { SidebarPreloadTarget } from "@/features/core/live/ui/types";
import { lazySurface } from "@/features/core/ui/lazy-surface";
import { Spinner as LoadingIndicator } from "@/features/core/ui/coss/spinner";
import { preloadDashboardRoute } from "@/features/dashboard/ui/routes/lazy-dashboard-routes";
import type { ErrorHandlingBackgroundRemoteInterface } from "@/features/error-handling/logic/types";

// Not suspending, so a Dashboard whose code the ribbon already loaded renders
// at once instead of after React's Suspense reveal throttle.
export const SidebarDashboard = lazySurface(
  async () => (await import("@/features/dashboard/ui")).Dashboard,
  {
    fallback: (
      <div
        className={"absolute inset-0 grid place-items-center"}
        role="status"
        aria-label="Loading"
      >
        <LoadingIndicator />
      </div>
    ),
  },
);

type Load = () => Promise<unknown>;

const loadDashboard: Load = () =>
  import("@/features/dashboard/ui").then(SidebarDashboard.preload);
const loadSearch: Load = () =>
  lazySearchContainer.load().then(preloadSearchComponent);
const loadResultCards: Load = async () =>
  (
    await import("@/features/search/ui/search-container/prepaint-text-height")
  ).loadSearchResultCardsModule();

/**
 * The code of each view, with the modules that its first frame shows. A module
 * loads before the surface around it: the module rejects and loads again on the
 * next request, but the surface keeps a failure until a person retries.
 */
const TARGET_LOADS: Record<SidebarPreloadTarget, readonly Load[]> = {
  notes: [
    preloadDashboardRoute.notes,
    () => lazyNotesList.load().then(preloadNotesSidebarSurface),
    // The first frame has the composer for a new note.
    lazyMemexEditor.load,
  ],
  chat: [
    preloadDashboardRoute.chat,
    () =>
      Promise.all([
        import("@/features/app-runtime/ui/agent-chat-view"),
        lazyMemexEditor.load(),
      ]).then(preloadAgentChatView),
  ],
  search: [loadSearch, loadResultCards],
  transcript: [
    preloadDashboardRoute.transcript,
    () => import("@/features/reader-sidebar/ui"),
  ],
  tags: [() => lazyTagPicker.load().then(LazyTagPicker.preload)],
};

/**
 * What a sidebar loads before a person asks for a view. On the page of a
 * website that is only the Dashboard without its views, because each open tab
 * pays for it. The others have one sidebar and warm all views.
 */
const HOST_LOADS = {
  "in-page": [loadDashboard],
  ribbon: [
    loadDashboard,
    loadSearch,
    ...TARGET_LOADS.notes,
    ...TARGET_LOADS.chat,
  ],
  mobile: [
    loadDashboard,
    ...TARGET_LOADS.notes,
    ...TARGET_LOADS.search,
    lazyMemexStaticContent.load,
  ],
} satisfies Record<string, readonly Load[]>;

type SidebarHost = keyof typeof HOST_LOADS;

const loadAll = (loads: readonly Load[]): Effect.Effect<void, unknown> =>
  Effect.all(
    loads.map((load) => cacheRead(load)),
    { concurrency: "unbounded", discard: true },
  );

/** The Dashboard without a view, or the code of one view. */
export const loadSidebarPart = (
  part: SidebarPreloadTarget | "dashboard",
): Effect.Effect<void, unknown> =>
  loadAll(part === "dashboard" ? [loadDashboard] : TARGET_LOADS[part]);

/** Warm the code without mounting a route or starting its data requests. */
export function preloadSidebarDashboard(
  errorHandling: ErrorHandlingBackgroundRemoteInterface,
  host: SidebarHost = "ribbon",
): void {
  void runCacheRead(
    loadAll(HOST_LOADS[host]).pipe(
      Effect.catch((error) =>
        Effect.sync(() => {
          errorHandling.events.emitDetached({
            type: "captureError",
            error,
            options: {
              context: "Sidebar Dashboard preloading",
              errorClass: "yellow",
            },
          });
        }),
      ),
    ),
  );
}
