import { Effect } from "effect";
import type { TwitterAuthenticatedUserProfile } from "../../twitter/services/types";
import { fetchTextWithRateLimitRetryEffect } from "./x-transport";
import { mapHttpError, SocialContentProviderError } from "./provider-config";
import { parseTwitterProfilePayload } from "./parse-twitter-profile-payload";
import {
  normalizeTwttrApiTweetPayload,
  normalizeTwttrApiUserPayload,
} from "../../core/utils/normalize-twttrapi-payload";
const TWITTER_RAPID_API_HOST = "twttrapi.p.rapidapi.com";

export type RapidXConfig = { rapidApiKey?: string; requestTimeoutMs?: number };

type RapidXRequest = RapidXConfig & { transport: typeof fetch };

function requestRapidX(
  deps: RapidXRequest,
  operation: "x-profile" | "x-post",
  value: string,
) {
  return Effect.gen(function* () {
    const apiKey = deps.rapidApiKey?.trim();
    if (!apiKey)
      return yield* Effect.fail(
        new Error("RAPIDAPI_KEY is required for RapidAPI X acquisition"),
      );
    const isPost = operation === "x-post";
    const route = isPost ? "get-tweet?tweet_id" : "get-user?username";
    const { response, responseText } = yield* fetchTextWithRateLimitRetryEffect(
      deps.transport,
      deps.requestTimeoutMs,
      {
        url: `https://${TWITTER_RAPID_API_HOST}/${route}=${encodeURIComponent(value)}`,
        options: {
          method: "GET",
          headers: {
            "x-rapidapi-key": apiKey,
            "x-rapidapi-host": TWITTER_RAPID_API_HOST,
            "Content-Type": "application/json",
          },
        },
        timeoutErrorMessage: (timeoutMs) =>
          `Twitter RapidAPI ${isPost ? "fetchTweet" : "profile"} request timed out after ${timeoutMs}ms`,
      },
    );
    if (!response.ok)
      return yield* Effect.fail(mapHttpError(response, operation));
    return yield* Effect.try({
      try: () => JSON.parse(responseText) as unknown,
      catch: (error) => error,
    });
  });
}

export function fetchRapidXPost(deps: RapidXRequest, id: string) {
  return requestRapidX(deps, "x-post", id).pipe(
    Effect.flatMap((raw) =>
      Effect.try({
        try: () => normalizeTwttrApiTweetPayload(raw),
        catch: (error) => error,
      }),
    ),
  );
}

export function fetchRapidXProfile(
  deps: RapidXRequest,
  username: string,
): Effect.Effect<TwitterAuthenticatedUserProfile, unknown> {
  return Effect.gen(function* () {
    const handle = username.trim().replace(/^@/, "");
    if (!handle)
      return yield* Effect.fail(
        new SocialContentProviderError({
          code: "unsupported_operation",
          message: "RapidAPI requires an X handle for profile lookups",
        }),
      );
    const raw = yield* requestRapidX(deps, "x-profile", handle);
    const parsed = yield* Effect.try({
      try: () => parseTwitterProfilePayload(normalizeTwttrApiUserPayload(raw)),
      catch: (error) => error,
    });
    return {
      id: parsed.author_id,
      name: parsed.author_name,
      username: parsed.author_handle,
      description: parsed.description,
      bioLinks: parsed.bio_links,
      profileImageUrl:
        parsed.media.find((entry) => entry.type === "avatar")?.original_url ??
        null,
      profileBannerUrl:
        parsed.media.find((entry) => entry.type === "banner")?.original_url ??
        null,
    };
  });
}
