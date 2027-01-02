import { Effect } from "effect";
import { runBoundaryEffect } from "@app/common/features/core/utils/boundary-effect";
import { cacheRead } from "@/features/core/utils/cache-read";
import type { LogicPluginLifecycle } from "@app/common/features/core/logic/logic";
import { isUrlOnDomain } from "@app/common/features/core/utils/url-utils/url-host";
import { isArxivHost } from "@/features/arxiv/utils/content-script-host";
import {
  createSiteLogicLifecycle,
  getSiteLogics,
  type SiteLogicLifecycle,
} from "@/features/core/live/services/content-script/site-logic-lifecycle";
import type {
  ContentScriptServices,
  ContentScriptServicesDeps,
} from "@/features/core/live/services/content-script/types";
import { createSessionAccountReader } from "@/features/core/utils/save-account";
import type { ContentScriptGlobalUILogic } from "@/features/global-ui-state/types";
import { isLinkedInHost } from "@/features/linkedin/utils/content-script-host";
import { isTikTokHost } from "@/features/tiktok/utils/content-script-host";
import { isXVideoSummaryHost } from "@/features/twitter-video-summary/utils/content-script-host";
import type { SiteShellBackground, SiteShellServices } from "./types";

/**
 * Loads the logic of the site that is open, and of no other. The full in-page
 * UI does the same in `lazy-site-services.ts`, whose module brings all of its
 * services. The shell never runs on a Memex page.
 */
function loadSiteLogics(
  services: SiteShellServices,
  deps: ContentScriptServicesDeps,
): Effect.Effect<LogicPluginLifecycle[], unknown> {
  const { location } = deps.window;
  const loads: Effect.Effect<LogicPluginLifecycle, unknown>[] = [];
  const addWhen = (
    isOnSite: boolean,
    load: () => Effect.gen.Return<LogicPluginLifecycle, unknown>,
  ) => {
    if (isOnSite) loads.push(Effect.gen(load));
  };

  addWhen(isXVideoSummaryHost(location), function* () {
    const { TwitterContentScriptLogic } = yield* cacheRead(
      () => import("@/features/twitter/ui/twitter-content-script-logic"),
    );
    return (services.twitter ??= new TwitterContentScriptLogic(deps));
  });
  addWhen(isXVideoSummaryHost(location), function* () {
    const [
      { XVideoSummaryContentScriptLogic },
      { TwitterVideoSummaryAssetService },
    ] = yield* Effect.all(
      [
        cacheRead(
          () =>
            import("@/features/twitter-video-summary/ui/x-video-summary-content-script-logic"),
        ),
        cacheRead(
          () =>
            import("@/features/twitter-video-summary/services/twitter-video-summary-asset-service"),
        ),
      ],
      { concurrency: "unbounded" },
    );
    return (services.xVideoSummary ??= new XVideoSummaryContentScriptLogic({
      ...deps,
      services: { webExtension: services.webExtension },
      assetService: new TwitterVideoSummaryAssetService({
        fetch: globalThis.fetch.bind(globalThis),
      }),
    }));
  });
  addWhen(isUrlOnDomain(location.href, ["reddit.com"]), function* () {
    const [{ RedditContentScriptLogic }, { RedditHttpService }] =
      yield* Effect.all(
        [
          cacheRead(
            () => import("@/features/reddit/ui/reddit-content-script-logic"),
          ),
          cacheRead(
            () => import("@/features/reddit/services/reddit-http-service"),
          ),
        ],
        { concurrency: "unbounded" },
      );
    return (services.reddit ??= new RedditContentScriptLogic({
      document: deps.document,
      siteButtons: deps.siteButtons,
      bgModules: deps.bgModules,
      readSaveAccount: deps.readSaveAccount,
      redditHttp: new RedditHttpService({
        fetch: globalThis.fetch.bind(globalThis),
      }),
    }));
  });
  addWhen(isUrlOnDomain(location.href, ["facebook.com"]), function* () {
    const { FacebookContentScriptLogic } = yield* cacheRead(
      () => import("@/features/facebook/ui/facebook-content-script-logic"),
    );
    return (services.facebook ??= new FacebookContentScriptLogic(deps));
  });
  addWhen(isUrlOnDomain(location.href, ["youtube.com"]), function* () {
    const { YoutubeShortsContentScriptLogic } = yield* cacheRead(
      () => import("@/features/youtube/ui/youtube-shorts-content-script-logic"),
    );
    return (services.youtubeShorts ??= new YoutubeShortsContentScriptLogic(
      deps,
    ));
  });
  addWhen(isUrlOnDomain(location.href, ["instagram.com"]), function* () {
    const { InstagramContentScriptLogic } = yield* cacheRead(
      () => import("@/features/instagram/ui/instagram-content-script-logic"),
    );
    return (services.instagram ??= new InstagramContentScriptLogic(deps));
  });
  addWhen(isTikTokHost(location), function* () {
    const { TikTokContentScriptLogic } = yield* cacheRead(
      () => import("@/features/tiktok/ui/tiktok-content-script-logic"),
    );
    return (services.tiktok ??= new TikTokContentScriptLogic(deps));
  });
  addWhen(isArxivHost(location), function* () {
    const { ArxivContentScriptLogic } = yield* cacheRead(
      () => import("@/features/arxiv/ui/arxiv-content-script-logic"),
    );
    return (services.arxiv ??= new ArxivContentScriptLogic(deps));
  });
  addWhen(isLinkedInHost(location), function* () {
    const { LinkedInContentScriptLogic } = yield* cacheRead(
      () => import("@/features/linkedin/ui/linkedin-content-script-logic"),
    );
    return (services.linkedin ??= new LinkedInContentScriptLogic({
      ...deps,
      services: { logger: services.logger },
    }));
  });
  return Effect.all(loads, { concurrency: "unbounded" });
}

export function createSiteShellSiteLogics({
  bgModules,
  services,
  siteButtons,
}: {
  bgModules: SiteShellBackground;
  services: SiteShellServices;
  siteButtons?: ContentScriptServicesDeps["siteButtons"];
}): { siteLogics: SiteLogicLifecycle; siteLogicsLoaded: Promise<void> } {
  const loaded = Promise.withResolvers<void>();
  const deps: ContentScriptServicesDeps = {
    window,
    document,
    webExtAPIs: chrome,
    bgModules,
    runtimeConfig: services.runtimeConfig,
    readSaveAccount: createSessionAccountReader(bgModules.auth),
    // The site logic uses only the services that the shell has.
    getServices: () => services as ContentScriptServices,
    siteButtons,
  };
  return {
    siteLogicsLoaded: loaded.promise,
    siteLogics: createSiteLogicLifecycle({
      getLogics: () => getSiteLogics(services),
      lateLogic: {
        load: () =>
          runBoundaryEffect(
            loadSiteLogics(services, deps).pipe(
              Effect.ensuring(Effect.sync(loaded.resolve)),
            ),
          ),
        onError: (error) => {
          siteButtons?.handleLogicFailure();
          bgModules.errorHandling.events.emitDetached({
            type: "captureError",
            error,
            options: {
              context: "content-script-services:load-site-logic",
              errorClass: "yellow",
            },
          });
        },
      },
    }),
  };
}

/** Gives the logic of the site what it needs from the global Logic. */
export function connectSiteLogics({
  globalLogic,
  services,
  signal,
}: {
  globalLogic: ContentScriptGlobalUILogic;
  services: SiteShellServices;
  signal: AbortSignal;
}): void {
  const { events } = globalLogic;
  services.tiktok?.attachEvents(events);
  services.facebook?.attachEvents(events);
  services.youtubeShorts?.attachEvents(events);
  services.linkedin?.attachEvents(events);
  services.reddit?.attachEvents(events, {
    cacheEntities: (entities) =>
      globalLogic.addContentEntitiesToCache(entities),
  });
  services.xVideoSummary?.attachEvents(events, {
    getUserId: () => globalLogic.state.user?.id,
    getHighlightColor: () =>
      globalLogic.plugins.settings.state.settings?.highlightColors?.localConfig
        ?.defaultColor,
    cacheEntities: (entities) =>
      globalLogic.addContentEntitiesToCache(entities),
  });
  // An error loads the full in-page UI, which shows it.
  services.xVideoSummary?.onErrorListenerReady(signal);
}
