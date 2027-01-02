import { FACEBOOK_REEL_ELEMENTS } from "@app/common/features/social-media/utils/post-page-elements";
import type { FacebookReelSaveType } from "@app/common/features/content-tags/types";
import { parseFacebookUrl } from "@app/common/features/social-media/utils/facebook-url";
import type { SiteButtons } from "@/features/core/live/site-buttons/types";
import { isFacebookHost } from "../utils/content-script-host";

/** The person liked or saved this reel on Facebook. */
export interface FacebookReelRequest {
  url: string;
  saveType: FacebookReelSaveType;
}

const LIKE_SELECTOR = FACEBOOK_REEL_ELEMENTS.like;
const REACT_SELECTOR = FACEBOOK_REEL_ELEMENTS.react;
const MORE_OPTIONS_SELECTOR = FACEBOOK_REEL_ELEMENTS.options;

/**
 * Memex adds no button to Facebook. It listens to those of Facebook, on every
 * page, because the person can come to a reel without a new page load.
 */
export const facebookButtons: SiteButtons<FacebookReelRequest> = {
  id: "facebook",
  isSitePress: () => true,
  mount({ document, host, signal }) {
    if (!isFacebookHost(document.location)) return;
    let menuReelUrl: string | null = null;

    const handleClick = (event: MouseEvent): void => {
      if (!(event.target instanceof Element)) return;
      const reelUrl = getReelUrl(document.location.href);
      const openMenuReelUrl = menuReelUrl;
      menuReelUrl = null;
      if (!reelUrl) return;

      const moreOptions = event.target.closest(MORE_OPTIONS_SELECTOR);
      if (moreOptions) {
        if (
          moreOptions.getAttribute("aria-expanded") !== "true" &&
          isReelMenuButton(moreOptions)
        ) {
          menuReelUrl = reelUrl;
        }
        return;
      }

      const like = event.target.closest(LIKE_SELECTOR);
      if (
        like &&
        like.getAttribute("aria-pressed") !== "true" &&
        like.getAttribute("aria-disabled") !== "true" &&
        isReelLikeButton(like)
      ) {
        // The menu of the reel stays open.
        menuReelUrl = openMenuReelUrl;
        host.use({ url: reelUrl, saveType: "like" });
        return;
      }

      if (
        openMenuReelUrl === reelUrl &&
        isSaveMenuItem(event.target.closest('[role="menuitem"]'))
      ) {
        host.use({ url: reelUrl, saveType: "bookmark" });
      }
    };
    // Facebook can stop the click before it reaches the document.
    document.addEventListener("click", handleClick, { capture: true, signal });
  },
};

function getReelUrl(href: string): string | null {
  const parsed = parseFacebookUrl(href);
  return parsed?.type === "reel" && /^\d+$/.test(parsed.videoId)
    ? `https://www.facebook.com/reel/${parsed.videoId}`
    : null;
}

function* getParentsInBody(element: Element): Generator<Element> {
  const { body } = element.ownerDocument;
  for (
    let parent = element.parentElement;
    parent && parent !== body;
    parent = parent.parentElement
  ) {
    yield parent;
  }
}

function isReelLikeButton(action: Element): boolean {
  // Reel Like and React share a controls group; comment Likes do not.
  for (const parent of getParentsInBody(action)) {
    if (parent.querySelector("video")) return false;
    if (parent.querySelector(REACT_SELECTOR)) return true;
  }
  return false;
}

function isReelMenuButton(action: Element): boolean {
  for (const parent of getParentsInBody(action)) {
    if (parent.querySelector("video") && parent.querySelector(REACT_SELECTOR)) {
      return true;
    }
  }
  return false;
}

function isSaveMenuItem(menuItem: Element | null): boolean {
  if (!menuItem || menuItem.getAttribute("aria-disabled") === "true") {
    return false;
  }
  const labels = [
    menuItem.getAttribute("aria-label"),
    ...Array.from(
      menuItem.querySelectorAll("span"),
      (span) => span.textContent,
    ),
  ];
  return labels.some((label) =>
    /^Save (reel|video)$/i.test(label?.trim() ?? ""),
  );
}
