import { clamp, getFiniteDuration } from "./video-values";

const SEEK_STEP_SECONDS = 5;

/**
 * Follows the keyboard focus in the controller. `onFocus` gets the focused
 * part, or null when the focus left or came from the pointer. Returns the
 * function that stops it.
 */
export function followControllerKeyboard({
  root,
  rangeInput,
  video,
  onFocus,
  onSeek,
}: {
  root: HTMLElement;
  rangeInput: HTMLInputElement;
  video: HTMLVideoElement;
  onFocus(part: HTMLElement | null): void;
  onSeek(): void;
}): () => void {
  const handleFocusIn = ({ target }: FocusEvent) => {
    const hasKeyboardFocus =
      target instanceof HTMLElement && target.matches(":focus-visible");
    onFocus(hasKeyboardFocus ? target : null);
  };
  const handleFocusOut = ({ relatedTarget }: FocusEvent) => {
    if (relatedTarget instanceof Node && root.contains(relatedTarget)) return;
    onFocus(null);
  };
  const handleKeyDown = (event: KeyboardEvent) => {
    // Instagram uses keys such as the arrows and Space for its own player.
    if (event.key !== "Tab" && event.key !== "Escape") event.stopPropagation();
  };
  const handleSeekKey = (event: KeyboardEvent) => {
    const direction = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
    const duration = getFiniteDuration(video);
    if (direction == null || duration == null) return;
    // The slider has fine steps for the pointer, too small for a key.
    event.preventDefault();
    video.currentTime = clamp(
      video.currentTime + direction * SEEK_STEP_SECONDS,
      0,
      duration,
    );
    onSeek();
  };

  root.addEventListener("focusin", handleFocusIn);
  root.addEventListener("focusout", handleFocusOut);
  root.addEventListener("keydown", handleKeyDown);
  rangeInput.addEventListener("keydown", handleSeekKey);
  return () => {
    root.removeEventListener("focusin", handleFocusIn);
    root.removeEventListener("focusout", handleFocusOut);
    root.removeEventListener("keydown", handleKeyDown);
    rangeInput.removeEventListener("keydown", handleSeekKey);
  };
}
