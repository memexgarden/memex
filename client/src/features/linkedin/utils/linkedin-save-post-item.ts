import { setMenuItemAddTagsPill } from "./linkedin-add-tags-pill";
import { setMenuItemIcon } from "./linkedin-menu-icons";
import {
  PRIVATE_POST_MENU_ITEM_CLASS,
  SAVE_POST_MENU_ITEM_CLASS,
  getMenuItemControl,
  getMenuItemPlacementAnchor,
  getMenuItemRow,
  getNativeSaveMenuItem,
  isMenuItemPlacedAfter,
  listenToMenuItemPresses,
  placeInjectedMenuItems,
  removeComponentMarks,
  removeInjectedMenuItems,
  setMenuItemHref,
} from "./linkedin-menu-items";
import { setMenuItemState } from "./linkedin-menu-item-state";
import { ensureOpenPostMenuItem } from "./linkedin-open-post-item";
import {
  buildPostUrl,
  getCurrentPostDetailUrn,
  getQuotedPostUrlForMenuItem,
  getTargetUrnFromEmbedMenuItem,
  type LinkedInPageDeps,
} from "./linkedin-post-urls";

export interface SavePostItemDeps extends LinkedInPageDeps {
  /** A menu shows a new item of Memex. */
  onAdded(menuItem: HTMLElement): void;
  onSave(menuItem: HTMLElement): void;
  onAddTags(pill: HTMLElement): void;
  onOpen(menuItem: HTMLElement): void;
}

interface SavePostTarget {
  targetUrn: string;
  postUrl: string;
  quotedPostUrl?: string;
}

/** For the menu of a post in the feed, which has a link to embed the post. */
export function injectSavePostMenuItem(
  deps: SavePostItemDeps,
  embedMenuItem: HTMLAnchorElement,
): void {
  const targetUrn = getTargetUrnFromEmbedMenuItem(deps, embedMenuItem);
  const parent = embedMenuItem.parentElement;
  if (!targetUrn || !parent) {
    return;
  }

  const nativeSaveMenuItem = getNativeSaveMenuItem(parent);
  if (!nativeSaveMenuItem) {
    return;
  }

  removeInjectedMenuItems(parent, PRIVATE_POST_MENU_ITEM_CLASS);

  const target: SavePostTarget = {
    targetUrn,
    postUrl: buildPostUrl(targetUrn),
    quotedPostUrl: getQuotedPostUrlForMenuItem(deps, embedMenuItem, targetUrn),
  };
  let savePostMenuItem = parent.querySelector<HTMLElement>(
    `.${SAVE_POST_MENU_ITEM_CLASS}`,
  );
  if (savePostMenuItem) {
    updateSavePostMenuItem(deps, savePostMenuItem, target);
  } else {
    savePostMenuItem = embedMenuItem.cloneNode(true) as HTMLElement;
    setUpSavePostMenuItem(deps, savePostMenuItem, target);
  }
  const openPostMenuItem = ensureOpenPostMenuItem(
    deps,
    parent,
    embedMenuItem,
    target.postUrl,
    targetUrn,
  );
  placeInjectedMenuItems(
    nativeSaveMenuItem,
    savePostMenuItem,
    openPostMenuItem,
  );
}

/** For the menu of an open post, where the address names the post. */
export function injectIntoDetailControlMenu(
  deps: SavePostItemDeps,
  menu: Element,
): void {
  const targetUrn = getCurrentPostDetailUrn(deps);
  if (!targetUrn) {
    return;
  }

  const nativeSaveMenuItem = getNativeSaveMenuItem(
    menu,
    '[role="menuitem"], [role="button"]',
  );
  if (!nativeSaveMenuItem) {
    return;
  }

  const target: SavePostTarget = {
    targetUrn,
    postUrl: buildPostUrl(targetUrn),
  };
  const placementAnchor = getMenuItemPlacementAnchor(nativeSaveMenuItem);
  const existingMenuItem = menu.querySelector<HTMLElement>(
    `.${SAVE_POST_MENU_ITEM_CLASS}`,
  );
  if (existingMenuItem) {
    const placementItem = getMenuItemPlacementAnchor(existingMenuItem);
    const isCurrentTarget =
      existingMenuItem.dataset.linkedinPostUrn === targetUrn;
    if (
      isCurrentTarget &&
      isMenuItemPlacedAfter(placementAnchor, placementItem)
    ) {
      return;
    }

    if (!isCurrentTarget) {
      updateSavePostMenuItem(deps, existingMenuItem, target);
    }

    placeInjectedMenuItems(placementAnchor, placementItem, undefined);
    return;
  }

  const clonedRow = (
    getMenuItemRow(nativeSaveMenuItem) ?? nativeSaveMenuItem
  ).cloneNode(true) as HTMLElement;
  setUpSavePostMenuItem(
    deps,
    getMenuItemControl(clonedRow) ?? clonedRow,
    target,
  );
  placeInjectedMenuItems(placementAnchor, clonedRow, undefined);
}

function setUpSavePostMenuItem(
  deps: SavePostItemDeps,
  menuItem: HTMLElement,
  target: SavePostTarget,
): void {
  menuItem.classList.add(SAVE_POST_MENU_ITEM_CLASS);
  setTarget(menuItem, target);
  menuItem.removeAttribute("target");
  menuItem.removeAttribute("rel");
  removeComponentMarks(menuItem);
  setMenuItemState(deps, menuItem, "pristine");
  setMenuItemAddTagsPill(deps, menuItem, target.postUrl, deps.onAddTags);
  listenToMenuItemPresses(menuItem, deps.onSave);
  deps.onAdded(menuItem);
}

/** LinkedIn can show the same menu again, also for another post. */
function updateSavePostMenuItem(
  deps: SavePostItemDeps,
  menuItem: HTMLElement,
  target: SavePostTarget,
): void {
  const isOtherPost = menuItem.dataset.linkedinPostUrn !== target.targetUrn;
  setTarget(menuItem, target);
  const { loadState } = menuItem.dataset;
  if (isOtherPost || (loadState !== "success" && loadState !== "running")) {
    setMenuItemState(deps, menuItem, "pristine");
  } else if (loadState === "success") {
    setMenuItemIcon(deps, menuItem, "check");
  }
  setMenuItemAddTagsPill(deps, menuItem, target.postUrl, deps.onAddTags);
}

function setTarget(
  menuItem: HTMLElement,
  { targetUrn, postUrl, quotedPostUrl }: SavePostTarget,
): void {
  setMenuItemHref(menuItem, postUrl);
  menuItem.dataset.linkedinPostUrn = targetUrn;
  menuItem.dataset.linkedinPostUrl = postUrl;
  if (quotedPostUrl) {
    menuItem.dataset.linkedinQuotedPostUrl = quotedPostUrl;
  } else {
    delete menuItem.dataset.linkedinQuotedPostUrl;
  }
}
