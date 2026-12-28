import { fetchPublicPostHtml } from "../../linkedIn/utils/fetch-public-post";
import { extractLinkedInPostSaveDataFromHtml } from "../../linkedIn/handlers/get-linkedin-post-data";
import {
  extractJsonLdScriptBodies,
  extractMetaContent,
  flattenJsonLdNodes,
  hasJsonLdType,
  parseJsonLdBodies,
} from "../../linkedIn/utils/linkedin-json-ld";
import { SocialContentProviderService } from "../../social-content/services/social-content-provider-service";
import type { ProviderResponseTape } from "../../social-content/types";
import {
  getOperationConfig,
  type SocialContentProviderConfig,
} from "../../social-content/utils/provider-config";
import { SafeOutboundRequestService } from "../services/safe-outbound-request-service";
import { getEnv } from "../utils/env";
import { getPositiveIntegerEnvValue } from "./backend-services-helpers";

export function createSocialProvider(
  config: SocialContentProviderConfig,
  responseTape: ProviderResponseTape,
  outbound = new SafeOutboundRequestService((input, init) =>
    fetch(input, init),
  ),
) {
  const x = getOperationConfig(config, "x-post");
  return new SocialContentProviderService({
    config,
    responseTape,
    rapidX: {
      rapidApiKey: x.mode === "rapidapi" ? x.apiKey : getEnv("RAPIDAPI_KEY"),
      requestTimeoutMs: getPositiveIntegerEnvValue(
        "TWITTER_REQUEST_TIMEOUT_MS",
      ),
    },
    publicPages: {
      outbound,
      readLinkedInPage: (url) => fetchPublicPostHtml(outbound, url),
      extractMetaContent,
      extractLinkedInPostSaveDataFromHtml,
      parseCompany: (html) => {
        const { parsed } = parseJsonLdBodies(extractJsonLdScriptBodies(html));
        return parsed
          .flatMap(flattenJsonLdNodes)
          .find(
            (node) =>
              hasJsonLdType(node["@type"], "Organization") ||
              hasJsonLdType(node["@type"], "Corporation"),
          );
      },
    },
  });
}
