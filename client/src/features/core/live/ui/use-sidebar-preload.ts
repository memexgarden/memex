import type { EventEmitter } from "@app/common/features/core/events/event-emitter";
import { useLogic } from "@/features/core/logic/use-logic";
import { requestSidebarPreload } from "./sidebar-preload-intent";
import { PreloadIntentLogic } from "./sidebar-preload-logic";
import type { ExtUIEvent, SidebarPreloadTarget } from "./types";

/** Handlers that load the code behind a button before the person presses it. */
export function usePreloadIntent(onPreload: (() => void) | undefined) {
  const { logic } = useLogic({
    LogicClass: PreloadIntentLogic,
    deps: {},
    inputs: { onPreload },
  });
  const { cancel, request, waitForRest } = logic.intent;
  return {
    onPointerEnter: waitForRest,
    onPointerLeave: cancel,
    onPointerDown: request,
    onFocus: request,
  };
}

/**
 * Handlers for a part of Memex on a site whose buttons open the sidebar.
 * Without a target only the sidebar itself loads. A button that opens one part
 * of it names that part.
 */
export function useSidebarPreload(
  events: EventEmitter<ExtUIEvent>,
  target?: SidebarPreloadTarget,
) {
  return usePreloadIntent(() => requestSidebarPreload(events, target));
}
