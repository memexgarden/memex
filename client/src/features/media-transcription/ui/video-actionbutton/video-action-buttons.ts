import { followButtonIntent } from "@/features/core/live/site-buttons/follow-button-intent";
import { showPressWait } from "@/features/core/live/site-buttons/show-press-wait";
import type {
  SiteButtons,
  SiteButtonsPage,
  SitePressState,
} from "@/features/core/live/site-buttons/types";
import { ICON_EXT_PATH_REGISTRY } from "@/features/icons/utils/constants";
import {
  bringsSocialPageVideo,
  findRedditPlayers,
  findSocialPageVideos,
  isSocialVideoPostUrl,
  resolveSocialPostUrlForVideo,
  type SocialPageVideo,
} from "@/features/social-media/utils/social-post-video";
import {
  VIDEO_OVERLAY_CLASS,
  VIDEO_OVERLAY_SIZE_PX,
  createVideoOverlay,
  isVideoOverlayShown,
  setVideoOverlayShown,
} from "./video-overlay-button";

/** The person wants the menu of a video. */
export interface VideoActionRequest {
  /** The menu opens at this element. */
  targetElement: HTMLElement;
  video: HTMLVideoElement;
  startTime: number | null;
  /** Null when the page does not tell the post of the video. */
  postUrl: string | null;
}

type VideoPage = SiteButtonsPage<VideoActionRequest>;

interface VideoButton extends SocialPageVideo {
  followVideo(): void;
  /** The keyboard skips a video whose post we cannot find. */
  updateReach(): void;
  remove(): void;
}

const VIDEO_OVERLAY_INSET_PX = 10;
const LATE_SCAN_DELAY_MS = 2000;
const IN_PAGE_UI_HOST_ID = "memex-in-page-ui-host";
const ADDED_AND_REMOVED = { childList: true, subtree: true };

/**
 * A Memex button in the top-right corner of post videos on social sites (other
 * than X, which has its own button in the player controls).
 */
export const videoActionButtons: SiteButtons<VideoActionRequest> = {
  id: "video",
  mount(page) {
    const { document, signal } = page;
    for (const overlay of document.querySelectorAll(
      `.${VIDEO_OVERLAY_CLASS}`,
    )) {
      overlay.remove();
    }
    // After an update of the extension, nothing can read the address.
    const iconUrl = chrome.runtime.getURL(
      ICON_EXT_PATH_REGISTRY.memexLogoSolid ?? "",
    );
    if (document.body) {
      followVideos(page, iconUrl);
      return;
    }
    document.addEventListener(
      "DOMContentLoaded",
      () => followVideos(page, iconUrl),
      { once: true, signal },
    );
  },
};

/** Looks for videos again only after the page or its address changed. */
function followVideos(page: VideoPage, iconUrl: string): void {
  const { document, signal } = page;
  const buttons = new Map<HTMLVideoElement, VideoButton>();
  let scannedUrl = "";
  let isPostPage = false;
  let hasUnreadyPlayer = false;
  let frame: number | null = null;
  let lateScan: ReturnType<typeof setTimeout> | null = null;

  const scan = () => {
    scannedUrl = window.location.href;
    isPostPage = isSocialVideoPostUrl(scannedUrl);
    hasUnreadyPlayer = false;
    for (const [video, button] of buttons) {
      if (isPostPage && isOnPage(button)) continue;
      button.remove();
      buttons.delete(video);
    }
    if (!isPostPage) return;
    for (const pageVideo of findSocialPageVideos(document)) {
      if (buttons.has(pageVideo.video)) continue;
      buttons.set(pageVideo.video, addVideoButton(page, pageVideo, iconUrl));
    }
    for (const button of buttons.values()) button.updateReach();
    for (const { shadowRoot } of findRedditPlayers(document)) {
      // The changes in the document do not include those in a player.
      if (shadowRoot) observer.observe(shadowRoot, ADDED_AND_REMOVED);
      else hasUnreadyPlayer = true;
    }
    // Our own buttons are not a change of the page.
    observer.takeRecords();
    // Nothing tells when a player gets its shadow root.
    if (hasUnreadyPlayer) scanLate();
  };
  const scanSoon = () => {
    frame ??= requestAnimationFrame(() => {
      frame = null;
      scan();
    });
  };
  const scanLate = () => {
    lateScan ??= setTimeout(() => {
      lateScan = null;
      const isNewAddress = window.location.href !== scannedUrl;
      if (isNewAddress || hasUnreadyPlayer || buttons.size > 0) scanSoon();
    }, LATE_SCAN_DELAY_MS);
  };
  const observer = new MutationObserver((mutations) => {
    const hasNewVideo = () =>
      mutations.some(({ addedNodes }) =>
        Array.from(addedNodes).some(bringsSocialPageVideo),
      );
    if (
      window.location.href !== scannedUrl ||
      Array.from(buttons.values()).some((button) => !isOnPage(button)) ||
      (isPostPage && hasNewVideo())
    ) {
      scanSoon();
    } else {
      // The post of a video can show later than the video, and the address can
      // change after the page.
      scanLate();
    }
  });
  const followShownVideos = () => {
    for (const button of buttons.values()) button.followVideo();
  };

  observer.observe(document.body, ADDED_AND_REMOVED);
  // Not each browser has it. The others see a new address at the next change.
  window.navigation?.addEventListener("currententrychange", scanSoon, {
    signal,
  });
  window.addEventListener("popstate", scanSoon, { signal });
  window.addEventListener("scroll", followShownVideos, {
    passive: true,
    capture: true,
    signal,
  });
  window.addEventListener("resize", followShownVideos, {
    passive: true,
    signal,
  });
  signal.addEventListener(
    "abort",
    () => {
      observer.disconnect();
      if (frame !== null) cancelAnimationFrame(frame);
      if (lateScan !== null) clearTimeout(lateScan);
      for (const button of buttons.values()) button.remove();
      buttons.clear();
    },
    { once: true },
  );
  scan();
}

const isOnPage = ({ anchor, video }: SocialPageVideo): boolean =>
  anchor.isConnected && video.isConnected;

function addVideoButton(
  { document, host }: VideoPage,
  { anchor, video }: SocialPageVideo,
  iconUrl: string,
): VideoButton {
  const removal = new AbortController();
  const { signal } = removal;
  const { overlay, button } = createVideoOverlay(document, iconUrl);
  const trigger = findHoverTrigger(anchor);
  /** The app loads for a press, and its menu needs the button to stay. */
  let isWaiting = false;
  let hasLeft = false;

  const readPostUrl = () =>
    resolveSocialPostUrlForVideo({ anchor, pageUrl: window.location.href });
  const readRequest = (): VideoActionRequest => {
    const { currentTime } = video;
    return {
      targetElement: overlay,
      video,
      startTime: Number.isFinite(currentTime) ? currentTime : null,
      postUrl: readPostUrl(),
    };
  };
  const hasKeyboardFocus = () =>
    overlay.shadowRoot?.activeElement?.matches(":focus-visible") === true;
  const place = () => placeOverlay(overlay, anchor);
  const show = () => {
    hasLeft = false;
    // Only offer actions for videos that belong to a post we can find.
    if (readPostUrl()) place();
  };
  const showOnFocus = () => {
    if (!hasKeyboardFocus() || !readPostUrl()) return;
    show();
    if (!isVideoOverlayShown(overlay)) {
      anchor.scrollIntoView({ block: "nearest" });
      show();
    }
  };
  const hide = (event: MouseEvent | FocusEvent) => {
    if (event.type === "mouseout" && hasKeyboardFocus()) return;
    const { relatedTarget } = event;
    if (
      relatedTarget instanceof Node &&
      ((event.type === "mouseout" && trigger.contains(relatedTarget)) ||
        overlay.contains(relatedTarget))
    ) {
      return;
    }
    // Keep the button while the pointer moves into the action menu,
    // which is anchored to it.
    if (
      relatedTarget instanceof Element &&
      relatedTarget.closest(`#${IN_PAGE_UI_HOST_ID}`)
    ) {
      return;
    }
    hasLeft = true;
    if (!isWaiting) setVideoOverlayShown(overlay, false);
  };

  // One object for all presses, so the presses of a wait count as one.
  const request = readRequest();
  const showWait = showPressWait(button);
  const showPress = (state: SitePressState) => {
    isWaiting = state === "running";
    showWait(state);
    if (!isWaiting && hasLeft) setVideoOverlayShown(overlay, false);
  };
  const press = (event: MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    if (isWaiting) return;
    host.use(Object.assign(request, readRequest()), showPress);
  };

  trigger.addEventListener("mouseover", show, { signal });
  trigger.addEventListener("mouseout", hide, { signal });
  overlay.addEventListener("mouseout", hide, { signal });
  overlay.addEventListener("focusin", showOnFocus, { signal });
  overlay.addEventListener("focusout", hide, { signal });
  overlay.addEventListener("click", press, { signal });
  followButtonIntent(overlay, host, signal);
  document.body.append(overlay);

  return {
    anchor,
    video,
    followVideo: () => {
      if (isWaiting || isVideoOverlayShown(overlay) || hasKeyboardFocus()) {
        place();
      }
    },
    updateReach: () => {
      button.tabIndex = readPostUrl() === null ? -1 : 0;
    },
    remove: () => {
      removal.abort();
      overlay.remove();
    },
  };
}

/**
 * Sites often layer controls above the video, so listen for hover on the
 * nearest positioned container around it.
 */
function findHoverTrigger(anchor: HTMLElement): HTMLElement {
  let trigger = anchor;
  let current = anchor.parentElement;
  for (let i = 0; i < 5 && current; i++) {
    if (window.getComputedStyle(current).position !== "static") {
      trigger = current;
    }
    current = current.parentElement;
  }
  return trigger;
}

/** Shows the button on its video, or hides it while the video is not seen. */
function placeOverlay(overlay: HTMLElement, anchor: HTMLElement): void {
  const rect = anchor.getBoundingClientRect();
  if (
    rect.width === 0 ||
    rect.height === 0 ||
    rect.bottom < 0 ||
    rect.top > window.innerHeight ||
    rect.right < 0 ||
    rect.left > window.innerWidth
  ) {
    setVideoOverlayShown(overlay, false);
    return;
  }
  setVideoOverlayShown(overlay, true);
  overlay.style.top = `${rect.top + VIDEO_OVERLAY_INSET_PX}px`;
  overlay.style.left = `${
    rect.right - VIDEO_OVERLAY_SIZE_PX - VIDEO_OVERLAY_INSET_PX
  }px`;
}
