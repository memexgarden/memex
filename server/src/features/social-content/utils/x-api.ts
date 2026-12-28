import crypto from "node:crypto";
import { buildOAuth1AuthorizationHeader } from "../../core/utils/oauth1-authorization-header";
import type { XAuth } from "../../x-sync/types";

export const X_API_BASE_URL = "https://api.x.com";

export const X_POST_QUERY = {
  "tweet.fields":
    "author_id,created_at,entities,attachments,referenced_tweets,note_tweet,article",
  expansions:
    "author_id,attachments.media_keys,referenced_tweets.id,referenced_tweets.id.author_id",
  "user.fields": "name,username,profile_image_url,verified,verified_type",
  "media.fields":
    "type,url,preview_image_url,variants,duration_ms,width,height,alt_text",
};

// Public scrapers cannot authenticate an account, read a private feed or
// subscribe to a webhook. These requests always use the official X API.
export function resolveXAccountConfig(read: (name: string) => string) {
  return {
    oauthClientId: read("X_OAUTH_CLIENT_ID"),
    oauthClientSecret: read("X_OAUTH_CLIENT_SECRET"),
    consumerSecret: read("X_API_SECRET_TOKEN"),
    bearerToken: read("X_API_BEARER_TOKEN"),
  };
}
export function xAuthorizationHeader(
  auth: XAuth,
  method: string,
  url: URL,
  query: Record<string, string>,
): string {
  if (auth.kind === "oauth2") {
    return `Bearer ${auth.accessToken}`;
  }

  return buildOAuth1AuthorizationHeader(
    method,
    `${url.origin}${url.pathname}`,
    {
      oauth_consumer_key: auth.apiKey,
      oauth_nonce: crypto.randomBytes(16).toString("hex"),
      oauth_signature_method: "HMAC-SHA1",
      oauth_timestamp: `${Math.floor(Date.now() / 1000)}`,
      oauth_token: auth.accessToken,
      oauth_version: "1.0",
    },
    auth.apiKeySecret,
    auth.accessTokenSecret,
    query,
  );
}
