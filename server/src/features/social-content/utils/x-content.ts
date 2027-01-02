import { Effect } from "effect";
import type { MemexSocialOperation } from "@app/common/features/self-hosting/types";
import { asRecord } from "./payload-helpers";
import { mapHttpError, SocialContentProviderError } from "./provider-config";
import { X_API_BASE_URL, X_POST_QUERY } from "./x-api";
import { requestXJson } from "./x-request";

export function postId(input: Record<string, string>): string {
  const path = new URL(input.url).pathname.split("/");
  const marker = path.indexOf("status");
  const id = path[marker + 1];
  if (marker < 0 || !id || !/^\d+$/.test(id)) {
    throw new SocialContentProviderError({
      code: "invalid_response",
      message: "Expected an X post URL",
    });
  }
  return id;
}

function requestUrl(
  operation: MemexSocialOperation,
  input: Record<string, string>,
) {
  if (operation === "x-post") {
    const url = new URL(`/2/tweets/${postId(input)}`, X_API_BASE_URL);
    url.search = new URLSearchParams(X_POST_QUERY).toString();
    return url;
  }
  const path =
    operation === "x-authenticated-profile"
      ? "me"
      : input.userId && /^\d+$/.test(input.userId)
        ? input.userId
        : input.handle && /^@?\w{1,15}$/.test(input.handle)
          ? "by/username/" + input.handle.replace(/^@/, "")
          : null;
  if (!path)
    throw new SocialContentProviderError({
      code: "invalid_response",
      message: "Expected an X username or user ID",
    });
  const url = new URL("/2/users/" + path, X_API_BASE_URL);
  url.searchParams.set(
    "user.fields",
    "name,username,description,entities,profile_image_url,profile_banner_url",
  );
  return url;
}

export function acquireOfficialX(
  operation: MemexSocialOperation,
  input: Record<string, string>,
  token: string,
  transport: typeof fetch,
): Effect.Effect<unknown, unknown> {
  return Effect.gen(function* () {
    if (!token.trim())
      return yield* Effect.fail(
        new SocialContentProviderError({
          code: "authentication_failed",
          message: "Missing X credential",
        }),
      );
    const { response, payload } = yield* requestXJson(transport, () => ({
      url: requestUrl(operation, input),
      init: { headers: { authorization: `Bearer ${token}` } },
    }));
    if (!response.ok)
      return yield* Effect.fail(mapHttpError(response, operation));
    const data = asRecord(payload?.data);
    if (!data?.id)
      return yield* Effect.fail(
        new SocialContentProviderError({
          code: "invalid_response",
          message: "X returned no data for " + operation,
        }),
      );
    return operation === "x-post" ? payload : data;
  });
}
