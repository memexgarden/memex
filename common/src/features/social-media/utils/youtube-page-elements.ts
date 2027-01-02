/**
 * The elements of YouTube's own pages that the extension depends on. YouTube
 * can change them at any time. The live check opens the real site and names each
 * one that is gone, so add an element here before the extension uses it.
 */
export const YOUTUBE_PAGE_ELEMENTS = {
  /** Marks the desktop site. The mobile site is another app. */
  desktopApp: "ytd-app",
  /** The toolbar goes after it. */
  playerAnchor: "ytd-watch-flexy #player, #player",
  /** The Memex button goes at its end. */
  playerLeftControls: ".ytp-left-controls",
  watchPlayer: "#movie_player",
  shortsPlayer: "#shorts-player",
  /** Has the ID of the video whose title and texts the page shows. */
  watchDetails: "ytd-watch-metadata[video-id]",
  watchTitle: "ytd-watch-metadata[video-id] h1",
  /** The buttons beside a Short. */
  shortsActions:
    "reel-action-bar-view-model, ytd-reel-video-renderer #actions, ytm-reel-item-renderer #actions",
  shortsLikeButton: "like-button-view-model, #like-button",
} as const;

export type YoutubePageElement = keyof typeof YOUTUBE_PAGE_ELEMENTS;

/** YouTube sends it on the document after it opened a page without a load. */
export const YOUTUBE_NAVIGATION_EVENT = "yt-navigate-finish";

/** What the desktop page of a video needs for the toolbar and the title. */
export const YOUTUBE_WATCH_ELEMENTS = [
  "desktopApp",
  "playerAnchor",
  "playerLeftControls",
  "watchPlayer",
  "watchDetails",
  "watchTitle",
] as const satisfies readonly YoutubePageElement[];

/** What the desktop page of a Short needs for a save with Like. */
export const YOUTUBE_SHORTS_ELEMENTS = [
  "desktopApp",
  "shortsPlayer",
  "shortsActions",
  "shortsLikeButton",
] as const satisfies readonly YoutubePageElement[];

export const findMissingYoutubeElements = (
  root: Pick<ParentNode, "querySelector">,
  elements: readonly YoutubePageElement[],
): YoutubePageElement[] =>
  elements.filter((name) => !root.querySelector(YOUTUBE_PAGE_ELEMENTS[name]));
