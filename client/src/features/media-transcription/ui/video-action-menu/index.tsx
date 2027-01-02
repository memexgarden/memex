import {
  Menu,
  MenuPopup,
  MenuItem,
  MenuShortcut,
} from "@/features/core/ui/components/responsive-menu";
import { useResponsiveOverlay } from "@/features/core/ui/components/responsive-menu/surface";
import { useLogic } from "@/features/core/logic/use-logic";
import { OVERLAY_Z_INDEX } from "@/features/core/utils/overlay-stack";
import { formatSecondsToHHMMSS } from "@app/common/features/core/utils/format-time";
import { useUIContext } from "@/features/core/live/ui/context-provider";
import type { SidebarPreloadTarget } from "@/features/core/live/ui/types";
import { useSidebarPreload } from "@/features/core/live/ui/use-sidebar-preload";
import {
  VideoActionMenuLogic,
  type VideoActionMenuRequestedEvent,
} from "./video-action-menu-logic";
import { AudioLinesIcon, ClockIcon, ScrollTextIcon } from "@/features/icons/ui";

/**
 * The handlers of a menu item that opens one part of the sidebar. The menu
 * gives the focus to an item itself, so only the pointer tells the intent.
 */
function useItemPreload(target: SidebarPreloadTarget) {
  const { events } = useUIContext();
  const { onFocus: _onFocus, ...handlers } = useSidebarPreload(events, target);
  return handlers;
}

export const VideoActionMenu = ({
  takeEarlyRequests,
}: {
  takeEarlyRequests(): VideoActionMenuRequestedEvent[];
}) => {
  const { events, shadowRoot } = useUIContext();
  const { logic, state } = useLogic({
    LogicClass: VideoActionMenuLogic,
    deps: { events, takeEarlyRequests },
  });
  const { request } = state;
  const chatPreload = useItemPreload("chat");
  const notesPreload = useItemPreload("notes");
  const transcriptPreload = useItemPreload("transcript");

  const overlay = useResponsiveOverlay({
    kind: "menu",
    isOpen: request != null && request.targetElement.isConnected,
    targetRef: request?.targetElement,
    onClose: logic.close,
    placement: request?.placement,
    portalContainer: shadowRoot,
    zIndex: OVERLAY_Z_INDEX,
  });
  if (!request || !request.targetElement.isConnected) {
    return null;
  }

  return (
    <Menu {...overlay.rootProps} modal={false}>
      <MenuPopup
        anchor={request.targetElement}
        {...overlay.positionProps}
        portalProps={overlay.portalProps}
        {...overlay.popupProps}
        {...overlay.focusProps}
        {...overlay.menuPopupProps}
        aria-label="Video actions"
        className="w-max"
      >
        <MenuItem
          {...chatPreload}
          onClick={(event) => logic.ask(request, event)}
        >
          <ScrollTextIcon className="shrink-0" />
          Summarize
        </MenuItem>
        <MenuItem
          {...notesPreload}
          disabled={request.startTime == null}
          onClick={() => logic.addTimestampNote(request)}
        >
          <ClockIcon className="shrink-0" />
          Add note
          {request.startTime != null && (
            <MenuShortcut>
              {formatSecondsToHHMMSS(request.startTime)}
            </MenuShortcut>
          )}
        </MenuItem>
        {request.canShowTranscript && (
          <MenuItem
            {...transcriptPreload}
            onClick={() => logic.showTranscript(request)}
          >
            <AudioLinesIcon className="shrink-0" />
            Transcript
          </MenuItem>
        )}
      </MenuPopup>
    </Menu>
  );
};
