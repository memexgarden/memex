import {
  resolveSocialContentProviderConfig,
  getOperationConfig,
  ALL_OPERATIONS,
  SocialContentProviderError,
  type EnvironmentReader,
} from "./utils/provider-config";

export function isSocialProviderUnavailableConfigError(
  error: unknown,
): boolean {
  return (
    error instanceof SocialContentProviderError &&
    (error.code === "not_configured" || error.code === "unsupported_operation")
  );
}

export function getSocialContentProviderCapabilities(
  readEnvironment?: EnvironmentReader,
): MemexSocialProviderCapabilities {
  const config = resolveSocialContentProviderConfig(readEnvironment);
  const operations = ALL_OPERATIONS.filter((operation) =>
    getOperationConfig(config, operation).operations.includes(operation),
  );
  const configured = operations.length > 0;

  return {
    mode: config.mode,
    ...(config.platforms
      ? {
          platforms: Object.fromEntries(
            Object.entries(config.platforms).map(([platform, provider]) => [
              platform,
              provider.mode,
            ]),
          ),
        }
      : {}),
    operations,
    configured,
  };
}

import type { Effect } from "effect";
import type { ProviderResponseRecording } from "@app/common/features/content-api/types";
import type {
  MemexSocialProviderCapabilities,
  MemexSocialProviderMode,
  MemexSocialOperation,
} from "@app/common/features/self-hosting/types";
import type { RumbleServiceInterface } from "../rumble/types";
import type {
  YoutubeChannelServiceInterface,
  YoutubeTranscriptServiceInterface,
} from "../youtube/types";

export type SocialContentProviderAcquireOptions = {
  upstreamBearerToken?: string;
  userBearerToken?: string;
};

/** A stop of the Effect also stops the provider request. */
export type AcquireSocialContentEffect = (
  operation: MemexSocialOperation,
  input: Record<string, string>,
  options?: SocialContentProviderAcquireOptions,
) => Effect.Effect<unknown, unknown>;

/** The platform services that the social provider supplies by itself. */
export type SocialContentPlatformServiceInterface = Pick<
  RumbleServiceInterface,
  "fetchVideo" | "fetchChannel"
> &
  YoutubeChannelServiceInterface &
  Required<YoutubeTranscriptServiceInterface>;

/**
 * Records what the social provider answered while memex.garden fetches a URL,
 * and answers from that recording while another server saves the same URL.
 */
export type ReplayRecording = ProviderResponseRecording & {
  managedModes?: Partial<Record<MemexSocialOperation, MemexSocialProviderMode>>;
};
export interface ProviderResponseTape {
  acquireThroughTape: (
    operation: MemexSocialOperation,
    input: Record<string, string>,
    live: () => Effect.Effect<unknown, unknown>,
    route?: { mode: MemexSocialProviderMode; replay: boolean },
  ) => Effect.Effect<unknown, unknown>;
  /** The mode whose answers the provider gives now: the recording's during a replay. */
  currentProviderMode: (
    configuredMode: MemexSocialProviderMode,
    operation?: MemexSocialOperation,
  ) => MemexSocialProviderMode;
  isReplayingProviderResponses: () => boolean;
  recordProviderResponses: <T>(
    providerMode: MemexSocialProviderMode,
    run: (signal: AbortSignal) => Promise<T>,
  ) => Effect.Effect<
    { result: T; recording: ProviderResponseRecording },
    unknown
  >;
  replayProviderResponses: <T>(
    recording: ReplayRecording,
    run: () => Promise<T>,
  ) => Promise<T>;
}

/**
 * Where mode `memex` gets its content: the bundler that memex.garden
 * configures by env, or memex.garden's content API, paid with the
 * memex.garden account of the server.
 */
export type MemexSocialSource = "bundler" | "memex-garden";
