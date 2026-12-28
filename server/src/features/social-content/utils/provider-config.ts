import type { ContentApiContentType } from "@app/common/features/content-api/types";
import {
  MEMEX_SOCIAL_OPERATIONS,
  MEMEX_SOCIAL_PROVIDER_MODES,
} from "@app/common/features/self-hosting/types";
import { rapidApiOperations } from "./rapidapi";
import type { MemexSocialSource } from "../types";
import type {
  MemexSocialOperation,
  MemexSocialProviderMode,
} from "@app/common/features/self-hosting/types";

// Reading which social provider is configured stays apart from the provider
// client, so callers that only need the configuration do not load it.

export const ALL_OPERATIONS: MemexSocialOperation[] = [
  ...MEMEX_SOCIAL_OPERATIONS,
];

const DEFAULT_SOCIALCRAWL_URL = "https://www.socialcrawl.dev";
const DEFAULT_REQUEST_TIMEOUT_MS = 65_000;
const MEMEX_OPERATIONS = ALL_OPERATIONS.filter(
  (operation) => operation !== "web-json",
);
// A save on a server without the bundler replays what memex.garden fetched
// for it, so only the operations a save makes work there.
const MEMEX_GARDEN_OPERATIONS = MEMEX_OPERATIONS.filter(
  (operation) =>
    operation !== "youtube-channel-search" &&
    operation !== "youtube-channel-videos" &&
    operation !== "substack-publication-search" &&
    operation !== "x-authenticated-profile",
);
const SOCIALCRAWL_OPERATIONS = ALL_OPERATIONS.filter(
  (operation) =>
    operation !== "x-authenticated-profile" &&
    operation !== "youtube-audio" &&
    operation !== "youtube-channel-search" &&
    operation !== "substack-publication-search" &&
    operation !== "linkedin-post" &&
    operation !== "linkedin-company" &&
    operation !== "rumble-video" &&
    operation !== "rumble-channel",
);

export type EnvironmentReader = (key: string) => string | undefined;

export interface SocialContentProviderConfig {
  mode: MemexSocialProviderMode;
  platforms?: Record<string, SocialContentProviderConfig>;
  source?: MemexSocialSource;
  apiKey: string;
  baseUrl: string;
  rapidApiHost?: string;
  requestTimeoutMs: number;
  operations: MemexSocialOperation[];
  allowedOperations?: MemexSocialOperation[];
}

export class SocialContentProviderError extends Error {
  readonly code:
    | "not_configured"
    | "unsupported_operation"
    | "authentication_failed"
    | "rate_limited"
    | "not_found"
    | "provider_unavailable"
    | "invalid_response";
  readonly retryAfterSeconds?: number;

  constructor(params: {
    code: SocialContentProviderError["code"];
    message: string;
    retryAfterSeconds?: number;
    cause?: unknown;
  }) {
    super(params.message, { cause: params.cause });
    this.name = "SocialContentProviderError";
    this.code = params.code;
    this.retryAfterSeconds = params.retryAfterSeconds;
  }
}

function parseOperations(
  value: string | undefined,
  supportedOperations: MemexSocialOperation[] = ALL_OPERATIONS,
): MemexSocialOperation[] {
  if (!value?.trim()) {
    return [...supportedOperations];
  }

  const requested = new Set(
    value
      .split(",")
      .map((entry) => entry.trim())
      .filter((entry): entry is MemexSocialOperation =>
        ALL_OPERATIONS.includes(entry as MemexSocialOperation),
      ),
  );
  return supportedOperations.filter((operation) => requested.has(operation));
}

function normalizeBaseUrl(value: string): string {
  return value.replace(/\/+$/, "");
}

export function mapHttpError(
  response: Response,
  operation: MemexSocialOperation,
): SocialContentProviderError {
  const retryAfter = Number(response.headers.get("retry-after") ?? "");
  const retryAfterSeconds =
    Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : undefined;
  const code: SocialContentProviderError["code"] =
    response.status === 401 || response.status === 403
      ? "authentication_failed"
      : response.status === 404
        ? "not_found"
        : response.status === 422
          ? "unsupported_operation"
          : response.status === 429
            ? "rate_limited"
            : "provider_unavailable";
  return new SocialContentProviderError({
    code,
    message: `Social-content provider failed ${operation} (${response.status})`,
    retryAfterSeconds,
  });
}

const contentOperations = {
  twitter: "x-post",
  twitterProfile: "x-profile",
  youtube: "youtube-video",
  youtubeShorts: "youtube-video",
  tiktok: "tiktok-post",
  instagram: "instagram-post",
  instagramProfile: "instagram-profile",
  facebook: "facebook-post",
  linkedin: "linkedin-post",
  linkedinCompany: "linkedin-company",
  linkedinProfile: "linkedin-profile",
  reddit: "reddit-post",
  rumble: "rumble-video",
} satisfies Record<ContentApiContentType, MemexSocialOperation>;

export function usesGarden(
  config: SocialContentProviderConfig,
  type: ContentApiContentType,
) {
  const operation = contentOperations[type];
  const provider = getOperationConfig(config, operation);
  return (
    provider.source === "memex-garden" &&
    provider.operations.includes(operation)
  );
}

export function getOperationConfig(
  config: SocialContentProviderConfig,
  operation: MemexSocialOperation,
): SocialContentProviderConfig {
  return config.platforms?.[operation.split("-")[0]] ?? config;
}

export function resolveSocialContentProviderConfig(
  readEnvironment: EnvironmentReader = (key) => process.env[key],
): SocialContentProviderConfig {
  const config = resolveProvider(readEnvironment, "MEMEX_SOCIAL_PROVIDER_MODE");
  const allowList = readEnvironment("MEMEX_SOCIAL_PROVIDER_OPERATIONS");
  if (allowList?.trim()) config.allowedOperations = parseOperations(allowList);
  for (const platform of new Set(
    ALL_OPERATIONS.map((operation) => operation.split("-")[0]),
  )) {
    const key = `MEMEX_SOCIAL_${platform.toUpperCase()}_PROVIDER_MODE`;
    if (!readEnvironment(key)?.trim()) continue;
    const provider = resolveProvider(readEnvironment, key);
    if (provider.mode === "x" && platform !== "x") {
      throw new SocialContentProviderError({
        code: "not_configured",
        message: `${key} cannot use X`,
      });
    }
    (config.platforms ??= {})[platform] = provider;
  }
  return config;
}

function resolveProvider(
  readEnvironment: EnvironmentReader,
  key: string,
): SocialContentProviderConfig {
  const selected = readEnvironment(key)?.trim() || "memex";
  const mode = MEMEX_SOCIAL_PROVIDER_MODES.find((value) => value === selected);
  if (!mode) {
    throw new SocialContentProviderError({
      code: "not_configured",
      message: `${key} must be one of ${MEMEX_SOCIAL_PROVIDER_MODES.join(", ")}`,
    });
  }
  const timeout = Number(
    readEnvironment("MEMEX_SOCIAL_PROVIDER_TIMEOUT_MS") ?? "",
  );
  const requestTimeoutMs =
    Number.isFinite(timeout) && timeout > 0
      ? Math.trunc(timeout)
      : DEFAULT_REQUEST_TIMEOUT_MS;
  const configuredOperations = readEnvironment(
    "MEMEX_SOCIAL_PROVIDER_OPERATIONS",
  );

  if (mode === "rapidapi" || mode === "x" || mode === "public") {
    const keyName = mode === "rapidapi" ? "RAPIDAPI_KEY" : "X_API_BEARER_TOKEN";
    const apiKey =
      mode === "public" ? "" : (readEnvironment(keyName)?.trim() ?? "");
    if (mode !== "public" && !apiKey) {
      throw new SocialContentProviderError({
        code: "not_configured",
        message: `${keyName} is required for ${key}=${mode}`,
      });
    }
    const supported: MemexSocialOperation[] =
      mode === "public"
        ? [
            "linkedin-profile",
            "linkedin-company",
            "linkedin-post",
            "rumble-channel",
            "substack-publication-search",
          ]
        : mode === "rapidapi"
          ? [...rapidApiOperations, "x-post", "x-profile", "rumble-channel"]
          : ["x-post", "x-profile", "x-authenticated-profile"];
    return {
      mode,
      apiKey,
      baseUrl: "",
      requestTimeoutMs,
      operations: parseOperations(configuredOperations, supported),
    };
  }

  if (mode === "socialcrawl") {
    const apiKey = readEnvironment("SOCIALCRAWL_API_KEY")?.trim() ?? "";
    if (!apiKey) {
      throw new SocialContentProviderError({
        code: "not_configured",
        message: `SOCIALCRAWL_API_KEY is required when ${key}=${mode}`,
      });
    }
    return {
      mode,
      apiKey,
      baseUrl: normalizeBaseUrl(
        readEnvironment("SOCIALCRAWL_BASE_URL")?.trim() ||
          DEFAULT_SOCIALCRAWL_URL,
      ),
      requestTimeoutMs,
      operations: parseOperations(configuredOperations, SOCIALCRAWL_OPERATIONS),
    };
  }

  if (mode === "memex" || mode === "custom") {
    const apiKey =
      readEnvironment(
        mode === "custom" ? "MEMEX_SOCIAL_CUSTOM_KEY" : "MEMEX_SOCIAL_API_KEY",
      )?.trim() ?? "";
    const baseUrl = normalizeBaseUrl(
      readEnvironment(
        mode === "custom" ? "MEMEX_SOCIAL_CUSTOM_URL" : "MEMEX_SOCIAL_API_URL",
      )?.trim() ?? "",
    );
    if (mode === "custom") {
      if (
        !apiKey ||
        !baseUrl ||
        !URL.canParse(baseUrl) ||
        !["http:", "https:"].includes(new URL(baseUrl).protocol)
      )
        throw new SocialContentProviderError({
          code: "not_configured",
          message:
            "A custom social provider requires MEMEX_SOCIAL_CUSTOM_URL and MEMEX_SOCIAL_CUSTOM_KEY",
        });
      return {
        mode,
        apiKey,
        baseUrl,
        requestTimeoutMs,
        operations: parseOperations(
          configuredOperations,
          MEMEX_OPERATIONS.filter(
            (operation) => operation !== "x-authenticated-profile",
          ),
        ),
      };
    }
    const rapidApiHost =
      readEnvironment("MEMEX_SOCIAL_RAPIDAPI_HOST")?.trim() || undefined;
    if (!apiKey || !(baseUrl || rapidApiHost)) {
      return {
        mode,
        source: "memex-garden",
        apiKey: "",
        baseUrl: "",
        requestTimeoutMs,
        operations: parseOperations(
          configuredOperations,
          MEMEX_GARDEN_OPERATIONS,
        ),
      };
    }
    return {
      mode,
      source: "bundler",
      apiKey,
      baseUrl,
      rapidApiHost,
      requestTimeoutMs,
      operations: parseOperations(configuredOperations, MEMEX_OPERATIONS),
    };
  }

  return {
    mode,
    apiKey: "",
    baseUrl: "",
    requestTimeoutMs,
    operations: [],
  };
}
