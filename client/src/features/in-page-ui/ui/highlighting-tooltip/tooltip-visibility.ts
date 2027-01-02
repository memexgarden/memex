import { normalizeUrl } from "@app/common/features/core/utils/url-utils/normalize";
import {
  getLiveTextSelectionRange,
  isSameRange,
} from "../../utils/live-text-selection";
import { isSelectionEventInsideEditor } from "../../utils/tooltip-event-targets";
import type { HighlightingTooltipCore, TooltipTarget } from "./tooltip-core";

type TooltipVisibilityContext = Pick<
  HighlightingTooltipCore,
  | "deps"
  | "getState"
  | "setState"
  | "getInputs"
  | "emitToSidebar"
  | "getOwnerDocument"
  | "getOwnerWindow"
>;

/**
 * A copy of the selected range. Both move in the same way when a highlight
 * splits the page text, so closeUsedSelection can still compare them.
 */
export function copySelectedRange(selection: Selection | null): Range | null {
  return selection && selection.rangeCount > 0
    ? selection.getRangeAt(0).cloneRange()
    : null;
}

/** What a press acts on, also when the person selects other text after it. */
export function readTooltipTarget(
  ctx: Pick<HighlightingTooltipCore, "getState" | "getOwnerWindow">,
  pressedRange?: Range,
): TooltipTarget {
  const {
    selectionRange,
    clickedSelectorId,
    pendingPdfImageSelectionId,
    pendingPdfImageSelectionColor,
  } = ctx.getState();
  const isText = !clickedSelectorId && !pendingPdfImageSelectionId;
  const range = pressedRange ?? getLiveTextSelectionRange(ctx.getOwnerWindow());
  return {
    range: isText ? ((range ?? selectionRange)?.cloneRange() ?? null) : null,
    state: {
      selectionRange,
      clickedSelectorId,
      pendingPdfImageSelectionId,
      pendingPdfImageSelectionColor,
    },
  };
}

/**
 * Clears the selection that a finished action used and closes its toolbar. A
 * selection that the person made during the action stays, with its toolbar.
 */
export function closeUsedSelection(
  ctx: Pick<HighlightingTooltipCore, "setState" | "getOwnerWindow">,
  usedRange: Range | null,
): void {
  const selection = ctx.getOwnerWindow().getSelection();
  const range = getLiveTextSelectionRange(ctx.getOwnerWindow());
  if (range && !isSameRange(range, usedRange)) {
    return;
  }
  // A press of the mouse empties the selection before it selects other text, and
  // a removal of the empty selection would end that drag.
  if (selection && !selection.isCollapsed) selection.removeAllRanges();
  ctx.setState({ isOpen: false, clickedSelectorId: null });
}

/**
 * Closes and resets the tooltip. It owns the flag that stops the tooltip from
 * opening again on the keyup of the Escape key that closed it.
 */
export function createTooltipVisibility(ctx: TooltipVisibilityContext) {
  let wasJustClosedByEscape = false;
  let pageUrl = normalizeUrl(window.location.href);

  const clearClickedHighlightSelection = (): void => {
    const { clickedSelectorId } = ctx.getState();
    if (!clickedSelectorId) {
      return;
    }
    ctx.deps.globalLogic.plugins.highlightAnchoring.clearHighlightSelection(
      clickedSelectorId,
    );
  };

  const clearPendingPdfImageSelection = (): void => {
    const selectionId = ctx.getState().pendingPdfImageSelectionId;
    if (!selectionId) {
      return;
    }
    ctx.getInputs().events.emitDetached({
      type: "pdfImageSelectionDismissed",
      selectionId,
    });
  };

  const dismissTooltip = () => {
    clearClickedHighlightSelection();
    clearPendingPdfImageSelection();
    ctx.setState({
      isOpen: false,
      selectionRange: null,
      clickedSelectorId: null,
      pendingPdfImageSelectionId: null,
      pendingPdfImageSelectionColor: null,
      isColorPickerOpen: false,
      isMoreMenuOpen: false,
    });
  };

  const resetTooltipState = (
    options: { clearBrowserSelection?: boolean } = {},
  ) => {
    clearClickedHighlightSelection();
    clearPendingPdfImageSelection();
    if (options.clearBrowserSelection) {
      const selection = ctx.getOwnerWindow().getSelection();
      if (
        selection &&
        selection.rangeCount > 0 &&
        !isSelectionEventInsideEditor({
          ownerDocument: ctx.getOwnerDocument(),
          ownerWindow: ctx.getOwnerWindow(),
        })
      ) {
        selection.removeAllRanges();
      }
    }

    ctx.setState({
      isOpen: false,
      selectionRange: null,
      clickedSelectorId: null,
      pendingPdfImageSelectionId: null,
      pendingPdfImageSelectionColor: null,
      isColorPickerOpen: false,
      isMoreMenuOpen: false,
    });
  };

  return {
    clearClickedHighlightSelection,
    clearPendingPdfImageSelection,
    dismissTooltip,
    resetTooltipState,
    /**
     * Resets for another page. About a second after a load, while the person
     * selects text, the background can send the URL of the open page again, or
     * that of the page before it.
     */
    handlePageUrl: (url: string) => {
      const nextUrl = normalizeUrl(url);
      if (nextUrl === pageUrl) return;
      if (nextUrl !== normalizeUrl(window.location.href)) return;
      pageUrl = nextUrl;
      resetTooltipState({ clearBrowserSelection: true });
    },
    closeTooltip: (shiftKey: boolean) => {
      clearClickedHighlightSelection();
      clearPendingPdfImageSelection();
      if (shiftKey) {
        ctx.emitToSidebar({
          type: "sidebarOpen",
          tab: "settings",
          settingsSearchQuery: "block",
        });
      }
      ctx.setState({
        isOpen: false,
        selectionRange: null,
        clickedSelectorId: null,
        pendingPdfImageSelectionId: null,
        pendingPdfImageSelectionColor: null,
        isDisabledForSession: true,
        isColorPickerOpen: false,
        isMoreMenuOpen: false,
      });
    },
    closeTooltipByEscape: () => {
      wasJustClosedByEscape = true;
      dismissTooltip();
    },
    /** Whether an Escape key closed the tooltip; the next call returns false. */
    takeClosedByEscape: (): boolean => {
      const closedByEscape = wasJustClosedByEscape;
      wasJustClosedByEscape = false;
      return closedByEscape;
    },
  };
}
