import type { ExtUIEvent } from "@/features/core/live/ui/types";

/**
 * "upgrade": only the full in-page UI handles it, so it loads. "carry": the
 * full UI gets it when it loads, and it does not load for it. "shell": the
 * parts that the shell shows handle it, or nobody has to.
 */
export type SiteShellEventRoute = "upgrade" | "carry" | "shell";

const UPGRADE_EVENTS: ReadonlySet<ExtUIEvent["type"]> = new Set([
  "addMention",
  "autoHighlightModeToggleRequested",
  "contextMenuAddHighlight",
  "contextMenuAddNote",
  "contextMenuAskAI",
  "dashboardMentionRequested",
  "dashboardPageSaveRequested",
  "dashboardPageTagRequested",
  "dashboardRouteRequested",
  // The tag picker reads the tags and the views of the library.
  "linkedinPostTagPickerRequested",
  "openFullScreenOverlay",
  "openRoute",
  "openUnifiedSearchNotes",
  "saveCurrentPage",
  "scrollToHighlight",
  "selectorReferenceAddRequested",
  "shortcutTriggered",
  "showError",
  "showPricingModal",
  "sidebarMenuOpenRequested",
  "sidebarOpen",
  "standbyToolbarPressed",
] satisfies ExtUIEvent["type"][]);

const CARRIED_EVENTS: ReadonlySet<ExtUIEvent["type"]> = new Set([
  "onboarding_completeSubsteps",
  "standbyInputReplayed",
  "standbyToolbarTurnedOff",
] satisfies ExtUIEvent["type"][]);

export function getSiteShellEventRoute(event: ExtUIEvent): SiteShellEventRoute {
  if (UPGRADE_EVENTS.has(event.type)) return "upgrade";
  return CARRIED_EVENTS.has(event.type) ? "carry" : "shell";
}

/** The message of a save, which the full in-page UI shows after it attached. */
export const isSaveMessageEvent = ({ type }: ExtUIEvent): boolean =>
  type === "showSaveNotification" || type === "hideSaveNotification";

/** Events that wait until the full in-page UI is ready for them. */
export const isWaitingEvent = (event: ExtUIEvent): boolean =>
  getSiteShellEventRoute(event) !== "shell" || isSaveMessageEvent(event);

const SELECTION_SHORTCUTS: ReadonlySet<string> = new Set([
  "createHighlight",
  "createAnnotation",
  "askAi",
  "search",
]);

/** Events that belong to a selection toolbar, which is ready before the rest. */
export function isSelectionToolbarEvent(event: ExtUIEvent): boolean {
  return (
    event.type === "standbyToolbarPressed" ||
    event.type === "standbyInputReplayed" ||
    (event.type === "shortcutTriggered" &&
      (event.shortcutId === "createHighlight" ||
        event.shortcutId === "createAnnotation"))
  );
}

/** Events that consume the user's current text selection when replayed. */
export function isSelectionConsumingEvent(event: ExtUIEvent): boolean {
  return (
    event.type === "standbyToolbarPressed" ||
    event.type === "contextMenuAddHighlight" ||
    event.type === "contextMenuAddNote" ||
    event.type === "contextMenuAskAI" ||
    (event.type === "shortcutTriggered" &&
      SELECTION_SHORTCUTS.has(event.shortcutId))
  );
}
