import { setMenuItemIcon } from "./linkedin-menu-icons";
import { setMenuItemLabel } from "./linkedin-menu-items";
import type { LinkedInPageDeps } from "./linkedin-post-urls";

const SAVE_POST_LABEL = "Save to Memex";

const SAVING_POST_LABEL = "Saving...";
const SAVED_POST_LABEL = "Saved to Memex";
const SAVE_ERROR_LABEL = "Error saving";

export function setMenuItemState(
  deps: LinkedInPageDeps,
  menuItem: HTMLElement,
  state: "pristine" | "running" | "success" | "error",
): void {
  menuItem.dataset.loadState = state;
  menuItem.removeAttribute("aria-busy");
  menuItem.removeAttribute("aria-disabled");
  menuItem.style.pointerEvents = "";

  if (state === "running") {
    menuItem.setAttribute("aria-busy", "true");
    setMenuItemIcon(deps, menuItem);
    setMenuItemLabel(menuItem, SAVING_POST_LABEL);
    return;
  }

  if (state === "success") {
    menuItem.setAttribute("aria-disabled", "true");
    setMenuItemIcon(deps, menuItem, "check");
    setMenuItemLabel(menuItem, SAVED_POST_LABEL);
    return;
  }

  if (state === "error") {
    setMenuItemIcon(deps, menuItem);
    setMenuItemLabel(menuItem, SAVE_ERROR_LABEL);
    return;
  }

  setMenuItemIcon(deps, menuItem);
  setMenuItemLabel(menuItem, SAVE_POST_LABEL);
}
