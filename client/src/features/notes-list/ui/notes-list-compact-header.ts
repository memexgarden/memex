import { observeResize } from "@/features/core/logic/observe-resize";

const COMPACT_NOTES_HEADER_ACTIONS_WIDTH = 520;

/** Tells whether the actions fit in the header row, now and at each resize. */
export function followCompactNotesHeader(
  headerRow: HTMLDivElement,
  setCompact: (isCompact: boolean) => void,
): () => void {
  const update = () => {
    const { width } = headerRow.getBoundingClientRect();
    setCompact(width > 0 && width < COMPACT_NOTES_HEADER_ACTIONS_WIDTH);
  };
  update();
  return observeResize(headerRow, update);
}
