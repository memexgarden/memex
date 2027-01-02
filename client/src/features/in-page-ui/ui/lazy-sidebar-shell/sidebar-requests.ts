import type { ShortcutActionId } from "@app/common/features/users/types";
import type { EventEmitter } from "@app/common/features/core/events/event-emitter";
import type { ExtUIEvent } from "@/features/core/live/ui/types";
import { getPageAddress } from "../../utils/page-address";
import { hasShortcutSelection } from "../highlighting-tooltip/shortcut-consumers";

/** The events that the closed sidebar acts on (`../sidebar/sidebar-ui-events.ts`). */
const SIDEBAR_EVENTS: ReadonlySet<ExtUIEvent["type"]> = new Set([
  "sidebarOpen",
  "sidebarClose",
  "sidebarMenuOpenRequested",
  "autoHighlightModeChanged",
  "dashboardPageTagRequested",
  "dashboardSidebarCloseRequested",
  "dashboardSidebarDisplayModeToggleRequested",
  "selectorReferenceAddRequested",
  "editorCommandRequested",
]);

const SIDEBAR_SHORTCUTS: ReadonlySet<ShortcutActionId> = new Set([
  "savePage",
  "addTag",
  "askAi",
  "search",
  "showNotes",
  "showTranscript",
]);

export function isSidebarRequest(
  event: ExtUIEvent,
  events: EventEmitter<ExtUIEvent>,
): boolean {
  if (event.type !== "shortcutTriggered") return SIDEBAR_EVENTS.has(event.type);
  // The tooltip asks about the selected text. The selection can be gone when
  // the sidebar gets the shortcut, and then it would ask about the page too.
  if (event.shortcutId === "askAi" && hasShortcutSelection(events)) {
    return false;
  }
  return SIDEBAR_SHORTCUTS.has(event.shortcutId);
}

/**
 * Whether the request is about the page on which it came. The others open or
 * close the sidebar, which also makes sense on the next page of the tab.
 */
function isAboutPage(event: ExtUIEvent): boolean {
  switch (event.type) {
    case "shortcutTriggered":
      return event.shortcutId !== "search";
    case "sidebarOpen":
      return (
        event.notesContentEntityId != null ||
        event.initEditor != null ||
        event.initialEditNoteId != null ||
        event.readerContent != null ||
        event.route === "transcript" ||
        event.tab === "summarize" ||
        event.instantExecute === true
      );
    case "selectorReferenceAddRequested":
    case "editorCommandRequested":
    case "dashboardPageTagRequested":
      return true;
    default:
      return false;
  }
}

export interface SidebarRequest {
  event: ExtUIEvent;
  /** False after the tab moved on from the page that the request is about. */
  isCurrent(): boolean;
}

export function createSidebarRequest(event: ExtUIEvent): SidebarRequest {
  const address = getPageAddress(window);
  return {
    event,
    isCurrent: () => !isAboutPage(event) || address === getPageAddress(window),
  };
}

export const isImageDrag = (event: DragEvent): boolean =>
  event.composedPath().some((node) => node instanceof HTMLImageElement);
