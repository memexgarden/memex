import { runBoundaryEffect } from "@app/common/features/core/utils/boundary-effect";
import { HOSTED_MEMEX_PUBLIC_ORIGIN } from "@app/common/features/self-hosting/types";
import {
  findMissingYoutubeElements,
  YOUTUBE_PAGE_ELEMENTS,
  type YoutubePageElement,
} from "@app/common/features/social-media/utils/youtube-page-elements";
import { extractYoutubeIdFromUrl } from "@app/common/features/social-media/utils/youtube-url";
import { Effect } from "effect";
import type { YoutubeInjectionPage } from "./youtube-injection-page";
import type { YouTubeInjectionCore } from "./youtube-injection-types";

const REPORT_AFTER_MS = 10_000;
/** `HTMLMediaElement.HAVE_METADATA`, which happy-dom does not have. */
const HAVE_METADATA = 1;

/** The toolbar goes after the first one, the Memex button into the second. */
const MOUNT_ELEMENTS = [
  "playerAnchor",
  "playerLeftControls",
] as const satisfies readonly YoutubePageElement[];

/** Lives as long as the page load, also when the Logic starts again. */
const reportedElements = new Set<YoutubePageElement>();

/** The error filters drop the message, so the context names the element. */
export const getMissingElementContext = (element: YoutubePageElement) =>
  `youtube-element-missing-${element}`;

/**
 * The video of a desktop watch page. Other hosts, such as the mobile site and
 * YouTube Music, have other layouts.
 */
function getDesktopWatchVideoId(): string | null {
  const { hostname, pathname, href } = window.location;
  const isDesktopWatchPage =
    (hostname === "www.youtube.com" || hostname === "youtube.com") &&
    pathname === "/watch";
  return (isDesktopWatchPage && extractYoutubeIdFromUrl(href)) || null;
}

/**
 * An unavailable, private or age-restricted video loads no media, and its page
 * can lack the player. Only a loaded video shows that YouTube changed the page.
 * The size leaves out the hidden preview player of the home page.
 */
function hasLoadedVideo(): boolean {
  const player = document.querySelector(YOUTUBE_PAGE_ELEMENTS.watchPlayer);
  const video = (player ?? document).querySelector("video");
  return (
    video != null && video.readyState >= HAVE_METADATA && video.clientWidth > 0
  );
}

/**
 * Tells us, and not the person, when YouTube no longer has an element that the
 * toolbar or the player button needs. It checks each opened video once, after
 * the tab was visible for 10 seconds without a break, because Chrome slows
 * down a hidden page.
 */
export function createYoutubeMissingElementReport(
  ctx: Pick<YouTubeInjectionCore, "deps" | "getState" | "getInputs"> & {
    page: Pick<
      YoutubeInjectionPage,
      "getViewerIntegration" | "isEmbedSurface" | "isMobile"
    >;
    isToolbarHidden: () => boolean;
  },
) {
  let watchedVideoId: string | null = null;
  let stopWatching: (() => void) | null = null;

  const canReport = () => {
    const { services, globalLogic } = ctx.deps;
    return (
      services.runtimeConfig.publicOrigin === HOSTED_MEMEX_PUBLIC_ORIGIN &&
      globalLogic.state.deviceInfo?.isMobileAppWebView !== true &&
      !ctx.page.isMobile() &&
      ctx.getInputs().viewerSourceUrl == null &&
      ctx.page.getViewerIntegration() == null &&
      !ctx.page.isEmbedSurface()
    );
  };

  const check = () => {
    if (
      getDesktopWatchVideoId() !== watchedVideoId ||
      !canReport() ||
      ctx.isToolbarHidden() ||
      !ctx.getState().isInterfaceVisible ||
      ctx.deps.services.webExtension.isRuntimeContextInvalidated() ||
      !hasLoadedVideo()
    ) {
      return;
    }
    for (const element of findMissingYoutubeElements(
      document,
      MOUNT_ELEMENTS,
    )) {
      if (reportedElements.has(element)) continue;
      reportedElements.add(element);
      const context = getMissingElementContext(element);
      ctx.deps.bgModules.errorHandling.events.emitDetached({
        type: "captureError",
        error: new Error(context),
        options: { context, errorClass: "yellow" },
      });
    }
  };

  const cancel = () => {
    stopWatching?.();
    stopWatching = null;
    watchedVideoId = null;
  };

  /** Starts the wait for the open video, unless it already started. */
  const watch = () => {
    const videoId = getDesktopWatchVideoId();
    if (videoId && videoId === watchedVideoId) return;
    cancel();
    if (!videoId || !canReport()) return;
    watchedVideoId = videoId;

    const listening = new AbortController();
    let currentWait = 0;
    const syncTimer = () => {
      const wait = ++currentWait;
      if (document.visibilityState === "hidden") return;
      const checkAfterWait = Effect.sync(() => {
        if (wait !== currentWait) return;
        listening.abort();
        check();
      });
      void runBoundaryEffect(
        Effect.sleep(REPORT_AFTER_MS).pipe(Effect.andThen(checkAfterWait)),
      );
    };
    document.addEventListener("visibilitychange", syncTimer, {
      signal: listening.signal,
    });
    stopWatching = () => {
      listening.abort();
      currentWait += 1;
    };
    syncTimer();
  };

  return { watch, cancel };
}
