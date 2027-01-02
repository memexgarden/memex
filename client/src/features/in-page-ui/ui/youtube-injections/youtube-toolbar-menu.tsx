import { Button } from "@/features/core/ui/coss/button";
import { Spinner } from "@/features/core/ui/coss/spinner";
import { EllipsisIcon } from "@/features/icons/ui";
import type { YouTubeInjectionLogic } from "./youtube-injection-logic";
import type { YouTubeInjectionViewLogic } from "./youtube-injection-view-logic";
import type { LoadedToolbarMenuPopup } from "./youtube-lazy-parts";

export function YoutubeToolbarMenu({
  anchor,
  Popup,
  isMobileInjection,
  logic,
  viewLogic,
  portalContainer,
}: {
  anchor: HTMLButtonElement | null;
  /** Null until its code is there. An open menu then shows as soon as it comes. */
  Popup: LoadedToolbarMenuPopup | null;
  isMobileInjection: boolean;
  logic: YouTubeInjectionLogic;
  viewLogic: YouTubeInjectionViewLogic;
  portalContainer: ShadowRoot | undefined;
}) {
  const isWaiting = anchor != null && Popup == null;
  return (
    <>
      <Button
        variant="ghost"
        size={isMobileInjection ? "icon-xl" : "icon-sm"}
        className={isMobileInjection ? "me-2" : undefined}
        aria-label="Toolbar settings"
        aria-haspopup="menu"
        aria-expanded={anchor != null && Popup != null}
        aria-busy={isWaiting}
        onPointerEnter={viewLogic.preloadToolbarMenu}
        onPointerDown={viewLogic.preloadToolbarMenu}
        onFocus={viewLogic.preloadToolbarMenu}
        onBlur={isWaiting ? viewLogic.closeToolbarMenu : undefined}
        onKeyDown={(event) => {
          if (isWaiting && event.key === "Escape") viewLogic.closeToolbarMenu();
        }}
        onClick={(event) =>
          anchor
            ? viewLogic.closeToolbarMenu()
            : viewLogic.openToolbarMenu(event.currentTarget)
        }
      >
        {isWaiting ? <Spinner /> : <EllipsisIcon />}
      </Button>
      {anchor && Popup && (
        <Popup
          anchor={anchor}
          logic={logic}
          viewLogic={viewLogic}
          portalContainer={portalContainer}
        />
      )}
    </>
  );
}
