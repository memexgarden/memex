import { setMenuItemIcon } from "./linkedin-menu-icons";
import {
  OPEN_POST_MENU_ITEM_CLASS,
  listenToMenuItemPresses,
  removeComponentMarks,
  setMenuItemHref,
  setMenuItemLabel,
} from "./linkedin-menu-items";
import type { LinkedInPageDeps } from "./linkedin-post-urls";

const OPEN_POST_LABEL = "Open Post in new Tab";

export function ensureOpenPostMenuItem(
  deps: LinkedInPageDeps & { onOpen(menuItem: HTMLElement): void },
  parent: Element,
  embedMenuItem: HTMLElement,
  postUrl: string,
  targetUrn: string,
): HTMLElement {
  const existingMenuItem = parent.querySelector<HTMLElement>(
    `.${OPEN_POST_MENU_ITEM_CLASS}`,
  );
  if (existingMenuItem) {
    updateOpenPostMenuItem(deps, existingMenuItem, postUrl, targetUrn);
    return existingMenuItem;
  }

  const openPostMenuItem = embedMenuItem.cloneNode(true) as HTMLElement;
  openPostMenuItem.classList.add(OPEN_POST_MENU_ITEM_CLASS);
  removeComponentMarks(openPostMenuItem);
  updateOpenPostMenuItem(deps, openPostMenuItem, postUrl, targetUrn);
  listenToMenuItemPresses(openPostMenuItem, deps.onOpen);

  return openPostMenuItem;
}

function updateOpenPostMenuItem(
  deps: LinkedInPageDeps,
  menuItem: HTMLElement,
  postUrl: string,
  targetUrn: string,
): void {
  setMenuItemHref(menuItem, postUrl);
  if (menuItem instanceof HTMLAnchorElement) {
    menuItem.target = "_blank";
    menuItem.rel = "noopener noreferrer";
  }
  menuItem.dataset.linkedinPostUrn = targetUrn;
  menuItem.dataset.linkedinPostUrl = postUrl;
  setMenuItemIcon(deps, menuItem, "open");
  setMenuItemLabel(menuItem, OPEN_POST_LABEL);
}
