import { INSTAGRAM_POST_ELEMENTS } from "@app/common/features/social-media/utils/post-page-elements";
import type {
  SiteButtons,
  SiteButtonsPage,
} from "@/features/core/live/site-buttons/types";
import type { InstagramSaveType } from "@app/common/features/content-tags/types";
import {
  parseInstagramContentUrl,
  type ParsedInstagramUrl,
} from "@app/common/features/social-media/utils/instagram-url";

/** The person pressed a button of Instagram on this post. */
export interface InstagramSaveRequest {
  saveType: InstagramSaveType;
  url: string;
}

const ACTION_LABEL_TO_SAVE_TYPE: Record<string, InstagramSaveType> = {
  like: "like",
  repost: "repost",
  share: "share",
  save: "save",
};

const POST_LINK_SELECTOR = INSTAGRAM_POST_ELEMENTS.link;

/** Follows the buttons that Instagram has itself, and adds none. */
export const instagramButtons: SiteButtons<InstagramSaveRequest> = {
  id: "instagram",
  isSitePress: () => true,
  mount({ document, host, signal }: SiteButtonsPage<InstagramSaveRequest>) {
    document.addEventListener(
      "click",
      ({ target }) => {
        const request = readSaveRequest(target, document);
        if (request) host.use(request);
      },
      // Instagram can stop the click before it reaches the document.
      { capture: true, passive: true, signal },
    );
  },
};

function readSaveRequest(
  target: EventTarget | null,
  document: Document,
): InstagramSaveRequest | null {
  if (!(target instanceof Element)) return null;
  const actionElement = findActionElement(target, document);
  const saveType = actionElement && getSaveType(actionElement);
  if (!saveType) return null;
  const url = findPostUrl(actionElement);
  return url ? { saveType, url } : null;
}

function findActionElement(
  target: Element,
  document: Document,
): Element | null {
  const button = target.closest('button, [role="button"]');
  if (button) return findActionInButton(button);
  for (
    let current: Element | null = target;
    current && current !== document.body;
    current = current.parentElement
  ) {
    if (getSaveType(current)) return current;
    if (hasOwnActionLabel(current)) return null;
  }
  return null;
}

function findActionInButton(button: Element): Element | null {
  if (getSaveType(button)) return button;
  const labeled = button.querySelectorAll("svg[aria-label], [aria-label]");
  return [...labeled].find((element) => getSaveType(element)) ?? null;
}

const isSvg = (element: Element): boolean =>
  element.tagName.toLowerCase() === "svg";

const hasOwnActionLabel = (element: Element): boolean =>
  element.hasAttribute("aria-label") ||
  (isSvg(element) && element.querySelector("title") != null);

function getSaveType(element: Element): InstagramSaveType | null {
  const title = isSvg(element)
    ? element.querySelector("title")?.textContent
    : undefined;
  const label = element.getAttribute("aria-label") ?? title ?? "";
  return ACTION_LABEL_TO_SAVE_TYPE[label.trim().toLowerCase()] ?? null;
}

function findPostUrl(actionElement: Element): string | null {
  const container = actionElement.closest('article, [role="dialog"]');
  const links =
    container?.querySelectorAll<HTMLAnchorElement>(POST_LINK_SELECTOR) ?? [];
  for (const { href } of links) {
    const url = getPostUrl(href);
    if (url) return url;
  }
  return getPostUrl(window.location.href);
}

function getPostUrl(url: string): string | null {
  const parsed = parseInstagramContentUrl(url);
  return parsed?.type === "post" ? buildPostUrl(parsed) : null;
}

const buildPostUrl = ({
  kind,
  shortcode,
}: Extract<ParsedInstagramUrl, { type: "post" }>): string =>
  `https://www.instagram.com/${kind === "reel" ? "reel" : "p"}/${shortcode}/`;
