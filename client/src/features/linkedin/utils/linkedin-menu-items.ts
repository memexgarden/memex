import { LINKEDIN_POST_ELEMENTS } from "@app/common/features/social-media/utils/post-page-elements";
export const SAVE_POST_MENU_ITEM_CLASS = "memex-linkedin-save-post-menu-item";
export const OPEN_POST_MENU_ITEM_CLASS = "memex-linkedin-open-post-menu-item";
export const PRIVATE_POST_MENU_ITEM_CLASS =
  "memex-linkedin-private-post-menu-item";

export function getMenuItemRow(menuItem: HTMLElement): HTMLElement | undefined {
  const row = menuItem.closest<HTMLElement>(".feed-shared-control-menu__item");
  return row ?? undefined;
}

export function getMenuItemControl(row: HTMLElement): HTMLElement | undefined {
  if (row.matches('[role="menuitem"], [role="button"]')) {
    return row;
  }

  return (
    row.querySelector<HTMLElement>('[role="menuitem"], [role="button"]') ??
    undefined
  );
}

export function getMenuItemPlacementAnchor(menuItem: HTMLElement): HTMLElement {
  return getMenuItemRow(menuItem) ?? menuItem;
}

export function isMenuItemPlacedAfter(
  anchor: HTMLElement,
  menuItem: HTMLElement,
): boolean {
  return anchor.nextElementSibling === menuItem;
}

export function removeInjectedMenuItems(
  parent: ParentNode,
  className: string,
): void {
  for (const menuItem of parent.querySelectorAll<HTMLElement>(
    `.${className}`,
  )) {
    const menuItemRow = getMenuItemRow(menuItem);
    const elementToRemove = menuItemRow ?? menuItem;
    elementToRemove.remove();
  }
}

export function getNativeSaveMenuItem(
  parent: Element,
  selector = LINKEDIN_POST_ELEMENTS.item,
): HTMLElement | null {
  for (const menuItem of parent.querySelectorAll<HTMLElement>(selector)) {
    if (
      menuItem.classList.contains(SAVE_POST_MENU_ITEM_CLASS) ||
      menuItem.classList.contains(OPEN_POST_MENU_ITEM_CLASS) ||
      menuItem.classList.contains(PRIVATE_POST_MENU_ITEM_CLASS)
    ) {
      continue;
    }

    if (getMenuItemPrimaryLabel(menuItem) === "Save") {
      return menuItem;
    }
  }

  return null;
}

function getMenuItemPrimaryLabel(menuItem: Element): string {
  const label = getMenuItemLabelElement(menuItem);
  const labelText =
    label?.textContent ??
    menuItem.getAttribute("aria-label") ??
    menuItem.textContent ??
    "";

  return labelText.replace(/\s+/g, " ").trim();
}

export function getMenuItemLabelElement(menuItem: Element): HTMLElement | null {
  return (
    Array.from(
      menuItem.querySelectorAll<HTMLElement>(
        "h5.feed-shared-control-menu__headline, p",
      ),
    ).find((element) => element.textContent?.trim()) ?? null
  );
}

export function placeInjectedMenuItems(
  nativeSaveMenuItem: HTMLElement,
  savePostMenuItem: HTMLElement,
  openPostMenuItem: HTMLElement | undefined,
): void {
  nativeSaveMenuItem.insertAdjacentElement("afterend", savePostMenuItem);
  if (openPostMenuItem) {
    savePostMenuItem.insertAdjacentElement("afterend", openPostMenuItem);
  }
}

export function setMenuItemHref(menuItem: HTMLElement, postUrl: string): void {
  if (menuItem instanceof HTMLAnchorElement) {
    menuItem.href = postUrl;
  }
}

export function setMenuItemLabel(
  menuItem: HTMLElement,
  labelText: string,
): void {
  const label = getMenuItemLabelElement(menuItem);
  if (label) {
    label.textContent = labelText;
    return;
  }

  menuItem.textContent = labelText;
}

/** These belong to one item of LinkedIn only, so a copy must not have them. */
export function removeComponentMarks(menuItem: HTMLElement): void {
  menuItem.removeAttribute("componentkey");
  for (const element of menuItem.querySelectorAll("[componentkey]")) {
    element.removeAttribute("componentkey");
  }
  for (const element of menuItem.querySelectorAll("#embed-small")) {
    element.removeAttribute("id");
  }
}

/** LinkedIn must not see the press, because it did not add the item. */
export function listenToMenuItemPresses(
  menuItem: HTMLElement,
  onPress: (menuItem: HTMLElement) => void,
): void {
  const press = (event: Event): void => {
    event.preventDefault();
    event.stopPropagation();
    onPress(menuItem);
  };
  menuItem.addEventListener("click", press);
  menuItem.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") press(event);
  });
}
