import { Effect } from "effect";
import { pollWhile } from "./poll-while";
import { YOUTUBE_PAGE_ELEMENTS } from "@app/common/features/social-media/utils/youtube-page-elements";
import { extractYoutubeIdFromUrl } from "@app/common/features/social-media/utils/youtube-url";

/** The mobile site is another app, without the marks that this file reads. */
const isDesktopWatchPage = () =>
  window.location.pathname === "/watch" &&
  document.querySelector(YOUTUBE_PAGE_ELEMENTS.desktopApp) != null;

/** The title and the texts under the player. YouTube fills them together. */
const getWatchDetails = () =>
  document.querySelector(YOUTUBE_PAGE_ELEMENTS.watchDetails);

/**
 * YouTube opens a video without a page load: the address changes at once, and
 * the title and the texts about a second later. Until then the page and its
 * title are those of the earlier video, or of the search or home page.
 */
export function showsEarlierYoutubePage(): boolean {
  if (!isDesktopWatchPage()) return false;
  const openedId = extractYoutubeIdFromUrl(window.location.href);
  return (
    Boolean(openedId) &&
    getWatchDetails()?.getAttribute("video-id") !== openedId
  );
}

/**
 * YouTube writes the meta tags of a page only when the tab loads it. They stay
 * when the tab then opens another video.
 */
export function hasMetaTagsOfEarlierYoutubePage(document: Document): boolean {
  const openedId = extractYoutubeIdFromUrl(document.URL);
  const canonicalUrl = document.querySelector<HTMLLinkElement>(
    'link[rel="canonical"]',
  )?.href;
  return (
    Boolean(openedId && canonicalUrl) &&
    extractYoutubeIdFromUrl(canonicalUrl ?? "") !== openedId
  );
}

/** The title of the open video, or undefined while the page has no sure one. */
export function getYoutubeWatchTitle(): string | undefined {
  if (!isDesktopWatchPage() || showsEarlierYoutubePage()) return undefined;
  return (
    document
      .querySelector(YOUTUBE_PAGE_ELEMENTS.watchTitle)
      ?.textContent?.trim() || undefined
  );
}

/**
 * The entity of the open video with the title on the page. The page load adds
 * the title later than the page shows it.
 */
export function withShownYoutubeTitle<
  Entity extends { title?: string | null; url?: string | null },
>(entity: Entity): Entity {
  if (entity.title) return entity;
  const isOpenVideo =
    extractYoutubeIdFromUrl(entity.url ?? "") ===
    extractYoutubeIdFromUrl(window.location.href);
  const title = isOpenVideo ? getYoutubeWatchTitle() : undefined;
  return title ? { ...entity, title } : entity;
}

const getOpenVideoId = () => extractYoutubeIdFromUrl(window.location.href);

/**
 * Waits until the page shows the video of its address, at most 5 seconds. The
 * result is false when the person opened another one meanwhile.
 */
export const waitForOpenYoutubeVideo = (): Effect.Effect<boolean> =>
  Effect.suspend(() => {
    const videoId = getOpenVideoId();
    const hasLeft = () => getOpenVideoId() !== videoId;
    return pollWhile(() => !hasLeft() && showsEarlierYoutubePage(), 5_000).pipe(
      Effect.map(() => !hasLeft()),
    );
  });
