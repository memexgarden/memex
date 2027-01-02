import type { ShortcutActionId } from "@app/common/features/users/types";
import type {
  DashboardRoute,
  ExtUIEvent,
  SidebarPreloadTarget,
} from "@/features/core/live/ui/types";
import { resolveSidebarOpenRoute } from "../../utils/sidebar-open-request";

const ROUTE_TARGETS: Record<DashboardRoute, SidebarPreloadTarget | undefined> =
  {
    notes: "notes",
    "agent-chat": "chat",
    search: "search",
    transcript: "transcript",
    // The sidebar loads Settings itself when it gets the request.
    settings: undefined,
  };

const SHORTCUT_TARGETS: Partial<
  Record<ShortcutActionId, SidebarPreloadTarget>
> = {
  addTag: "tags",
  askAi: "chat",
  showNotes: "notes",
  showTranscript: "transcript",
};

/** The view that the sidebar opens for the request, or none. */
export function getSidebarRequestTarget(
  event: ExtUIEvent,
): SidebarPreloadTarget | undefined {
  switch (event.type) {
    case "shortcutTriggered":
      // With Shift it opens the search in a tab.
      if (event.shortcutId === "search") {
        return event.shiftKey ? undefined : "search";
      }
      return SHORTCUT_TARGETS[event.shortcutId];
    case "dashboardPageTagRequested":
      return "tags";
    case "selectorReferenceAddRequested":
      // The last active editor can be in a note or in a chat.
      return event.routing === "new-note" && event.shiftKey !== true
        ? "notes"
        : undefined;
    case "sidebarOpen": {
      if ((event.mode ?? "sidebar") !== "sidebar") return undefined;
      const { route } = resolveSidebarOpenRoute(event, {});
      return route == null ? undefined : ROUTE_TARGETS[route];
    }
    default:
      return undefined;
  }
}
