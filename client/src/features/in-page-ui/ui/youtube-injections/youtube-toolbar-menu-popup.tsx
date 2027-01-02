import {
  Menu,
  MenuItem,
  MenuPopup,
} from "@/features/core/ui/components/responsive-menu";
import { useResponsiveOverlay } from "@/features/core/ui/components/responsive-menu/surface";
import type { YouTubeInjectionLogic } from "./youtube-injection-logic";
import type { YouTubeInjectionViewLogic } from "./youtube-injection-view-logic";

/** The open menu of the bar. It loads with the first use of its button. */
export function YoutubeToolbarMenuPopup({
  anchor,
  logic,
  viewLogic,
  portalContainer,
}: {
  anchor: HTMLButtonElement;
  logic: YouTubeInjectionLogic;
  viewLogic: YouTubeInjectionViewLogic;
  portalContainer: ShadowRoot | undefined;
}) {
  const overlay = useResponsiveOverlay({
    kind: "menu",
    isOpen: true,
    onClose: viewLogic.closeToolbarMenu,
    targetRef: anchor,
    placement: "bottom-end",
    offset: 4,
    portalContainer,
    documentSurface: "injected",
  });
  return (
    <Menu {...overlay.rootProps} modal={false}>
      <MenuPopup
        anchor={anchor}
        {...overlay.positionProps}
        portalProps={overlay.portalProps}
        {...overlay.popupProps}
        {...overlay.focusProps}
        {...overlay.menuPopupProps}
        aria-label="Toolbar settings"
        className="w-max"
      >
        <MenuItem
          onClick={() => {
            viewLogic.closeToolbarMenu();
            logic.hideToolbar();
          }}
        >
          Hide toolbar
        </MenuItem>
        <MenuItem
          onClick={() => {
            viewLogic.closeToolbarMenu();
            void logic.disableToolbar();
          }}
        >
          Disable toolbar
        </MenuItem>
      </MenuPopup>
    </Menu>
  );
}
