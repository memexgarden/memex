import { Effect, Exit } from "effect";
import type { MemexSocialOperation } from "@app/common/features/self-hosting/types";
import { attemptSync } from "~/features/core/utils/attempt";
import {
  SocialContentProviderError,
  getOperationConfig,
  mapHttpError,
  type SocialContentProviderConfig,
} from "../utils/provider-config";
import {
  toRumbleVideoData,
  toRumbleChannelData,
} from "../utils/rumble-payload";
import {
  youtubeChannelInput,
  normalizeYoutubeChannel,
} from "../utils/youtube-channel-payload";
import {
  normalizeYoutubeAudio,
  normalizeYoutubeVideo,
  normalizeTranscript,
} from "../utils/youtube-transcript-payload";

import type {
  ProviderResponseTape,
  SocialContentProviderAcquireOptions,
  AcquireSocialContentEffect,
} from "../types";
import { acquirePublicContent } from "../utils/public-content";
import {
  fetchRapidXPost,
  fetchRapidXProfile,
  type RapidXConfig,
} from "../utils/rapid-x";
import type { SocialContentProviderServiceInterface } from "./types";
import { acquireRapidApi } from "../utils/rapidapi-request";
import { postId, acquireOfficialX } from "../utils/x-content";
import { combineSignals } from "@app/common/features/core/utils/combine-signals";
import { youtubeUrl, asRecord } from "../utils/payload-helpers";
import { operationInput, memexProviderRequest } from "../utils/requests";

function unwrapProviderPayload(payload: unknown): unknown {
  const envelope = asRecord(payload);
  if (!envelope) {
    throw new SocialContentProviderError({
      code: "invalid_response",
      message: "Social-content provider returned a non-object response",
    });
  }
  if (envelope.success === false) {
    throw new SocialContentProviderError({
      code: "provider_unavailable",
      message: "Social-content provider rejected the request",
    });
  }
  if (envelope.data != null) {
    const data = asRecord(envelope.data);
    return data && envelope.paging != null
      ? { ...data, paging: envelope.paging }
      : envelope.data;
  }
  return envelope.result ?? envelope;
}

export class SocialContentProviderService implements SocialContentProviderServiceInterface {
  constructor(
    private readonly deps: {
      config: SocialContentProviderConfig;
      responseTape: Pick<ProviderResponseTape, "acquireThroughTape"> &
        Partial<Pick<ProviderResponseTape, "isReplayingProviderResponses">>;
      fetchX?: typeof fetch;
      fetchRapidApi?: typeof fetch;
      rapidX?: RapidXConfig;
      publicPages?: Parameters<typeof acquirePublicContent>[2];
    },
  ) {}

  private selectOperationConfig(
    operation: MemexSocialOperation,
    options?: Pick<SocialContentProviderAcquireOptions, "userBearerToken">,
  ): SocialContentProviderConfig {
    const selected = getOperationConfig(this.deps.config, operation);
    const xRequest =
      operation.startsWith("x-") &&
      selected.mode !== "disabled" &&
      (this.deps.config.allowedOperations?.includes(operation) ?? true);
    // User credentials are only ever sent to X.
    return xRequest && options?.userBearerToken !== undefined
      ? {
          ...selected,
          mode: "x" as const,
          source: undefined,
          apiKey: options.userBearerToken,
          operations: [operation],
        }
      : selected;
  }

  readonly isOperationConfigured: SocialContentProviderServiceInterface["isOperationConfigured"] =
    (operation, options) => {
      if (this.deps.responseTape.isReplayingProviderResponses?.()) {
        return true;
      }
      if (
        this.deps.config.allowedOperations &&
        !this.deps.config.allowedOperations.includes(operation)
      ) {
        return false;
      }
      const config = this.selectOperationConfig(operation, options);
      return (
        config.mode !== "disabled" && config.operations.includes(operation)
      );
    };

  readonly fetchVideo: SocialContentProviderServiceInterface["fetchVideo"] = (
    videoUrl,
  ) =>
    this.acquire("rumble-video", { url: videoUrl }).pipe(
      Effect.flatMap((payload) =>
        attemptSync(() => toRumbleVideoData(payload)),
      ),
    );

  readonly fetchChannel: SocialContentProviderServiceInterface["fetchChannel"] =
    (channelUrl) =>
      this.acquire("rumble-channel", { url: channelUrl }).pipe(
        Effect.flatMap((payload) =>
          attemptSync(() => toRumbleChannelData(payload)),
        ),
      );

  readonly fetchChannelInfo: SocialContentProviderServiceInterface["fetchChannelInfo"] =
    (channelIdentifier) =>
      attemptSync(() => youtubeChannelInput(channelIdentifier)).pipe(
        Effect.flatMap((input) => this.acquire("youtube-channel", input)),
        Effect.flatMap((payload) =>
          attemptSync(() => normalizeYoutubeChannel(payload)),
        ),
      );

  readonly fetchVideoInfo: SocialContentProviderServiceInterface["fetchVideoInfo"] =
    (videoId) =>
      this.acquire("youtube-video", { url: youtubeUrl(videoId) }).pipe(
        Effect.flatMap((payload) =>
          attemptSync(() => normalizeYoutubeVideo(payload, videoId)),
        ),
      );

  readonly fetchTranscript: SocialContentProviderServiceInterface["fetchTranscript"] =
    (videoId, language) =>
      this.acquire("youtube-transcript", {
        url: youtubeUrl(videoId),
        language,
      }).pipe(
        Effect.flatMap((payload) =>
          attemptSync(() => normalizeTranscript(payload)),
        ),
      );

  readonly fetchAudio: SocialContentProviderServiceInterface["fetchAudio"] = (
    videoId,
  ) =>
    this.acquire("youtube-audio", { url: youtubeUrl(videoId) }).pipe(
      Effect.flatMap((payload) =>
        attemptSync(() => normalizeYoutubeAudio(payload)),
      ),
    );

  readonly acquire: AcquireSocialContentEffect = (
    operation: MemexSocialOperation,
    input: Record<string, string>,
    options?: SocialContentProviderAcquireOptions,
  ) => {
    const { deps } = this;
    const config = this.selectOperationConfig(operation, options);
    return deps.responseTape.acquireThroughTape(
      operation,
      input,
      () => this.acquireLiveEffect(config, operation, input, options),
      {
        mode: config.mode,
        replay:
          config.source === "memex-garden" &&
          config.operations.includes(operation),
      },
    );
  };

  private acquireLiveEffect(
    config: SocialContentProviderConfig,
    operation: MemexSocialOperation,
    input: Record<string, string>,
    options?: SocialContentProviderAcquireOptions,
  ): Effect.Effect<unknown, SocialContentProviderError> {
    const { deps } = this;
    return Effect.gen({ self: this }, function* () {
      if (
        deps.config.allowedOperations &&
        !deps.config.allowedOperations.includes(operation)
      ) {
        return yield* Effect.fail(
          new SocialContentProviderError({
            code: "unsupported_operation",
            message: `This server does not allow ${operation}`,
          }),
        );
      }
      if (config.source === "memex-garden") {
        return yield* Effect.fail(
          new SocialContentProviderError({
            code: "not_configured",
            message:
              "This server gets social content from memex.garden only while it saves or fetches a URL. Connect a memex.garden account in the server settings, or set a social provider of its own.",
          }),
        );
      }
      if (config.mode === "disabled") {
        return yield* Effect.fail(
          new SocialContentProviderError({
            code: "not_configured",
            message: "Social-content acquisition is not configured",
          }),
        );
      }
      if (!config.operations.includes(operation)) {
        return yield* Effect.fail(
          new SocialContentProviderError({
            code: "unsupported_operation",
            message: `The configured provider does not support ${operation}`,
          }),
        );
      }

      // Let the boundary apply an already-aborted owner signal before fetch.
      yield* Effect.yieldNow;
      return yield* Effect.acquireUseRelease(
        Effect.sync(() => new AbortController()),
        (controller) =>
          Effect.gen({ self: this }, function* () {
            if (
              config.mode === "public" ||
              (config.mode === "socialcrawl" &&
                operation === "linkedin-profile") ||
              (config.mode === "rapidapi" && operation === "rumble-channel")
            ) {
              if (!deps.publicPages)
                return yield* Effect.fail(
                  new SocialContentProviderError({
                    code: "not_configured",
                    message: "Public page acquisition is unavailable",
                  }),
                );
              return yield* acquirePublicContent(
                operation,
                input,
                deps.publicPages,
              );
            }
            if (config.mode === "rapidapi" && operation.startsWith("x-")) {
              if (!deps.rapidX)
                return yield* Effect.fail(
                  new SocialContentProviderError({
                    code: "not_configured",
                    message: "RapidAPI X acquisition is unavailable",
                  }),
                );
              const client = {
                ...deps.rapidX,
                transport: deps.fetchRapidApi ?? fetch,
              };
              if (operation === "x-post") {
                const id = yield* attemptSync(() => postId(input));
                return yield* fetchRapidXPost(client, id);
              }
              return yield* fetchRapidXProfile(client, input.handle ?? "");
            }
            return yield* this.request(
              config,
              operation,
              input,
              controller.signal,
              options,
            );
          }).pipe(
            Effect.mapError((error) => {
              if (error instanceof SocialContentProviderError) return error;
              return new SocialContentProviderError({
                code: "provider_unavailable",
                message: `Social-content provider request failed for ${operation}`,
                cause: error,
              });
            }),
          ),
        (controller, exit) =>
          Effect.sync(() => {
            // The fetch Effect finishes at headers. Its body can still be open.
            if (Exit.isFailure(exit)) controller.abort();
          }),
      ).pipe(
        Effect.timeout(config.requestTimeoutMs),
        Effect.mapError((error) =>
          error instanceof SocialContentProviderError
            ? error
            : new SocialContentProviderError({
                code: "provider_unavailable",
                message: `Social-content provider timed out after ${config.requestTimeoutMs}ms`,
                cause: error,
              }),
        ),
      );
    });
  }

  private request(
    config: SocialContentProviderConfig,
    operation: MemexSocialOperation,
    input: Record<string, string>,
    signal: AbortSignal,
    options?: SocialContentProviderAcquireOptions,
  ) {
    return Effect.gen({ self: this }, function* () {
      if (config.mode === "x") {
        if (
          operation === "x-authenticated-profile" &&
          options?.userBearerToken === undefined
        ) {
          return yield* Effect.fail(
            new SocialContentProviderError({
              code: "authentication_failed",
              message: "An X account token is required",
            }),
          );
        }
        return yield* acquireOfficialX(
          operation,
          input,
          config.apiKey,
          this.deps.fetchX ?? fetch,
        );
      }
      if (config.mode === "rapidapi") {
        return yield* acquireRapidApi(
          this.deps.fetchRapidApi ?? fetch,
          config.operations,
          operation,
          input,
          config.apiKey,
          signal,
        );
      }
      if (
        operation === "x-profile" &&
        input.userId &&
        config.mode === "socialcrawl"
      )
        return yield* Effect.fail(
          new SocialContentProviderError({
            code: "unsupported_operation",
            message: "SocialCrawl requires an X handle",
          }),
        );
      const response =
        config.mode === "socialcrawl"
          ? yield* this.fetchSocialCrawl(config, operation, input, signal)
          : yield* this.fetchMemex(config, operation, input, signal, options);
      if (!response.ok) {
        return yield* Effect.fail(mapHttpError(response, operation));
      }
      const body = yield* Effect.tryPromise({
        try: () => response.text(),
        catch: (error) => error,
      });
      return yield* Effect.try({
        try: () => unwrapProviderPayload(JSON.parse(body)),
        catch: (error) => {
          if (error instanceof SocialContentProviderError) return error;
          // JSON.parse can quote private response text in the cause.
          if (error instanceof SyntaxError) error.message = "Invalid JSON";
          return new SocialContentProviderError({
            code: "invalid_response",
            message: `Social-content provider returned invalid JSON for ${operation}`,
            cause: error,
          });
        },
      });
    });
  }

  private fetchSocialCrawl(
    config: SocialContentProviderConfig,
    operation: MemexSocialOperation,
    input: Record<string, string>,
    signal: AbortSignal,
  ): Effect.Effect<Response, unknown> {
    return Effect.gen(function* () {
      const url = yield* Effect.try({
        try: () => {
          const route = operationInput(operation, input);
          const nextUrl = new URL(route.path, `${config.baseUrl}/`);
          for (const [key, value] of Object.entries(route.query)) {
            if (value) {
              nextUrl.searchParams.set(key, value);
            }
          }
          return nextUrl;
        },
        catch: (error) => error,
      });
      return yield* Effect.tryPromise({
        try: (effectSignal) =>
          fetch(url, {
            redirect: "error",
            headers: { "x-api-key": config.apiKey },
            signal: combineSignals(signal, effectSignal),
          }),
        catch: (error) => error,
      });
    });
  }

  private fetchMemex(
    config: SocialContentProviderConfig,
    operation: MemexSocialOperation,
    input: Record<string, string>,
    signal: AbortSignal,
    options?: SocialContentProviderAcquireOptions,
  ): Effect.Effect<Response, unknown> {
    return Effect.gen(function* () {
      if (!config.baseUrl && !config.rapidApiHost) {
        return yield* Effect.fail(
          new SocialContentProviderError({
            code: "not_configured",
            message: "Memex social API URL is missing",
          }),
        );
      }
      const prepared = yield* Effect.try({
        try: () => {
          const request = memexProviderRequest(operation, input);
          const requestBaseUrl = config.rapidApiHost
            ? `https://${config.rapidApiHost}`
            : config.baseUrl;
          const url = new URL(request.path, `${requestBaseUrl}/`);
          for (const [key, value] of Object.entries(request.query ?? {})) {
            if (value) {
              url.searchParams.set(key, value);
            }
          }
          const headers: Record<string, string> = {
            "idempotency-key": crypto.randomUUID(),
          };
          if (config.rapidApiHost) {
            headers["x-rapidapi-key"] = config.apiKey;
            headers["x-rapidapi-host"] = config.rapidApiHost;
          } else {
            headers.authorization = `Bearer ${config.apiKey}`;
          }
          if (request.body) {
            headers["content-type"] = "application/json";
          }
          const upstreamBearerToken = options?.upstreamBearerToken?.trim();
          if (config.mode === "memex" && upstreamBearerToken) {
            headers["x-upstream-bearer-token"] = upstreamBearerToken;
          }
          return { url, request, headers };
        },
        catch: (error) => error,
      });
      return yield* Effect.tryPromise({
        try: (effectSignal) =>
          fetch(prepared.url, {
            redirect: "error",
            method: prepared.request.method,
            headers: prepared.headers,
            ...(prepared.request.body
              ? { body: JSON.stringify(prepared.request.body) }
              : {}),
            signal: combineSignals(signal, effectSignal),
          }),
        catch: (error) => error,
      });
    });
  }
}
