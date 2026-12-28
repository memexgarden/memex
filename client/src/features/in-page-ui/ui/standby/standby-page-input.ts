import { isInsideEditor } from "@/features/core/utils/editor-detection";
import { isPressOnText } from "../../utils/is-press-on-text";
import { isSelectionEventInsideEditor } from "../../utils/tooltip-event-targets";
import { getLiveTextSelectionRange } from "../../utils/live-text-selection";

function isInEditor(
  pageWindow: Window & typeof globalThis,
  event?: Event,
): boolean {
  const { document } = pageWindow;
  return (
    isInsideEditor(null, document) ||
    isSelectionEventInsideEditor({
      event,
      ownerDocument: document,
      ownerWindow: pageWindow,
    })
  );
}

/** The selected text of the page, or null. The text of an editor is not. */
export function getSelectedPageText(
  pageWindow: Window & typeof globalThis,
): Range | null {
  const range = getLiveTextSelectionRange(pageWindow);
  return range && !isInEditor(pageWindow) ? range : null;
}

/** Follows the page input that the in-page UI reacts to. */
export function followStandbyPageInput({
  pageWindow,
  onKey,
  onSelectStart,
  onSelection,
  onSelectionEnd,
  onAddressChange,
  onReturnToPage,
}: {
  pageWindow: Window & typeof globalThis;
  onKey(event: KeyboardEvent): void;
  /** The person starts to select text, but nothing is selected yet. */
  onSelectStart(): void;
  /** Also at a key, and when a click or a key ends, while the same text is still selected. */
  onSelection(
    range: Range,
    options: { hasChanged: boolean; isPointerDown: boolean },
  ): void;
  onSelectionEnd(): void;
  onAddressChange(): void;
  onReturnToPage(): void;
}): { stop(): void; isPointerDown(): boolean } {
  const { document } = pageWindow;
  const controller = new AbortController();
  const { signal } = controller;
  const capture = { capture: true, signal };

  let pointer: PointerEvent | null = null;
  pageWindow.addEventListener(
    "pointerdown",
    (event) => {
      pointer = event;
    },
    capture,
  );

  const handleSelection = (event: Event) => {
    const range = getLiveTextSelectionRange(pageWindow);
    if (!range) onSelectionEnd();
    else if (!isInEditor(pageWindow, event)) {
      onSelection(range, {
        hasChanged: event.type === "selectionchange",
        isPointerDown: pointer !== null,
      });
    }
  };
  // The page can stop the mouseup, and the selection may not change any more.
  for (const type of ["pointerup", "pointercancel"]) {
    pageWindow.addEventListener(
      type,
      (event) => {
        pointer = null;
        handleSelection(event);
      },
      capture,
    );
  }
  document.addEventListener(
    "selectstart",
    (event) => {
      if (isInEditor(pageWindow, event)) return;
      if (!pointer || isPressOnText(document, pointer)) onSelectStart();
    },
    { signal },
  );
  for (const type of [
    "selectionchange",
    "mouseup",
    "keydown",
    "keyup",
    "touchend",
  ]) {
    document.addEventListener(type, handleSelection, { signal });
  }

  // On the window in the capture phase, before the shortcuts see the key.
  pageWindow.addEventListener("keydown", onKey, capture);
  pageWindow.addEventListener("keyup", onKey, capture);

  pageWindow.addEventListener("popstate", onAddressChange, { signal });
  pageWindow.addEventListener("hashchange", onAddressChange, { signal });

  const handleReturn = () => {
    if (document.visibilityState === "visible") onReturnToPage();
  };
  document.addEventListener("visibilitychange", handleReturn, { signal });
  pageWindow.addEventListener("focus", handleReturn, { signal });

  return {
    stop: () => controller.abort(),
    isPointerDown: () => pointer !== null,
  };
}

export function isModifierInput(event: KeyboardEvent): boolean {
  return (
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey ||
    ["Alt", "Control", "Meta", "Shift"].includes(event.key)
  );
}
