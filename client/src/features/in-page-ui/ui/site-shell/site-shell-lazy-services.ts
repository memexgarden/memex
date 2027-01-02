import { Effect } from "effect";
import type { UIServicesDeps } from "@/features/core/live/services/content-script/types";
import type { AdminUpdateServiceInterface } from "@/features/self-hosting/services/types";
import type { SiteShellServices } from "./types";

const loadService = <Service>(load: () => Promise<Service>) =>
  Effect.tryPromise({ try: load, catch: (error) => error });

/** Only the prices and the settings of a server use it. */
export function createLazyAdminUpdate(): AdminUpdateServiceInterface {
  const load = loadService(async () => {
    const { AdminUpdateService } =
      await import("@/features/self-hosting/services/admin-update-service");
    return new AdminUpdateService();
  });
  const call =
    <Params extends unknown[], Result>(
      pick: (
        service: AdminUpdateServiceInterface,
      ) => (...params: Params) => Effect.Effect<Result, unknown>,
    ) =>
    (...params: Params): Effect.Effect<Result, unknown> =>
      Effect.flatMap(load, (service) => pick(service).apply(service, params));
  return {
    check: call((service) => service.check),
    saveChoice: call((service) => service.saveChoice),
    requestUpdate: call((service) => service.requestUpdate),
    getPerformance: call((service) => service.getPerformance),
    savePerformance: call((service) => service.savePerformance),
    getStorage: call((service) => service.getStorage),
    saveStorage: call((service) => service.saveStorage),
    getBackups: call((service) => service.getBackups),
    saveBackups: call((service) => service.saveBackups),
    getFeatures: call((service) => service.getFeatures),
    saveFeature: call((service) => service.saveFeature),
    getSearchBackfill: call((service) => service.getSearchBackfill),
    queueSearchBackfill: call((service) => service.queueSearchBackfill),
    getMemexServices: call((service) => service.getMemexServices),
    getPrices: call((service) => service.getPrices),
    requestMemexServices: call((service) => service.requestMemexServices),
    confirmMemexServices: call((service) => service.confirmMemexServices),
    saveMemexServicesApiKey: call((service) => service.saveMemexServicesApiKey),
    disconnectMemexServices: call((service) => service.disconnectMemexServices),
    restart: call((service) => service.restart),
    status: call((service) => service.status),
    serverVersion: call((service) => service.serverVersion),
    setupState: call((service) => service.setupState),
    startSetupProviderVerification: call(
      (service) => service.startSetupProviderVerification,
    ),
    setupProviderVerificationStatus: call(
      (service) => service.setupProviderVerificationStatus,
    ),
    saveSetupFeatures: call((service) => service.saveSetupFeatures),
    createSetupAdmin: call((service) => service.createSetupAdmin),
  };
}

export function createLazyContentExtraction(
  deps: UIServicesDeps,
): SiteShellServices["contentExtraction"] {
  const load = async () => {
    const { ContentExtractionService } =
      await import("@/features/content-extraction/services/content-extraction-service");
    return new ContentExtractionService(deps);
  };
  return {
    fetchImage: (url) =>
      Effect.flatMap(loadService(load), (service) => service.fetchImage(url)),
    getPageMetadata: async () => (await load()).getPageMetadata(),
    getPageEntityData: async () => (await load()).getPageEntityData(),
  };
}

export function createLazyVideo(): SiteShellServices["video"] {
  let service: SiteShellServices["video"] | undefined;
  // One service, because it keeps the player of each video.
  const load = async () => {
    const { VideoService } =
      await import("@/features/video/services/video-service");
    return (service ??= new VideoService());
  };
  return {
    createYoutubeIframeApiPlayer: async (input) =>
      (await load()).createYoutubeIframeApiPlayer(input),
    findVideoPlayers: async () => (await load()).findVideoPlayers(),
    findFirstVideoPlayer: async () => (await load()).findFirstVideoPlayer(),
    findNativeVideoPlayerByPosterUrl: async (posterUrl) =>
      (await load()).findNativeVideoPlayerByPosterUrl(posterUrl),
  };
}
