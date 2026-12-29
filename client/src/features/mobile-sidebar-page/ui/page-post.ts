import { Effect } from "effect";
import {
  getTweetIdFromUrl,
  getTwitterHandleFromUrl,
} from "@app/common/features/social-media/utils/twitter-url";
import { getContentIdForUrl } from "@app/common/features/core/utils/content/content-entity-utils";
import type { OptionsContextType } from "@/features/core/live/options-script/types";
import type { ExtUIEvent } from "@/features/core/live/ui/types";
import { cacheRead } from "@/features/core/utils/cache-read";
import { buildVideoTimestampSelector } from "@/features/core/utils/video-timestamp-note";
import { resolveTweetEntityEffect } from "@/features/social-media/utils/tweet-entity";
import { withRpcSignal } from "@/features/web-extension-rpc/utils/with-rpc-signal";
import type { MobileSidebarPanelPlugin } from "./mobile-sidebar-panel-plugin";
import { isPlainObject } from "../utils/native-message";
import { getSiteButtonSite } from "../utils/page-bridge/page-scope";

type SidebarOpenEvent = Extract<ExtUIEvent, { type: "sidebarOpen" }>;

export interface PagePost {
  action: "summarize" | "notes" | "transcript";
  url: string;
  startTime: number | null;
  routing: SidebarOpenEvent["selectorReferenceRouting"];
}

/**
 * Reads a request for a post that an X page shows, such as a post in a feed.
 * The page names only the address of the post. It counts only on an X page,
 * by the address that the app reported, and only for an X post. The sidebar
 * view finds the item itself, so the page cannot name another item.
 */
export function readPagePost(
  event: unknown,
  pageUrl: string | undefined,
): PagePost | null {
  if (
    !isPlainObject(event) ||
    event.type !== "sidebarOpen" ||
    !pageUrl ||
    getSiteButtonSite(pageUrl) !== "x"
  ) {
    return null;
  }
  const action = event.route === "transcript" ? "transcript" : event.tab;
  if (action !== "transcript" && action !== "summarize" && action !== "notes")
    return null;
  const request =
    action === "transcript" ? event.readerContent : event.postReference;
  if (!isPlainObject(request)) return null;
  const { startTime } = request;
  const address = action === "transcript" ? request.sourceUrl : request.url;
  if (typeof address !== "string") return null;
  const id = getTweetIdFromUrl(address);
  const handle = getTwitterHandleFromUrl(address);
  if (!/^\d{1,25}$/.test(id ?? "") || !/^\w{1,15}$/.test(handle ?? ""))
    return null;
  const isTime =
    typeof startTime === "number" &&
    Number.isFinite(startTime) &&
    startTime >= 0;
  if (action === "notes" && !isTime) return null;
  return {
    action,
    url: `https://x.com/${handle}/status/${id}`,
    startTime: isTime ? startTime : null,
    routing:
      event.selectorReferenceRouting === "last-active-editor"
        ? "last-active-editor"
        : "new-note",
  };
}

/**
 * Opens the sidebar with the post. Ask AI does not run before a tap in the
 * sidebar view. After a failed lookup the person reads why the post is
 * missing. Interrupt it when the page leaves or the account changes.
 */
export function openPagePostEffect(
  {
    globalLogic,
    bgModules,
    events,
  }: Pick<OptionsContextType, "globalLogic" | "bgModules" | "events">,
  panel: Pick<MobileSidebarPanelPlugin, "runWhenSidebarMounted">,
  { action, url, startTime, routing }: PagePost,
): Effect.Effect<void, unknown> {
  const open = (...opened: ExtUIEvent[]) =>
    panel.runWhenSidebarMounted(() => {
      for (const event of opened) events.emitDetached(event);
    });
  const sidebar: SidebarOpenEvent = {
    type: "sidebarOpen",
    route: action === "summarize" ? "agent-chat" : action,
    mode: "sidebar",
    forceOpen: true,
  };
  if (action === "transcript") {
    return Effect.sync(() =>
      open({
        ...sidebar,
        readerContent: { type: "twitter-video-transcript", sourceUrl: url },
      }),
    );
  }
  const userId = globalLogic.state.user?.id;
  if (!userId) return Effect.sync(() => open(sidebar));
  const isSignedIn = () => globalLogic.state.user?.id === userId;
  return Effect.gen(function* () {
    const post = yield* resolveTweetEntityEffect(
      {
        lookupFor: (signal) =>
          withRpcSignal(bgModules.pageInteractions, signal),
      },
      { tweetUrl: url },
    );
    const selector =
      startTime == null
        ? null
        : yield* cacheRead(() =>
            buildVideoTimestampSelector({
              target: post,
              externalId: post.external_id ?? getContentIdForUrl(url),
              startTime,
              color:
                globalLogic.plugins.settings.state.settings?.highlightColors
                  ?.localConfig?.defaultColor ?? 1,
            }),
          );
    yield* Effect.try({
      try: () => {
        if (!isSignedIn()) return;
        globalLogic.addContentEntitiesToCache(
          selector ? [post, selector] : [post],
        );
        open({
          ...sidebar,
          initEditor: {
            "memex-reference": { contentId: selector?.id ?? post.id },
          },
          ...(selector
            ? { selectorReferenceRouting: routing }
            : { tab: "summarize" as const }),
        });
      },
      catch: (error) => error,
    });
  }).pipe(
    Effect.tapError(() =>
      Effect.sync(() => {
        if (!isSignedIn()) return;
        open(sidebar, {
          type: "showError",
          errorCategory: "red",
          message: "Could not open this post. Please try again.",
        });
      }),
    ),
  );
}
