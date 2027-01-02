import type { LinkedInPageDeps } from "./linkedin-post-urls";
import {
  getAddTagsPillFromEvent,
  stopLinkedInMenuEvent,
} from "./linkedin-add-tags-pill";

const PRESS_EVENT_NAMES = [
  "pointerdown",
  "pointerup",
  "mousedown",
  "mouseup",
  "touchstart",
  "touchend",
  "click",
  "keydown",
] as const;

/** The first of these events that comes is the press. */
const ACTIVATING_EVENT_NAMES: readonly string[] = [
  "pointerup",
  "mouseup",
  "touchend",
  "click",
  "keydown",
];

/** One press of a pointer sends several of these events. */
const SAME_PRESS_MS = 600;

/**
 * Hears the presses of the "Add tags" button before LinkedIn does, which would
 * close the menu or open the item around the button.
 */
export function followAddTagsPresses(
  { document }: LinkedInPageDeps,
  signal: AbortSignal,
  onPress: (pill: HTMLElement) => void,
): void {
  const win = document.defaultView;
  if (!win) return;
  let lastPressAt = 0;
  let timer: number | undefined;

  const isNewPress = (event: Event): boolean => {
    if (!ACTIVATING_EVENT_NAMES.includes(event.type)) return false;
    if (
      event instanceof KeyboardEvent &&
      event.key !== "Enter" &&
      event.key !== " "
    ) {
      return false;
    }
    const now = Date.now();
    if (now - lastPressAt < SAME_PRESS_MS) return false;
    lastPressAt = now;
    return true;
  };

  for (const eventName of PRESS_EVENT_NAMES) {
    win.addEventListener(
      eventName,
      (event) => {
        const pill = getAddTagsPillFromEvent(event);
        if (!pill) return;
        stopLinkedInMenuEvent(event);
        if (!isNewPress(event)) return;
        win.clearTimeout(timer);
        timer = win.setTimeout(() => {
          if (pill.isConnected) onPress(pill);
        }, 0);
      },
      { capture: true, signal },
    );
  }
  signal.addEventListener("abort", () => win.clearTimeout(timer));
}
