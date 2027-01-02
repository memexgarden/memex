const CORNER_FRACTION = 0.15;
const MIN_CORNER_PX = 52;

type TriggerPosition = "top" | "bottom";
type PointerPlace = Pick<MouseEvent, "clientX" | "clientY">;

const cornerSize = (windowSize: number) =>
  Math.max(MIN_CORNER_PX, windowSize * CORNER_FRACTION);

function isInCorner(
  { clientX, clientY }: PointerPlace,
  position: TriggerPosition,
  height: number,
): boolean {
  const distanceY = position === "top" ? clientY : window.innerHeight - clientY;
  // Keep the entire button reachable even in a narrow window.
  return (
    window.innerWidth - clientX <= cornerSize(window.innerWidth) &&
    distanceY <= height
  );
}

/** Without a pointer that can hover, nobody can bring the button up. */
export const isTriggerAlwaysRevealed = () =>
  !window.matchMedia("(hover: hover)").matches;

/** Reports when the pointer comes to the corner of the button, or leaves it. */
export function followTriggerCorner({
  getPosition,
  onChange,
  isRevealed = false,
  signal,
}: {
  getPosition(): TriggerPosition;
  onChange(isRevealed: boolean): void;
  /** A button that shows already stays until the pointer moves. */
  isRevealed?: boolean;
  signal: AbortSignal;
}): void {
  const hover = window.matchMedia("(hover: hover)");
  const reset = () => onChange(!hover.matches);
  const move = (event: MouseEvent) => {
    if (!hover.matches) return;
    onChange(isInCorner(event, getPosition(), cornerSize(window.innerHeight)));
  };
  window.addEventListener("mousemove", move, { capture: true, signal });
  document.documentElement.addEventListener("mouseleave", reset, { signal });
  window.addEventListener("blur", reset, { signal });
  hover.addEventListener("change", reset, { signal });
  if (!isRevealed) reset();
}
