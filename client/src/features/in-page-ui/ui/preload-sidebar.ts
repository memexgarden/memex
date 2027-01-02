import { Effect } from "effect";
import type { SidebarPreloadTarget } from "@/features/core/live/ui/types";
import { cacheRead, runCacheRead } from "@/features/core/utils/cache-read";
import type { ErrorHandlingBackgroundRemoteInterface } from "@/features/error-handling/logic/types";

type SidebarPart = SidebarPreloadTarget | "dashboard";

/** The site shell and the full in-page UI share the code, so also this. */
const startedParts = new Set<SidebarPart>();

const loadPart = (part: SidebarPart): Effect.Effect<void, unknown> =>
  cacheRead(() => import("./sidebar/dashboard-surface")).pipe(
    Effect.flatMap(({ loadSidebarPart }) => loadSidebarPart(part)),
  );

function startOnce(
  errorHandling: ErrorHandlingBackgroundRemoteInterface,
  part: SidebarPart,
  load: Effect.Effect<void, unknown>,
): void {
  if (startedParts.has(part)) return;
  startedParts.add(part);
  void runCacheRead(
    load.pipe(
      Effect.catch((error) =>
        Effect.sync(() => {
          // The next hover, focus or press loads the part again.
          startedParts.delete(part);
          errorHandling.events.emitDetached({
            type: "captureError",
            error,
            options: {
              context: `Sidebar preloading: ${part}`,
              errorClass: "yellow",
            },
          });
        }),
      ),
    ),
  );
}

/**
 * Loads the code of the sidebar and of its Dashboard, and shows nothing. The
 * code of a view is large, so it loads only for a target, beside the sidebar.
 */
export function preloadSidebar(
  errorHandling: ErrorHandlingBackgroundRemoteInterface,
  target?: SidebarPreloadTarget,
): void {
  startOnce(
    errorHandling,
    "dashboard",
    Effect.all([cacheRead(() => import("./sidebar")), loadPart("dashboard")], {
      concurrency: "unbounded",
      discard: true,
    }),
  );
  if (target != null) startOnce(errorHandling, target, loadPart(target));
}
