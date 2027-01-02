import { Effect } from "effect";
import { combineSignals } from "@app/common/features/core/utils/combine-signals";
import type { MemexSocialOperation } from "@app/common/features/self-hosting/types";
import { attempt, attemptSync } from "~/features/core/utils/attempt";
import { mapHttpError, SocialContentProviderError } from "./provider-config";
import {
  isRapidApiOperation,
  rapidApiUrl,
  type RapidApiOperation,
} from "./rapidapi";
import { readRapidApiPayload, youtubeChannelId } from "./rapidapi-payload";
import { memexProviderRequest } from "./requests";

export function acquireRapidApi(
  transport: typeof fetch,
  operations: readonly MemexSocialOperation[],
  operation: MemexSocialOperation,
  input: Record<string, string>,
  apiKey: string,
  signal: AbortSignal,
): Effect.Effect<unknown, unknown> {
  const request = (
    name: RapidApiOperation,
    query: Record<string, string | undefined>,
  ) =>
    Effect.gen(function* () {
      if (!operations.includes(name)) {
        return yield* Effect.fail(
          new SocialContentProviderError({
            code: "unsupported_operation",
            message: `This server does not allow ${name}`,
          }),
        );
      }
      const url = rapidApiUrl(name, query);
      const response = yield* attempt((effectSignal) =>
        transport(url, {
          headers: {
            "x-rapidapi-key": apiKey,
            "x-rapidapi-host": url.hostname,
          },
          redirect: "error",
          signal: combineSignals(signal, effectSignal),
        }),
      );
      if (!response.ok) return yield* Effect.fail(mapHttpError(response, name));
      const raw = yield* Effect.tryPromise({
        try: () => response.json(),
        catch: () =>
          new SocialContentProviderError({
            code: "invalid_response",
            message: `RapidAPI returned invalid JSON for ${name}`,
          }),
      });
      return yield* attemptSync(() => readRapidApiPayload(name, raw));
    });

  const searchChannels = (query: string | undefined) =>
    request("youtube-channel-search", {
      query,
      type: "channel",
      sort_by: "relevance",
    });

  return Effect.gen(function* () {
    if (!isRapidApiOperation(operation)) {
      return yield* Effect.fail(
        new SocialContentProviderError({
          code: "unsupported_operation",
          message: `RapidAPI does not support ${operation}`,
        }),
      );
    }
    const query: Record<string, string | undefined> = yield* attemptSync(
      () => memexProviderRequest(operation, input).query ?? {},
    );
    switch (operation) {
      case "instagram-profile":
        return yield* request(operation, {
          url: `https://www.instagram.com/${encodeURIComponent(query.username!)}/`,
        });
      case "youtube-channel-search":
        return yield* searchChannels(query.query);
      case "youtube-channel-videos":
        return yield* request(operation, {
          id: query.channelId,
          forUsername: query.handle,
          sort_by: query.sort,
          token: query.continuationToken,
        });
      case "youtube-channel": {
        if (query.channelId)
          return yield* request(operation, { id: query.channelId });
        const handle = query.handle!;
        const search = yield* searchChannels(handle);
        const id = yield* attemptSync(() => youtubeChannelId(search, handle));
        return yield* request(operation, { id });
      }
      default:
        return yield* request(operation, query);
    }
  });
}
