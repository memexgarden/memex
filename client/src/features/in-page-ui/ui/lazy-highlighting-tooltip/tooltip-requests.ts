import type { ExtUIEvent } from "@/features/core/live/ui/types";
import { trackAccount } from "@/features/core/utils/track-account";
import {
  getLiveTextSelectionRange,
  isSameRange,
} from "../../utils/live-text-selection";
import { getPageAddress } from "../../utils/page-address";

type EventTypes = ReadonlySet<ExtUIEvent["type"]>;

/**
 * The events that a closed tooltip acts on
 * (`../highlighting-tooltip/tooltip-content-script-events.ts`).
 */
const LOADING_EVENTS: EventTypes = new Set([
  "highlightClicked",
  "pdfImageSelectionStarted",
  "contextMenuAddHighlight",
  "contextMenuAddNote",
  "contextMenuAskAI",
  "standbyToolbarPressed",
  "autoHighlightModeToggleRequested",
]);

/** They change only a tooltip that is open, or about to open. */
const FOLLOWING_EVENTS: EventTypes = new Set([
  "pdfImageSelectionMoved",
  "pdfImageSelectionDismissed",
  "drawingSelectorDragStarted",
]);

/** They hold for the tab, also on its next page. */
const SESSION_EVENTS: EventTypes = new Set([
  "autoHighlightModeToggleRequested",
  "standbyToolbarTurnedOff",
  "standbyInputReplayed",
]);

const SELECTION_EVENTS: EventTypes = new Set([
  "shortcutTriggered",
  "contextMenuAddHighlight",
  "contextMenuAddNote",
  "contextMenuAskAI",
]);

/**
 * Whether the event loads the tooltip, waits for a load that something else
 * starts, or is not for the tooltip.
 */
export function classifyTooltipEvent(
  event: ExtUIEvent,
  { isLoading, hasTarget }: { isLoading: boolean; hasTarget: boolean },
): "load" | "keep" | null {
  if (LOADING_EVENTS.has(event.type)) return "load";
  if (event.type === "standbyToolbarTurnedOff") return "keep";
  if (event.type !== "shortcutTriggered") {
    return isLoading && FOLLOWING_EVENTS.has(event.type) ? "keep" : null;
  }
  switch (event.shortcutId) {
    case "createHighlight":
    case "createAnnotation":
    case "search":
      return "load";
    case "askAi":
      // Without a target only the sidebar answers.
      return hasTarget || isLoading ? "load" : null;
    default:
      return null;
  }
}

export interface TooltipRequest {
  event: ExtUIEvent;
  /** False after another page or account came. */
  isCurrent(): boolean;
  /** The text that the event acts on. */
  selection: Range | null;
}

export function createTooltipRequest(
  event: ExtUIEvent,
  readState: Parameters<typeof trackAccount>[0],
): TooltipRequest {
  const isSameAccount = trackAccount(readState);
  const address = getPageAddress(window);
  return {
    event,
    isCurrent: () =>
      SESSION_EVENTS.has(event.type) ||
      (isSameAccount() && address === getPageAddress(window)),
    selection: SELECTION_EVENTS.has(event.type)
      ? (getLiveTextSelectionRange(window)?.cloneRange() ?? null)
      : null,
  };
}

/**
 * Selects the text of the request again when the page took the selection away
 * or the person selected other text in the meantime. Returns false when the text is gone too: a highlight shortcut without a selection turns
 * the tooltip off, which nobody asked for.
 */
export function restoreSelection(range: Range): boolean {
  if (isSameRange(getLiveTextSelectionRange(window), range)) return true;
  if (range.collapsed || !range.startContainer.isConnected) return false;
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
  return true;
}
