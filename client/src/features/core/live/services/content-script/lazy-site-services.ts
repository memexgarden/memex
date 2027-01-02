import { Effect } from "effect";
import { runBoundaryEffect } from "@app/common/features/core/utils/boundary-effect";
import { cacheRead } from "@/features/core/utils/cache-read";
import { isUrlOnDomain } from "@app/common/features/core/utils/url-utils/url-host";
import type { LogicPluginLifecycle } from "@app/common/features/core/logic/logic";
import type { ContentScriptServices, ContentScriptServicesDeps } from "./types";
import { isArxivHost } from "@/features/arxiv/utils/content-script-host";
import {
  isMemexTutorialPage,
  isMemexUrl,
} from "@/features/core/utils/memex-url-utils";
import { createSessionAccountReader } from "@/features/core/utils/save-account";
import { isLinkedInHost } from "@/features/linkedin/utils/content-script-host";
import { isTikTokHost } from "@/features/tiktok/utils/content-script-host";
import { isXVideoSummaryHost } from "@/features/twitter-video-summary/utils/content-script-host";
import { buildUIServices } from "./ui-services";
import {
  createSiteLogicLifecycle,
  getSiteLogics,
  type SiteLogicLifecycle,
} from "./site-logic-lifecycle";

/** Loads the logic that acts on the current page. Most pages have none. */
function loadSiteLogics(
  services: ContentScriptServices,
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

  addWhen(
    isXVideoSummaryHost(location) || isMemexTutorialPage(location.href),
    function* () {
      const { TwitterContentScriptLogic } = yield* cacheRead(
        () => import("@/features/twitter/ui/twitter-content-script-logic"),
      );
      return (services.twitter ??= new TwitterContentScriptLogic(deps));
    },
  );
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
  // Memex pages show Reddit posts with a save button.
  addWhen(
    isUrlOnDomain(location.href, ["reddit.com"]) || isMemexUrl(location.href),
    function* () {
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
    },
  );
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

/**
 * Like `setupContentScriptServices`, but loads each site logic on its own site
 * only, when the caller starts `siteLogics`. For runtimes that load their code
 * in chunks, so other pages do not load that logic. The start does not wait for
 * the load: `onSiteLogicLoaded` tells when it ended, also after a failure, which
 * goes to the error reports.
 */
export function setupContentScriptServicesWithLazySiteLogic(
  _deps: Omit<ContentScriptServicesDeps, "getServices" | "readSaveAccount"> &
    Partial<Pick<ContentScriptServicesDeps, "readSaveAccount">>,
  onSiteLogicLoaded?: () => void,
): ContentScriptServices & { siteLogics: SiteLogicLifecycle } {
  const deps: ContentScriptServicesDeps = {
    ..._deps,
    readSaveAccount:
      _deps.readSaveAccount ?? createSessionAccountReader(_deps.bgModules.auth),
    getServices: () => services,
  };
  const services: ContentScriptServices = buildUIServices(deps);
  return Object.assign(services, {
    siteLogics: createSiteLogicLifecycle({
      getLogics: () => getSiteLogics(services),
      lateLogic: {
        load: () =>
          runBoundaryEffect(
            loadSiteLogics(services, deps).pipe(
              Effect.ensuring(Effect.sync(() => onSiteLogicLoaded?.())),
            ),
          ),
        onError: (error) => {
          deps.siteButtons?.handleLogicFailure();
          deps.bgModules.errorHandling.events.emitDetached({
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
  });
}
