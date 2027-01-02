import type { EventEmitter } from "@app/common/features/core/events/event-emitter";
import type { ExtUIEvent } from "@/features/core/live/ui/types";
import type { VideoActionMenuRequestedEvent } from "./video-action-menu-logic";

export type TakeVideoMenuRequests = () => VideoActionMenuRequestedEvent[];

interface HeldVideoMenuUse {
  requests: VideoActionMenuRequestedEvent[];
  /** The pointer rested on a part of Memex, so the menu can load. */
  isPersonNear: boolean;
}

export type TakeHeldVideoMenuUse = () => HeldVideoMenuUse;

/**
 * Keeps the requests for the video menu until the menu takes them. A press from
 * before the app reaches the events as soon as the Logic of the site is there,
 * and React can show the menu after that.
 */
export function holdVideoMenuUse(
  events: Pick<EventEmitter<ExtUIEvent>, "listen">,
): TakeHeldVideoMenuUse {
  const held: HeldVideoMenuUse = { requests: [], isPersonNear: false };
  const stop = events.listen((event) => {
    if (event.type === "videoActionMenuRequested") held.requests.push(event);
    if (event.type === "sidebarPreloadRequested") held.isPersonNear = true;
  });
  return () => {
    stop();
    return { ...held, requests: held.requests.splice(0) };
  };
}
