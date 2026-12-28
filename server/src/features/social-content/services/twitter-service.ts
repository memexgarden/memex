import type { DirectTwitterServiceInterface } from "./types";
import type { SaveContentProvider } from "@app/common/features/page-interactions/handlers/types";
import { Effect } from "effect";
import { fetchRapidXPost, fetchRapidXProfile } from "../utils/rapid-x";
import {
  withRequestTimeoutEffect,
  fetchTextWithRateLimitRetryEffect,
} from "../utils/x-transport";
import type {
  TwitterAuthenticatedUserProfile,
  TwitterBroadcast,
  TwitterRemoteImageAsset,
} from "../../twitter/services/types";
import { X_API_BASE_URL } from "../utils/x-api";

// Public application identifier used by X's unauthenticated web player.
const X_GUEST_BEARER_TOKEN =
  "AAAAAAAAAAAAAAAAAAAAANRILgAAAAAAnNwIzUejRCOuH5E6I8xnZz4puTs%3D1Zv7ttfk8LF81IUq16cHjhLTvJu4FA33AGWWjCpTnA";
// X answers 404 to guest and broadcast requests without a browser User-Agent.
const X_BROWSER_USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36";
const TWITTER_IMAGE_FETCH_HEADERS = {
  Accept: "image/webp,image/*,*/*;q=0.8",
  "User-Agent": X_BROWSER_USER_AGENT,
};

export class TwitterService implements DirectTwitterServiceInterface {
  constructor(
    private readonly deps: {
      rapidApiKey?: string;
      requestTimeoutMs?: number;
    },
  ) {}

  fetchRemoteImageAssetEffect(
    sourceUrl: string,
  ): Effect.Effect<TwitterRemoteImageAsset, unknown> {
    return withRequestTimeoutEffect(
      this.deps.requestTimeoutMs,
      (timeoutMs) => `Twitter image request timed out after ${timeoutMs}ms`,
      (signal) =>
        Effect.gen(function* () {
          const response = yield* Effect.tryPromise({
            try: () =>
              fetch(sourceUrl, {
                headers: TWITTER_IMAGE_FETCH_HEADERS,
                signal,
              }),
            catch: (error) => error,
          });
          if (!response.ok) {
            yield* Effect.tryPromise({
              try: () => response.body?.cancel() ?? Promise.resolve(),
              catch: () => undefined,
            }).pipe(Effect.ignore);
            return yield* Effect.fail(
              new Error(
                `Failed to fetch remote Twitter image asset (status ${response.status})`,
              ),
            );
          }

          const buffer = yield* Effect.tryPromise({
            try: () => response.arrayBuffer(),
            catch: (error) => error,
          });
          return {
            bytes: new Uint8Array(buffer),
            contentType:
              response.headers.get("content-type")?.split(";")[0]?.trim() ||
              "application/octet-stream",
          };
        }),
    );
  }

  fetchBroadcastEffect(
    broadcastId: string,
  ): Effect.Effect<TwitterBroadcast, unknown> {
    return Effect.gen({ self: this }, function* () {
      const request = (
        path: string,
        guestToken?: string,
      ): Effect.Effect<Record<string, unknown>, unknown> =>
        Effect.gen({ self: this }, function* () {
          const { response, responseText } =
            yield* fetchTextWithRateLimitRetryEffect(
              fetch,
              this.deps.requestTimeoutMs,
              {
                url: `${X_API_BASE_URL}/1.1/${path}`,
                options: {
                  method: guestToken ? "GET" : "POST",
                  headers: {
                    Authorization: `Bearer ${X_GUEST_BEARER_TOKEN}`,
                    "User-Agent": X_BROWSER_USER_AGENT,
                    ...(guestToken ? { "x-guest-token": guestToken } : {}),
                  },
                },
                timeoutErrorMessage: (timeoutMs) =>
                  `X broadcast request timed out after ${timeoutMs}ms`,
              },
            );
          if (!response.ok) {
            return yield* Effect.fail(
              new Error(
                `Failed to fetch X broadcast ${broadcastId} (status ${response.status})`,
              ),
            );
          }
          return yield* Effect.try({
            try: () => JSON.parse(responseText) as Record<string, unknown>,
            catch: (error) => error,
          });
        });

      const guest = yield* request("guest/activate.json");
      if (typeof guest.guest_token !== "string" || !guest.guest_token) {
        return yield* Effect.fail(
          new Error("X did not return a broadcast guest token"),
        );
      }
      const payload = yield* request(
        `broadcasts/show.json?ids=${encodeURIComponent(broadcastId)}`,
        guest.guest_token,
      );
      const broadcasts = payload.broadcasts as
        Record<string, Record<string, unknown>> | undefined;
      const broadcast = broadcasts?.[broadcastId];
      if (!broadcast || typeof broadcast.media_key !== "string") {
        return yield* Effect.fail(
          new Error(`X broadcast ${broadcastId} is unavailable`),
        );
      }
      const stream = yield* request(
        `live_video_stream/status/${encodeURIComponent(broadcast.media_key)}`,
        guest.guest_token,
      );
      const source = stream.source as Record<string, unknown> | undefined;
      const playbackUrl = source?.noRedirectPlaybackUrl ?? source?.location;
      if (typeof playbackUrl !== "string" || !playbackUrl) {
        return yield* Effect.fail(
          new Error(`X broadcast ${broadcastId} has no playback URL`),
        );
      }
      const startMs = Number(broadcast.start_ms);
      const endMs = Number(broadcast.end_ms);
      return {
        state: typeof broadcast.state === "string" ? broadcast.state : "",
        availableForReplay: broadcast.available_for_replay === true,
        playbackUrl,
        ...(Number.isFinite(startMs) &&
        Number.isFinite(endMs) &&
        endMs > startMs
          ? { duration: (endMs - startMs) / 1000 }
          : {}),
      };
    });
  }

  fetchTweetEffect(
    tweetId: string,
    params?: {
      bearerToken?: string;
      provider?: SaveContentProvider;
    },
  ): Effect.Effect<unknown, unknown> {
    return params?.provider === "rapidapi"
      ? fetchRapidXPost({ ...this.deps, transport: fetch }, tweetId)
      : Effect.fail(
          new Error(
            `Twitter post acquisition for ${tweetId} must be supplied by the configured social-provider adapter`,
          ),
        );
  }

  resolveTcoUrlEffect(url: string): Effect.Effect<string, unknown> {
    return Effect.gen({ self: this }, function* () {
      const parsedUrl = yield* Effect.try({
        try: () => new URL(url),
        catch: (error) => error,
      });
      if (!["t.co", "www.t.co"].includes(parsedUrl.hostname.toLowerCase())) {
        return yield* Effect.fail(new Error("URL is not a t.co URL"));
      }

      return yield* withRequestTimeoutEffect(
        this.deps.requestTimeoutMs,
        (timeoutMs) =>
          `Twitter resolveTcoUrl request timed out after ${timeoutMs}ms`,
        (signal) =>
          Effect.gen(function* () {
            const response = yield* Effect.tryPromise({
              try: () =>
                fetch(parsedUrl.toString(), {
                  method: "GET",
                  redirect: "follow",
                  signal,
                }),
              catch: (error) => error,
            });
            yield* Effect.tryPromise({
              try: () => response.body?.cancel() ?? Promise.resolve(),
              catch: () => undefined,
            }).pipe(Effect.ignore);
            return response.url || parsedUrl.toString();
          }),
      );
    });
  }

  fetchPublicXUserProfileByUsernameEffect(
    username: string,
    params?: { bearerToken?: string; provider?: SaveContentProvider },
  ): Effect.Effect<TwitterAuthenticatedUserProfile, unknown> {
    return params?.provider === "rapidapi"
      ? fetchRapidXProfile({ ...this.deps, transport: fetch }, username)
      : Effect.fail(
          new Error(
            `Twitter profile acquisition for ${username} must be supplied by the configured social-provider adapter`,
          ),
        );
  }
}
