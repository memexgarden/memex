import type { EventEmitter } from "@app/common/features/core/events/event-emitter";
import type { ExtUIEvent, SidebarPreloadTarget } from "./types";

/** A pointer that only crosses a button leaves it before this time. */
const HOVER_INTENT_DELAY_MS = 150;

type GetUIEvents = () => EventEmitter<ExtUIEvent> | undefined;

/**
 * Loads the code behind a button when the pointer rests on it, or at once when
 * the person presses it or moves the focus to it.
 */
export function createPreloadIntent(preload: () => void) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cancel = (): void => {
    clearTimeout(timer);
    timer = undefined;
  };
  const request = (): void => {
    cancel();
    preload();
  };
  const waitForRest = (): void => {
    cancel();
    timer = setTimeout(request, HOVER_INTENT_DELAY_MS);
  };
  return { cancel, request, waitForRest };
}

/** Asks for the sidebar, and for the part that the button opens in it. */
export function requestSidebarPreload(
  events: EventEmitter<ExtUIEvent> | undefined,
  target?: SidebarPreloadTarget,
): void {
  events?.emitDetached({
    type: "sidebarPreloadRequested",
    ...(target != null ? { target } : {}),
  });
}

/** For an element of Memex on a site that React does not render. */
export function followSidebarPreloadIntent(
  element: HTMLElement,
  getEvents: GetUIEvents,
  signal: AbortSignal,
  target?: SidebarPreloadTarget,
): void {
  const intent = createPreloadIntent(() => {
    if (!signal.aborted) requestSidebarPreload(getEvents(), target);
  });
  element.addEventListener("pointerenter", intent.waitForRest, { signal });
  element.addEventListener("pointerleave", intent.cancel, { signal });
  element.addEventListener("pointerdown", intent.request, { signal });
  element.addEventListener("focusin", intent.request, { signal });
}
