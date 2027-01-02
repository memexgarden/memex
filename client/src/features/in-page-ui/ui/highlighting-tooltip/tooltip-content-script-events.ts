import type { ExtUIEvent } from "@/features/core/live/ui/types";
import type { EarlyToolbarPress } from "./selection-toolbar-types";
import type { PdfImageSelectionEvent } from "./tooltip-selection-events";

export interface TooltipContentScriptEventHandlers {
  handleHighlightClick(event: { contentId: string }): unknown;
  handlePdfImageSelectionStarted(event: PdfImageSelectionEvent): void;
  handlePdfImageSelectionMoved(event: PdfImageSelectionEvent): void;
  handlePdfImageSelectionDismissed(event: { selectionId: string }): void;
  resetTooltipState(): void;
  handleContextMenuAddHighlight(): unknown;
  handleContextMenuAddNote(): unknown;
  handleContextMenuAskAI(): unknown;
  handleModifierKeyUp(key: KeyboardEvent): void;
  handleKeyboardShortcut(key: KeyboardEvent): void;
  pressToolbarButton(event: EarlyToolbarPress): void;
  closeTooltip(shiftKey: boolean): void;
  toggleAutoHighlightMode(): void;
  isShortcutConsumer(): boolean;
  handleShortcutTriggered(event: {
    shortcutId: string;
    diagnosticTraceId?: string;
  }): void;
  handlePageUrl(url: string): void;
  handleSystemTooltip(enabled: boolean): void;
}

export function dispatchTooltipContentScriptEvent(
  handlers: TooltipContentScriptEventHandlers,
  event: ExtUIEvent,
): void {
  if (event.type === "highlightClicked") {
    void handlers.handleHighlightClick(event);
  }
  if (event.type === "pdfImageSelectionStarted") {
    handlers.handlePdfImageSelectionStarted(event);
  }
  if (event.type === "pdfImageSelectionMoved") {
    handlers.handlePdfImageSelectionMoved(event);
  }
  if (event.type === "pdfImageSelectionDismissed") {
    handlers.handlePdfImageSelectionDismissed(event);
  }
  if (event.type === "drawingSelectorDragStarted") {
    handlers.resetTooltipState();
  }
  if (event.type === "contextMenuAddHighlight") {
    void handlers.handleContextMenuAddHighlight();
  }
  if (event.type === "contextMenuAddNote") {
    void handlers.handleContextMenuAddNote();
  }
  if (event.type === "contextMenuAskAI") {
    void handlers.handleContextMenuAskAI();
  }
  if (event.type === "standbyInputReplayed") {
    const { key } = event;
    if (key.type === "keyup") handlers.handleModifierKeyUp(key);
    else handlers.handleKeyboardShortcut(key);
  }
  if (event.type === "standbyToolbarPressed") {
    handlers.pressToolbarButton(event);
  }
  if (event.type === "standbyToolbarTurnedOff") handlers.closeTooltip(false);
  if (event.type === "autoHighlightModeToggleRequested") {
    handlers.toggleAutoHighlightMode();
  }
  if (event.type === "shortcutTriggered") {
    if (!handlers.isShortcutConsumer()) return;
    handlers.handleShortcutTriggered(event);
  }
  if (event.type === "systemTooltipChanged") {
    handlers.handleSystemTooltip(event.enabled);
  }
  if (event.type === "page_urlChanged") {
    handlers.handlePageUrl(event.url);
  }
}
