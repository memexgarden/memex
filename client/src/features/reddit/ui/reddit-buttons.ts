import type {
  SiteButtons,
  SiteButtonsPage,
} from "@/features/core/live/site-buttons/types";
import { addHostPageFont } from "@/features/core/utils/host-page-font";
import {
  detectHostPageTheme,
  followHostPageTheme,
} from "@/features/core/utils/host-page-theme";
import { isMemexUrl } from "@/features/core/utils/memex-url-utils";
import { isRedditPage, showsSaveButtons } from "../utils/content-script-host";
import { RedditPostButtons } from "./reddit-post-buttons";
import {
  createRedditSaveButton,
  readLogoUrls,
  type RedditPostSaveRequest,
} from "./reddit-save-button";

/** The person bookmarked a post with the button of Reddit itself. */
interface RedditBookmarkRequest {
  source: "bookmark";
  permalink: string;
}

export type RedditRequest = RedditPostSaveRequest | RedditBookmarkRequest;

const BOOKMARK_SELECTOR = 'button[data-testid*="reddit-bookmark"]';
const BOOKMARKED_POST_SELECTOR = '[data-testid="reddit-post"]';
const POST_LINK_SELECTOR = 'a[href*="/comments/"]';

/** The save button in each post, and the clicks on the bookmark of Reddit. */
export const redditButtons: SiteButtons<RedditRequest> = {
  id: "reddit",
  isSitePress: ({ source }) => source === "bookmark",
  mount(page) {
    const { document, host, signal } = page;
    const { location } = window;
    if (!isRedditPage(location) && !isMemexUrl(location.href)) return;
    document.addEventListener(
      "click",
      ({ target }) => {
        const permalink = readBookmarkedPost(target);
        if (permalink) host.use({ source: "bookmark", permalink });
      },
      // Reddit can stop the click before it reaches the document.
      { capture: true, passive: true, signal },
    );
    if (!showsSaveButtons(location)) return;
    if (document.body) {
      followPosts(page);
      return;
    }
    document.addEventListener("DOMContentLoaded", () => followPosts(page), {
      once: true,
      signal,
    });
  },
};

function readBookmarkedPost(target: EventTarget | null): string | null {
  if (!(target instanceof Element) || !target.closest(BOOKMARK_SELECTOR)) {
    return null;
  }
  const link = target
    .closest(BOOKMARKED_POST_SELECTOR)
    ?.querySelector<HTMLAnchorElement>(POST_LINK_SELECTOR);
  return link?.href || null;
}

function followPosts({
  document,
  host,
  signal,
}: SiteButtonsPage<RedditRequest>): void {
  // After an update of the extension, nothing can read the addresses.
  const logoUrls = readLogoUrls();
  addHostPageFont(document, signal);
  const shown = new Set<ReturnType<typeof createRedditSaveButton>>();
  let isDark = readIsDark();
  const updateTheme = (): void => {
    const next = readIsDark();
    if (next === isDark) return;
    isDark = next;
    for (const button of shown) button.setDark(isDark);
  };
  followHostPageTheme(updateTheme, signal);
  darkSystem().addEventListener("change", updateTheme, { signal });

  const posts = new RedditPostButtons((permalink) => {
    const button = createRedditSaveButton({
      host,
      isDark,
      logoUrls,
      permalink,
    });
    shown.add(button);
    return {
      container: button.container,
      remove: () => {
        shown.delete(button);
        button.remove();
      },
    };
  });
  posts.start();
  signal.addEventListener("abort", () => posts.stop(), { once: true });
}

const darkSystem = () => window.matchMedia("(prefers-color-scheme: dark)");

function readIsDark(): boolean {
  const theme = detectHostPageTheme();
  return theme === "unknown" ? darkSystem().matches : theme === "dark";
}
