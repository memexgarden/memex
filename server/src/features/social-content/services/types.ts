import type {
  AcquireSocialContentEffect,
  SocialContentPlatformServiceInterface,
} from "../types";
import type { Effect } from "effect";
import type { SaveContentProvider } from "@app/common/features/page-interactions/handlers/types";
import type {
  TwitterAuthenticatedUserProfile,
  TwitterBroadcast,
  TwitterRemoteImageAsset,
  XOwnKeys,
} from "../../twitter/types";
import type { CreatePostParams } from "../../twitter-bot/services/types";
import type {
  XAccount,
  XAuth,
  XBookmarkFolder,
  XPageParams,
  XPostPage,
  XProfilePage,
} from "../../x-sync/types";

export interface SocialContentProviderServiceInterface extends SocialContentPlatformServiceInterface {
  acquire: AcquireSocialContentEffect;
}

export interface DirectTwitterServiceInterface {
  fetchBroadcastEffect(
    broadcastId: string,
  ): Effect.Effect<TwitterBroadcast, unknown>;
  fetchTweetEffect(
    tweetId: string,
    params?: { bearerToken?: string; provider?: SaveContentProvider },
  ): Effect.Effect<unknown, unknown>;
  resolveTcoUrlEffect(url: string): Effect.Effect<string, unknown>;
  fetchPublicXUserProfileByUsernameEffect(
    username: string,
    params?: { bearerToken?: string; provider?: SaveContentProvider },
  ): Effect.Effect<TwitterAuthenticatedUserProfile, unknown>;
  fetchRemoteImageAssetEffect(
    sourceUrl: string,
  ): Effect.Effect<TwitterRemoteImageAsset, unknown>;
}

export interface XOwnKeysServiceInterface {
  requestAppBearerTokenEffect(params: {
    apiKey: string;
    apiKeySecret: string;
    fetch: typeof globalThis.fetch;
  }): Effect.Effect<string, unknown>;
  getAuthenticatedAccountEffect(params: {
    oauth1: NonNullable<XOwnKeys["oauth1"]>;
    fetch: typeof globalThis.fetch;
  }): Effect.Effect<{ xUserId: string; username: string }, unknown>;
}

export interface TwitterBotServiceInterface {
  getWebhookCrcResponseToken(crcToken: string): string | null;
  verifyWebhookSignature(
    rawBody: string,
    signatureHeader: string | null,
  ): boolean;
  createPost(params: CreatePostParams): Effect.Effect<{ id: string }, unknown>;
}

export interface XSyncApiServiceInterface {
  getAccount(auth: XAuth): Effect.Effect<XAccount, unknown>;
  /** Uses the token up. Without the new one, the sign-in of the user is lost. */
  refreshAccessToken(
    refreshToken: string,
  ): Effect.Effect<{ accessToken: string; refreshToken?: string }, unknown>;
  listBookmarks(params: XPageParams): Effect.Effect<XPostPage, unknown>;
  listLikedPosts(params: XPageParams): Effect.Effect<XPostPage, unknown>;
  listOwnPosts(
    params: XPageParams & { sinceId?: string },
  ): Effect.Effect<XPostPage, unknown>;
  listFollowing(params: XPageParams): Effect.Effect<XProfilePage, unknown>;
  listFollowers(params: XPageParams): Effect.Effect<XProfilePage, unknown>;
  listBookmarkFolders(params: {
    auth: XAuth;
    xUserId: string;
  }): Effect.Effect<XBookmarkFolder[], unknown>;
  listBookmarkFolderPostIds(params: {
    auth: XAuth;
    xUserId: string;
    folderId: string;
  }): Effect.Effect<string[], unknown>;
  createLikeSubscription(params: {
    auth: XAuth;
    xUserId: string;
    webhookId: string;
  }): Effect.Effect<string, unknown>;
  // appAuth is the app-only token of the app that owns the subscription;
  // omitted means Memex's app.
  deleteSubscription(params: {
    subscriptionId: string;
    appAuth?: XAuth;
  }): Effect.Effect<void, unknown>;
  listWebhooks(
    appAuth: XAuth,
  ): Effect.Effect<{ id: string; url: string }[], unknown>;
  createWebhook(params: {
    appAuth: XAuth;
    url: string;
  }): Effect.Effect<string, unknown>;
  deleteWebhook(params: {
    appAuth: XAuth;
    webhookId: string;
  }): Effect.Effect<void, unknown>;
  // consumerSecret is the API key secret of the app that owns the webhook;
  // omitted means Memex's app.
  getWebhookCrcResponseToken(crcToken: string, consumerSecret?: string): string;
  verifyWebhookSignature(params: {
    rawBody: string;
    signature: string | null;
    consumerSecret?: string;
  }): boolean;
}
