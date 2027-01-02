import { createSiteButtonsStage } from "@/features/core/live/site-buttons/site-buttons-stage";
import { readMemexOrigin } from "@/features/core/live/site-buttons/read-memex-origin";
import type {
  SiteButtons,
  SiteButtonsLoadReason,
  SiteButtonsStage,
} from "@/features/core/live/site-buttons/types";
import type { SiteButtonsId } from "@/features/core/live/site-buttons/site-buttons-pages";
import { startWebExtensionRpcCallAttempt } from "@/features/web-extension-rpc/utils/web-extension-rpc-call-attempt";
import type { ReadMutedPreference } from "@/features/instagram/ui/instagram-video-buttons";
import type { createErrorReporter } from "./content-script-error-message";

interface BackgroundReads {
  readInstagramMuted: ReadMutedPreference;
}

/** Each site is a chunk of its own, and a tab loads only that of its site. */
const SITE_BUTTONS = {
  arxiv: async () =>
    (await import("@/features/arxiv/ui/arxiv-buttons")).arxivButtons,
  instagram: async () =>
    (await import("@/features/instagram/ui/instagram-buttons"))
      .instagramButtons,
  instagramVideo: async ({ readInstagramMuted }) =>
    (
      await import("@/features/instagram/ui/instagram-standing-video-buttons")
    ).createInstagramStandingVideoButtons(readInstagramMuted),
  facebook: async () =>
    (await import("@/features/facebook/ui/facebook-buttons")).facebookButtons,
  linkedin: async () =>
    (await import("@/features/linkedin/ui/linkedin-buttons")).linkedInButtons,
  reddit: async () =>
    (await import("@/features/reddit/ui/reddit-buttons")).redditButtons,
  tiktok: async () =>
    (await import("@/features/tiktok/ui/tiktok-buttons")).tiktokButtons,
  xInteractions: async () =>
    (await import("@/features/twitter/ui/x-interactions-buttons"))
      .xInteractionsButtons,
  xVideo: async () =>
    (await import("@/features/twitter-video-summary/ui/x-video-buttons"))
      .xVideoButtons,
  video: async () =>
    (
      await import("@/features/media-transcription/ui/video-actionbutton/video-action-buttons")
    ).videoActionButtons,
} satisfies Record<
  SiteButtonsId,
  (reads: BackgroundReads) => Promise<SiteButtons<never>>
>;

const CALL_TIMEOUT_MS = 30_000;

/** All that an idle tab asks of the background, as the app does it. */
type BackgroundCall =
  | {
      moduleName: "webExtension";
      methodName: "openTab";
      args: [{ url: string }];
    }
  | {
      moduleName: "instagram";
      methodName: "getVideoMutedPreference";
      args: [];
    };

function callBackground(call: BackgroundCall): Promise<unknown> {
  return startWebExtensionRpcCallAttempt({
    request: {
      type: "RPC_REQUEST",
      id: crypto.randomUUID(),
      ...call,
    },
    attempt: 0,
    tabId: undefined,
    signal: undefined,
    timeoutMs: CALL_TIMEOUT_MS,
    trace: () => {},
    onStreamEnd: () => {},
    onStreamError: () => {},
  }).promise;
}

/**
 * Loaded by content-script.js on a site with buttons of Memex. An idle tab of
 * such a site holds only this module and the buttons, so no import here may
 * bring React, Effect or the RPC client.
 * Its promises run without Effect. Reviewed: RX-15
 */
export async function loadSiteButtonsStage({
  loadApp,
  reportError,
}: {
  loadApp(reason: SiteButtonsLoadReason): void;
  reportError: ReturnType<typeof createErrorReporter>;
}): Promise<SiteButtonsStage> {
  const reads: BackgroundReads = {
    readInstagramMuted: (onRead) => {
      callBackground({
        moduleName: "instagram",
        methodName: "getVideoMutedPreference",
        args: [],
      }).then(
        (muted) => onRead(typeof muted === "boolean" ? muted : null),
        // The videos then keep the sound that Instagram gives them.
        (error: unknown) =>
          reportError(error, "instagram:read-video-muted-preference", "yellow"),
      );
    },
  };
  return createSiteButtonsStage({
    loadButtons: (id) => SITE_BUTTONS[id](reads),
    loadApp,
    memexOrigin: await readMemexOrigin(chrome.storage.local),
    openTab: (url) => {
      if (!chrome.runtime?.id) {
        // The person hears there that this version cannot open it any more.
        loadApp("use");
        return;
      }
      callBackground({
        moduleName: "webExtension",
        methodName: "openTab",
        args: [{ url }],
      }).catch((error: unknown) =>
        reportError(error, "site-buttons-open-tab", "yellow"),
      );
    },
    onLoadFailure: (error) => {
      reportError(error, "cs-load-site-buttons");
      // The Logic in the app adds the buttons too.
      loadApp("page");
    },
  });
}
