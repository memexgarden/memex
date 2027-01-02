import { TIKTOK_VIDEO_ELEMENTS } from "@app/common/features/social-media/utils/post-page-elements";
import type { TikTokSaveType } from "@app/common/features/content-tags/types";
import {
  getTikTokProfileHandleFromUrl,
  getTikTokVideoIdFromUrl,
} from "@app/common/features/social-media/utils/tiktok-url";
import { followButtonIntent } from "@/features/core/live/site-buttons/follow-button-intent";
import type {
  SiteButtons,
  SiteButtonsPage,
  SitePressState,
} from "@/features/core/live/site-buttons/types";
import { ICON_EXT_PATH_REGISTRY } from "@/features/icons/utils/constants";
import { isTikTokHost } from "../utils/content-script-host";

/** The video is null when the page did not tell its address. */
export type TikTokSaveRequest =
  | { source: "feed"; videoUrl: string | null; saveType: TikTokSaveType }
  | { source: "menu"; videoUrl: string | null };

const TIKTOK_ORIGIN = "https://www.tiktok.com";
const MENU_SELECTOR = "div.TUXPopover-content.context-menu.TUXMenu";
const POPOVER_SELECTOR = ".TUXPopover-popover";
const MENU_ITEM_CLASS = "memex-tiktok-save-menu-item";
const VIDEO_LINK_SELECTOR = 'a.link-a11y-focus[href*="/video/"]';
const FEED_ACTION_SELECTOR = TIKTOK_VIDEO_ELEMENTS.action;
const FEED_CARD_SELECTOR = TIKTOK_VIDEO_ELEMENTS.card;

type MenuItemState = "pristine" | SitePressState;

const LABELS: Record<MenuItemState, string> = {
  pristine: "Save to Memex",
  running: "Saving...",
  done: "Saved to Memex",
  failed: "Error",
};

const readIconUrls = () => {
  const { runtime } = chrome;
  return {
    pristine: runtime.getURL(ICON_EXT_PATH_REGISTRY.memexLogo ?? ""),
    done: runtime.getURL("/public/files/icons/check.svg"),
    failed: runtime.getURL("/public/files/icons/alertRound.svg"),
  };
};

interface TikTokPage extends SiteButtonsPage<TikTokSaveRequest> {
  iconUrls: ReturnType<typeof readIconUrls>;
}

/** The item in the menu of a video, and the clicks on Like and Favorite. */
export const tiktokButtons: SiteButtons<TikTokSaveRequest> = {
  id: "tiktok",
  isSitePress: ({ source }) => source === "feed",
  mount(buttonsPage) {
    if (!isTikTokHost(window.location)) return;
    // After an update of the extension, nothing can read the addresses.
    const page = { ...buttonsPage, iconUrls: readIconUrls() };
    const { document, host, signal } = page;
    removeMenuItems(document);
    document.addEventListener(
      "click",
      ({ target }) => {
        const request = readFeedSave(target);
        if (request) host.use(request);
      },
      // TikTok can stop the click before it reaches the document.
      { capture: true, passive: true, signal },
    );
    if (document.body) {
      followMenus(page);
      return;
    }
    document.addEventListener("DOMContentLoaded", () => followMenus(page), {
      once: true,
      signal,
    });
  },
};

function removeMenuItems(document: Document): void {
  for (const item of document.querySelectorAll(`.${MENU_ITEM_CLASS}`)) {
    item.remove();
  }
}

// ---- The feed

/** Null when this click does not like a video or add it to the favorites. */
function readFeedSave(target: EventTarget | null): TikTokSaveRequest | null {
  if (!(target instanceof Element)) return null;
  const action = target.closest(FEED_ACTION_SELECTOR);
  const card = action?.closest(FEED_CARD_SELECTOR);
  if (!action || !card || action.getAttribute("aria-pressed") === "true") {
    return null;
  }
  const isLike = action.getAttribute("data-e2e") === "like-icon";
  if (
    !isLike &&
    !/^Add to Favou?rites\b/i.test(action.getAttribute("aria-label") ?? "")
  ) {
    return null;
  }
  return {
    source: "feed",
    videoUrl: readCardVideoUrl(card),
    saveType: isLike ? "like" : "bookmark",
  };
}

function readCardVideoUrl(card: Element): string | null {
  const videoId = card
    .querySelector("[data-more-menu-item-id]")
    ?.getAttribute("data-more-menu-item-id");
  const authorHref = card
    .querySelector('a[data-e2e="video-author-avatar"]')
    ?.getAttribute("href");
  const author = authorHref && getTikTokProfileHandleFromUrl(authorHref);
  return videoId && /^\d+$/.test(videoId) && author
    ? `${TIKTOK_ORIGIN}/@${author}/video/${videoId}`
    : null;
}

// ---- The menu of a video

function followMenus(page: TikTokPage): void {
  const { document, signal } = page;
  for (const menu of document.querySelectorAll<HTMLElement>(MENU_SELECTOR)) {
    addMenuItem(page, menu);
  }
  // It looks only at what the page adds, before the browser paints it.
  const observer = new MutationObserver((mutations) => {
    for (const { addedNodes } of mutations) {
      for (const node of addedNodes) {
        if (!(node instanceof HTMLElement)) continue;
        if (node.matches(MENU_SELECTOR)) addMenuItem(page, node);
        if (!node.firstElementChild) continue;
        for (const menu of node.querySelectorAll<HTMLElement>(MENU_SELECTOR)) {
          addMenuItem(page, menu);
        }
      }
    }
  });
  observer.observe(document.body, { childList: true, subtree: true });
  signal.addEventListener(
    "abort",
    () => {
      observer.disconnect();
      removeMenuItems(document);
    },
    { once: true },
  );
}

function addMenuItem(page: TikTokPage, menu: HTMLElement): void {
  if (menu.querySelector(`.${MENU_ITEM_CLASS}`)) return;
  const { document, host, signal } = page;
  const item = document.createElement("div");
  item.className = `TUXMenuItem ${MENU_ITEM_CLASS}`;
  item.setAttribute("role", "menuitem");
  item.tabIndex = 0;
  item.style.cursor = "pointer";

  const iconContainer = document.createElement("div");
  iconContainer.className = "TUXMenuItem-leadingIcon";
  const icon = document.createElement("img");
  icon.className = "memex-tiktok-save-icon";
  icon.alt = "";
  icon.width = 20;
  icon.style.objectFit = "contain";
  const spinner = createSpinner(document);
  iconContainer.append(icon, spinner);

  const label = document.createElement("span");
  label.className =
    "TUXText TUXText--tiktok-sans TUXText--weight-medium TUXText--truncate TUXMenuItem-label";
  item.append(iconContainer, label);

  let current: MenuItemState = "pristine";
  const show = (state: MenuItemState): void => {
    current = state;
    const isRunning = state === "running";
    const isLocked = isRunning || state === "done";
    if (isRunning) item.setAttribute("aria-busy", "true");
    else item.removeAttribute("aria-busy");
    if (isLocked) item.setAttribute("aria-disabled", "true");
    else item.removeAttribute("aria-disabled");
    item.style.pointerEvents = isLocked ? "none" : "";
    icon.style.display = isRunning ? "none" : "block";
    spinner.style.display = isRunning ? "block" : "none";
    if (state !== "running") icon.src = page.iconUrls[state];
    label.textContent = LABELS[state];
  };
  const press = (): void => {
    if (current === "running") return;
    const videoUrl = readMenuVideoUrl(item);
    if (!videoUrl) {
      show("failed");
      // The app reports it. The menu stays open and shows it.
      host.use({ source: "menu", videoUrl });
      return;
    }
    host.use({ source: "menu", videoUrl }, (state) => {
      // The person can open the menu again before the app is there.
      if (state === "running" && current !== "running") closeMenu(item);
      show(state);
    });
  };
  item.addEventListener("click", press, { signal });
  item.addEventListener(
    "keydown",
    (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      press();
    },
    { signal },
  );
  followButtonIntent(item, host, signal);
  show("pristine");
  menu.append(item);
}

/** TikTok's page has no Memex tokens, so it uses the colours of the system. */
function createSpinner(document: Document): HTMLElement {
  const spinner = document.createElement("span");
  spinner.className = "memex-tiktok-save-spinner";
  spinner.setAttribute("aria-hidden", "true");
  Object.assign(spinner.style, {
    width: "20px",
    height: "20px",
    boxSizing: "border-box",
    border: "2px solid",
    borderColor: "GrayText",
    borderBottomColor: "CanvasText",
    borderRadius: "50%",
    animation: "memex-tiktok-save-spin 0.8s linear infinite",
  });
  return spinner;
}

function closeMenu(item: HTMLElement): void {
  (item.closest(POPOVER_SELECTOR) ?? item.closest(MENU_SELECTOR))?.remove();
}

/** The link of this menu, or else the video that the page shows. */
function readMenuVideoUrl(item: HTMLElement): string | null {
  const link =
    item.parentElement?.querySelector<HTMLAnchorElement>(VIDEO_LINK_SELECTOR);
  if (link) {
    return new URL(
      link.getAttribute("href") ?? link.href,
      TIKTOK_ORIGIN,
    ).toString();
  }
  const { href } = window.location;
  return getTikTokVideoIdFromUrl(href) ? href : null;
}
