export type NativeMobileDeviceType = "phone" | "tablet" | "desktop";

/**
 * Android's own limit between a phone and a tablet. It is also the narrowest
 * window that has room for the tablet layout.
 */
export const NATIVE_TABLET_MIN_WIDTH = 600;

const TABLET_MIN_SHORT_EDGE = 768;
const TABLET_MAX_SHORT_EDGE = 1024;

export function isTabletSizedViewport(params: {
  viewportWidth: number;
  viewportHeight: number;
}): boolean {
  const shortestEdge = Math.min(params.viewportWidth, params.viewportHeight);

  return (
    shortestEdge >= TABLET_MIN_SHORT_EDGE &&
    shortestEdge <= TABLET_MAX_SHORT_EDGE
  );
}
