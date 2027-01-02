import type {
  BaseContentScriptServices,
  ContentScriptServicesDeps,
} from "./types";
import { TikTokContentScriptLogic } from "@/features/tiktok/ui/tiktok-content-script-logic";
import { ArxivContentScriptLogic } from "@/features/arxiv/ui/arxiv-content-script-logic";
import { XVideoSummaryContentScriptLogic } from "@/features/twitter-video-summary/ui/x-video-summary-content-script-logic";
import { LinkedInContentScriptLogic } from "@/features/linkedin/ui/linkedin-content-script-logic";
import { TwitterVideoSummaryAssetService } from "@/features/twitter-video-summary/services/twitter-video-summary-asset-service";
import { createSessionAccountReader } from "@/features/core/utils/save-account";
import { setupBaseContentScriptServices } from "./base";
import {
  createSiteLogicLifecycle,
  getSiteLogics,
  type SiteLogicLifecycle,
} from "./site-logic-lifecycle";
import { NativeWebMcpToolRegistrationService } from "@/features/webmcp/services/native-web-mcp-tool-registration-service";
import type { WebMcpToolRegistrationServiceInterface } from "@/features/webmcp/services/types";

/**
 * UI services and all third-party site logic, for the extension prompt. The
 * caller starts and stops the site logic with `siteLogics`.
 */
export function setupContentScriptServices(
  _deps: Omit<ContentScriptServicesDeps, "getServices" | "readSaveAccount">,
): BaseContentScriptServices & {
  webMcpToolRegistration: WebMcpToolRegistrationServiceInterface;
  siteLogics: SiteLogicLifecycle;
} {
  const deps = {
    ..._deps,
    readSaveAccount: createSessionAccountReader(_deps.bgModules.auth),
  };
  const services = setupBaseContentScriptServices(deps);
  const siteDeps: ContentScriptServicesDeps = {
    ...deps,
    getServices: () => services,
  };
  services.xVideoSummary = new XVideoSummaryContentScriptLogic({
    ...siteDeps,
    services: { webExtension: services.webExtension },
    assetService: new TwitterVideoSummaryAssetService({
      fetch: globalThis.fetch.bind(globalThis),
    }),
  });
  services.tiktok = new TikTokContentScriptLogic(siteDeps);
  services.arxiv = new ArxivContentScriptLogic(siteDeps);
  services.linkedin = new LinkedInContentScriptLogic({
    ...siteDeps,
    services: { logger: services.logger },
  });
  return Object.assign(services, {
    siteLogics: createSiteLogicLifecycle({
      getLogics: () => getSiteLogics(services),
    }),
    webMcpToolRegistration: new NativeWebMcpToolRegistrationService({
      document: deps.document,
      logger: services.logger,
    }),
  });
}
