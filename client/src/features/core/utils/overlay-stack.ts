/**
 * The highest layer of a browser. Messages use it, so that no tooltip or menu
 * covers them. On a website the host of our UI can use it. The LinkedIn tag
 * picker uses it too, because it opens next to the page tools of the reader.
 */
export const MAX_Z_INDEX = 2147483647;
export const OVERLAY_Z_INDEX = MAX_Z_INDEX - 1;

const OVERLAY_STACK_BASE_Z_INDEX = 2147483000;

export function getOverlayStackZIndex(
  registeredIndex: number,
  overlayCount: number,
): number {
  return (
    OVERLAY_STACK_BASE_Z_INDEX +
    (registeredIndex >= 0 ? registeredIndex : overlayCount)
  );
}
