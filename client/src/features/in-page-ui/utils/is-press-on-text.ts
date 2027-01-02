/** How far beside the letters a press still starts to select them. */
const TOLERANCE_PX = 6;

const CONTROLS =
  "a[href], button, input, select, textarea, summary, label, [role='button'], [role='link'], [contenteditable]:not([contenteditable='false'])";

/** Whether the pointer is on text that a person can select, not on a control. */
export function isPressOnText(
  page: Document,
  { clientX, clientY }: Pick<MouseEvent, "clientX" | "clientY">,
): boolean {
  const caret = page.caretPositionFromPoint?.(clientX, clientY);
  const text = caret?.offsetNode;
  // 3: a text node
  if (!caret || text?.nodeType !== 3 || !text.textContent?.trim()) return false;
  if (text.parentElement?.closest(CONTROLS)) return false;
  // The browser also finds the nearest text for a press on an empty place.
  const range = page.createRange();
  range.setStart(text, Math.max(0, caret.offset - 1));
  range.setEnd(text, Math.min(text.textContent.length, caret.offset + 1));
  return [...range.getClientRects()].some(
    ({ left, right, top, bottom }) =>
      clientX >= left - TOLERANCE_PX &&
      clientX <= right + TOLERANCE_PX &&
      clientY >= top - TOLERANCE_PX &&
      clientY <= bottom + TOLERANCE_PX,
  );
}
