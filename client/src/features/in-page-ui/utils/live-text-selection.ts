/** The text selection of the window, or null when it has no text. */
export function getLiveTextSelectionRange(
  ownerWindow: Window["window"],
): Range | null {
  const selection = ownerWindow.getSelection();
  if (
    !selection ||
    selection.rangeCount === 0 ||
    selection.isCollapsed ||
    selection.toString().trim().length === 0
  ) {
    return null;
  }

  const range = selection.getRangeAt(0);
  return range.collapsed ? null : range;
}

export function isSameRange(a: Range | null, b: Range | null): boolean {
  return (
    a?.startContainer === b?.startContainer &&
    a?.startOffset === b?.startOffset &&
    a?.endContainer === b?.endContainer &&
    a?.endOffset === b?.endOffset
  );
}
