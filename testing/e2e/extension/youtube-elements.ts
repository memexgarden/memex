import type { Browser } from "@e2e-dev/web";
import {
  YOUTUBE_PAGE_ELEMENTS,
  YOUTUBE_SHORTS_ELEMENTS,
  YOUTUBE_WATCH_ELEMENTS,
  type YoutubePageElement,
} from "@app/common/features/social-media/utils/youtube-page-elements";
import { expect } from "e2e";

// What the extension needs on YouTube. The live check looks for it on the real
// site, and a test looks for it on the stand-in.

/** What the extension adds to the page of a video. */
export type MemexPart = "memexToolbar" | "memexPlayerButton";
export type YoutubeSelectors = Partial<
  Record<YoutubePageElement | MemexPart, string>
>;

const pick = (names: readonly YoutubePageElement[]): YoutubeSelectors =>
  Object.fromEntries(names.map((name) => [name, YOUTUBE_PAGE_ELEMENTS[name]]));

export const VIDEO_PAGE: YoutubeSelectors = {
  ...pick(YOUTUBE_WATCH_ELEMENTS),
  // Directly after the player, which is its place.
  memexToolbar: "#player + #memex-youtube-interface",
  memexPlayerButton: `${YOUTUBE_PAGE_ELEMENTS.playerLeftControls} #memex-youtube-player-button`,
};

/** The page of one video, after YouTube replaced the texts of the earlier one. */
export const videoPageOf = (videoId: string): YoutubeSelectors => ({
  ...VIDEO_PAGE,
  watchDetails: `ytd-watch-metadata[video-id="${videoId}"]`,
});

export const SHORT_PAGE = pick(YOUTUBE_SHORTS_ELEMENTS);

/** The names of the selectors that match nothing at the end of the wait. */
export async function missingAfterWait(
  browser: Browser,
  selectors: YoutubeSelectors,
): Promise<(YoutubePageElement | MemexPart)[]> {
  const read = () =>
    browser.evaluate(
      (all: YoutubeSelectors) =>
        Object.entries(all)
          .filter(([, selector]) => !document.querySelector(selector))
          .map(([name]) => name),
      selectors,
    ) as Promise<(YoutubePageElement | MemexPart)[]>;
  await expect
    .poll(read, { timeout: 25_000 })
    .toEqual([])
    .catch(() => {});
  return read();
}
