/** The corner of `sidebar-trigger-reveal.ts`, which brings up the button. */
const CORNER_FRACTION = 0.15;
const MIN_CORNER_PX = 52;

/** Follows the pointer to the corner in which the button of Memex shows. */
export function followStandbyCorner({
  getPosition,
  onEnter,
}: {
  /** Null while no button belongs on the page. */
  getPosition(): "top" | "bottom" | null;
  onEnter(): void;
}) {
  const following = new AbortController();
  const { signal } = following;
  let pointer: { clientX: number; clientY: number } | null = null;
  let wasInCorner = false;

  const isPointerThere = (): boolean => {
    const position = getPosition();
    if (!position || !pointer) return false;
    const { innerWidth, innerHeight } = window;
    const size = (room: number) =>
      Math.max(MIN_CORNER_PX, room * CORNER_FRACTION);
    const distanceY =
      position === "top" ? pointer.clientY : innerHeight - pointer.clientY;
    return (
      innerWidth - pointer.clientX <= size(innerWidth) &&
      distanceY <= size(innerHeight)
    );
  };
  const check = (): void => {
    const isInCorner = isPointerThere();
    // A pointer that rests there after a failed load does not load it again.
    if (isInCorner && !wasInCorner) onEnter();
    wasInCorner = isInCorner;
  };

  window.addEventListener(
    "mousemove",
    ({ clientX, clientY }) => {
      pointer = { clientX, clientY };
      check();
    },
    { capture: true, passive: true, signal },
  );
  document.documentElement.addEventListener(
    "mouseleave",
    () => {
      pointer = null;
      wasInCorner = false;
    },
    { signal },
  );
  return {
    check,
    isPointerThere,
    stop(): void {
      following.abort();
      pointer = null;
    },
  };
}
