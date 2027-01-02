import type { XOwnKeysServiceInterface } from "./types";
import { Effect } from "effect";
import { requestXJson } from "../utils/x-request";
import { asRecord } from "../utils/payload-helpers";
import { XOwnKeysUnavailableError, type XOwnKeys } from "../../twitter/types";

import { X_API_BASE_URL, xAuthorizationHeader } from "../utils/x-api";
const REQUEST_TIMEOUT_MS = 15_000;

/**
 * One request to X. When X is silent, the failure says nothing about the keys,
 * so it is not an `XOwnKeysUnavailableError`, which would turn X sync off.
 */
const keyTimeout = Effect.timeoutOrElse({
  duration: REQUEST_TIMEOUT_MS,
  orElse: () => Effect.fail(new Error("X did not answer in time")),
});

export class XOwnKeysService implements XOwnKeysServiceInterface {
  requestAppBearerTokenEffect(params: {
    apiKey: string;
    apiKeySecret: string;
    fetch: typeof globalThis.fetch;
  }): Effect.Effect<string, unknown> {
    return requestXJson(params.fetch, () => {
      const basic = btoa(
        `${encodeURIComponent(params.apiKey)}:${encodeURIComponent(params.apiKeySecret)}`,
      );
      return {
        url: new URL("/oauth2/token", X_API_BASE_URL),
        init: {
          method: "POST",
          headers: {
            Authorization: `Basic ${basic}`,
            "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8",
          },
          body: "grant_type=client_credentials",
        },
      };
    }).pipe(
      keyTimeout,
      Effect.flatMap(({ response, payload }) =>
        response.ok && typeof payload?.access_token === "string"
          ? Effect.succeed(payload.access_token)
          : Effect.fail(
              new XOwnKeysUnavailableError(
                `X rejected your API key and secret (${response.status})`,
                response.status,
              ),
            ),
      ),
    );
  }

  getAuthenticatedAccountEffect({
    oauth1,
    fetch,
  }: {
    oauth1: NonNullable<XOwnKeys["oauth1"]>;
    fetch: typeof globalThis.fetch;
  }): Effect.Effect<{ xUserId: string; username: string }, unknown> {
    return requestXJson(fetch, () => {
      const url = new URL("/2/users/me", X_API_BASE_URL);
      const authorization = xAuthorizationHeader(
        { kind: "oauth1", ...oauth1 },
        "GET",
        url,
        {},
      );
      return { url, init: { headers: { Authorization: authorization } } };
    }).pipe(
      keyTimeout,
      Effect.flatMap(({ response, payload }) => {
        const account = asRecord(payload?.data);
        return response.ok &&
          typeof account?.id === "string" &&
          typeof account.username === "string"
          ? Effect.succeed({ xUserId: account.id, username: account.username })
          : Effect.fail(
              new XOwnKeysUnavailableError(
                `X rejected your access token and secret (${response.status})`,
                response.status,
              ),
            );
      }),
    );
  }
}
