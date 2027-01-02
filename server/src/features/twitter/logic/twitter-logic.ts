import { Effect } from "effect";
import { Logic } from "@app/common/features/core/logic/logic";
import type {
  AvatarMediaEntry,
  BannerMediaEntry,
  ImageMediaEntry,
  TweetContentEntity,
  TwitterProfileContentEntity,
  TwitterProfileMediaEntry,
} from "@app/common/features/page-interactions/types";
import type {
  PrefetchedXPost,
  PrefetchedXProfile,
} from "@app/common/features/page-interactions/handlers/types";
import { createEmptyXDeveloperCredentials } from "@app/common/features/core/utils/social-media/x-developer-credentials";
import { X_DEVELOPER_CREDENTIAL_FIELDS } from "@app/common/features/twitter/types";
import { generateUUID } from "@app/common/features/core/utils/generate-uuid";
import { normalizeTwitterHandle } from "@app/common/features/social-media/utils/normalize-twitter-handle";
import type { BackendLogicProps } from "../../core/handlers/types";
import type { ContentEntityPersistence } from "../../page-interactions/types";
import { attempt, attemptSync, attemptWrite } from "../../core/utils/attempt";
import { getErrorMessage } from "../../core/utils/error-message";
import { normalizeOfficialXApiTweetPayload } from "../utils/normalize-official-x-api-payload";
import {
  XOwnKeysUnavailableError,
  type ManageXDeveloperCredentialsInput,
  type ManageXDeveloperCredentialsOutput,
  type TweetSaveData,
  type TwitterAuthenticatedUserProfile,
  type TwitterRemoteImageAsset,
} from "../types";
import { badRequest } from "../utils/bad-request";
import { getTwitterMediaAssetPath } from "../utils/image-assets";
import {
  extractQuotedTweetExternalId,
  parseTweetPayload,
} from "../utils/parse-tweet-payload";
import {
  resolveUserXApiAccess,
  verifyXOwnKeys,
} from "../utils/user-x-api-access";
import { XConnectionUnreadableError } from "../utils/x-connection-unreadable-error";

type ConnectedXAccount = { xUserId: string; xUsername: string | null };

/** What must happen in X sync around a change of the user's own X keys. */
type OwnKeysListener = {
  beforeOwnKeysChange(userId: string): Promise<void>;
  afterOwnKeysChange(userId: string): Promise<void>;
  /** The X account that X sync uses for the user. */
  getConnectedXAccount(userId: string): Promise<ConnectedXAccount | null>;
};

type TwitterLogicProps = BackendLogicProps<
  "twitter" | "twitterCredentials",
  "twitter" | "xOwnKeys" | "logger"
> & {
  pageInteractions: Pick<ContentEntityPersistence, "saveContentEntity">;
};

// Bulk-imported profiles carry an avatar description so enrichment skips AI
// image analysis, which would otherwise run for every imported account.
function buildPrefetchedTwitterProfile(
  profile: PrefetchedXProfile,
): TwitterProfileContentEntity {
  const externalId = normalizeTwitterHandle(profile.username);
  if (!externalId) {
    throw new Error("Twitter profile payload produced an invalid external id");
  }

  const now = Date.now();
  return {
    id: generateUUID(),
    type: "twitterProfile",
    external_id: externalId,
    author_name: profile.name,
    author_handle: profile.username,
    author_id: profile.id,
    description: profile.description ?? "",
    url: `https://x.com/${externalId}`,
    media: profile.profileImageUrl
      ? [
          {
            type: "avatar",
            original_url: profile.profileImageUrl,
            description: `Profile picture of @${profile.username}`,
          },
        ]
      : [],
    created_at: now,
    updated_at: now,
  };
}

function toTweetSaveData(
  twitterPayload: unknown,
  tweetId: string,
): TweetSaveData {
  const parsed = parseTweetPayload(twitterPayload, tweetId);
  const quotedTweetExternalId = extractQuotedTweetExternalId(twitterPayload);
  const now = Date.now();

  return {
    entity: {
      id: generateUUID(),
      title: parsed.title,
      text: parsed.text,
      author_id: parsed.author_id,
      author_name: parsed.author_name,
      author_handle: parsed.author_handle,
      author_profile_image_url: parsed.author_profile_image_url,
      author_verified: parsed.author_verified,
      author_verified_type: parsed.author_verified_type,
      quote_tweet: parsed.quote_tweet,
      published_at: parsed.published_at,
      save_type: parsed.save_type,
      media: parsed.media,
      links: parsed.links,
      type: "twitter",
      external_id: tweetId,
      created_at: now,
      updated_at: now,
    },
    quotedTweetExternalId,
  };
}

function toTwitterProfileEntity(
  profile: TwitterAuthenticatedUserProfile,
  username: string,
): TwitterProfileContentEntity {
  const externalId =
    normalizeTwitterHandle(profile.username) ??
    normalizeTwitterHandle(username);

  if (!externalId) {
    throw new Error("Twitter profile payload produced an invalid external id");
  }
  if (!profile.name) {
    throw new Error("Twitter profile payload missing author name");
  }
  if (!profile.id) {
    throw new Error("Twitter profile payload missing author id");
  }

  const media: TwitterProfileMediaEntry[] = [];
  if (profile.profileImageUrl) {
    media.push({
      type: "avatar",
      original_url: profile.profileImageUrl,
    });
  }
  if (profile.profileBannerUrl) {
    media.push({
      type: "banner",
      original_url: profile.profileBannerUrl,
    });
  }

  const now = Date.now();

  return {
    id: generateUUID(),
    type: "twitterProfile",
    external_id: externalId,
    author_name: profile.name,
    author_handle: profile.username ?? externalId,
    author_id: profile.id,
    description: (profile.bioLinks ?? []).reduce(
      (description, link) =>
        description.split(link.short_url).join(link.expanded_url),
      profile.description ?? "",
    ),
    ...(profile.bioLinks?.length ? { bio_links: profile.bioLinks } : {}),
    url: `https://x.com/${externalId}`,
    media,
    created_at: now,
    updated_at: now,
  };
}

export class TwitterLogic extends Logic<
  TwitterLogicProps,
  Record<string, never>
> {
  constructor(deps: TwitterLogicProps) {
    super({ deps, initialState: {} });
  }

  fetchTweet(
    tweetId: string,
    userId: string | null,
  ): Effect.Effect<TweetContentEntity, unknown> {
    return Effect.gen({ self: this }, function* () {
      const { entity } = yield* this.getTweetSaveData({ tweetId, userId });
      yield* attemptWrite(() =>
        this.deps.pageInteractions.saveContentEntity({
          data: entity,
          userId: userId!,
        }),
      );
      return entity;
    }).pipe(
      Effect.catch((error) =>
        Effect.suspend(() => {
          this.deps.services.logger.error("Error fetching tweet", { error });
          return Effect.fail(
            error instanceof XOwnKeysUnavailableError
              ? badRequest(error.message)
              : new Error("Failed to fetch tweet data"),
          );
        }),
      ),
    );
  }

  async getXDeveloperCredentials(
    userId: string | null,
  ): Promise<ManageXDeveloperCredentialsOutput> {
    if (!userId) {
      throw new Error("Authentication is required");
    }

    return {
      credential:
        await this.deps.storage.twitterCredentials.getCredentialStatus(userId),
    };
  }

  // The like listener must be removed with the old keys and then registered
  // with whichever keys apply after the change. Rule W: a stop between the steps
  // would leave X sync without a listener.
  changeXDeveloperCredentials({
    input,
    userId,
    listener,
  }: {
    input: Exclude<ManageXDeveloperCredentialsInput, { action: "get" }>;
    userId: string;
    listener: OwnKeysListener;
  }): Effect.Effect<ManageXDeveloperCredentialsOutput, unknown> {
    return Effect.gen({ self: this }, function* () {
      // Read first, so a failure stops the save before the listener stops.
      const connected =
        input.action === "save"
          ? yield* attempt(() => listener.getConnectedXAccount(userId)).pipe(
              Effect.mapError((error) => new XConnectionUnreadableError(error)),
            )
          : null;
      yield* attempt(() => listener.beforeOwnKeysChange(userId));
      const restartListener = attempt(() =>
        listener.afterOwnKeysChange(userId),
      );
      const result = yield* this.writeXDeveloperCredentials(
        input,
        userId,
        connected,
      ).pipe(
        Effect.catch((credentialError) =>
          restartListener.pipe(
            Effect.catch((syncError) =>
              Effect.promise(() => getErrorMessage(credentialError)).pipe(
                Effect.flatMap((message) =>
                  Effect.fail(
                    new AggregateError([credentialError, syncError], message),
                  ),
                ),
              ),
            ),
            Effect.andThen(Effect.fail(credentialError)),
          ),
        ),
      );
      yield* restartListener;
      return result;
    }).pipe(Effect.uninterruptible);
  }

  private writeXDeveloperCredentials(
    input: Exclude<ManageXDeveloperCredentialsInput, { action: "get" }>,
    userId: string,
    connected: ConnectedXAccount | null,
  ): Effect.Effect<ManageXDeveloperCredentialsOutput, unknown> {
    const storage = this.deps.storage.twitterCredentials;
    if (input.action === "remove") {
      return attempt(() => storage.removeCredentials(userId)).pipe(
        Effect.andThen(attempt(() => storage.getCredentialStatus(userId))),
        Effect.map((credential) => ({ credential })),
      );
    }

    return Effect.gen({ self: this }, function* () {
      const current = yield* attempt(() =>
        storage.getCredentialsForDispatch(userId),
      );
      const credentials = yield* attemptSync(() => {
        const merged = {
          ...(current.credentials ?? createEmptyXDeveloperCredentials()),
        };
        for (const field of X_DEVELOPER_CREDENTIAL_FIELDS) {
          const nextValue = input.credentials[field];
          if (nextValue != null) {
            merged[field] = nextValue.trim();
          }
        }
        return merged;
      });

      // Once saved, every X request for this user runs on these keys, so
      // they are checked against X before they are stored.
      const account = yield* attempt(() =>
        verifyXOwnKeys(credentials, this.deps.services.xOwnKeys),
      );
      if (connected && connected.xUserId !== account.xUserId) {
        return yield* Effect.fail(
          badRequest(
            `These X API keys belong to @${account.username}, but X sync is connected to @${
              connected.xUsername ?? connected.xUserId
            }. Disconnect X sync before you save them.`,
          ),
        );
      }

      return {
        credential: yield* attempt(() =>
          storage.saveCredentials({ userId, credentials }),
        ),
      };
    });
  }

  private resolveRequestAccess(
    userId: string | null,
  ): Effect.Effect<{ bearerToken: string } | undefined, unknown> {
    return attempt(() =>
      resolveUserXApiAccess({
        twitterCredentials: this.deps.storage.twitterCredentials,
        xOwnKeys: this.deps.services.xOwnKeys,
        userId,
      }),
    ).pipe(
      Effect.map((access) =>
        access.source === "own_keys"
          ? { bearerToken: access.keys.bearerToken }
          : undefined,
      ),
    );
  }

  private fetchTweetPayload(
    tweetId: string,
    userId: string | null,
  ): Effect.Effect<unknown, unknown> {
    return this.resolveRequestAccess(userId).pipe(
      Effect.flatMap((access) =>
        this.deps.services.twitter.fetchTweet(tweetId, access),
      ),
    );
  }

  getTweetSaveData({
    tweetId,
    userId,
    prefetchedXPost,
  }: {
    tweetId: string;
    userId: string | null;
    prefetchedXPost?: PrefetchedXPost;
  }): Effect.Effect<TweetSaveData, unknown> {
    const payload = prefetchedXPost
      ? attemptSync(() =>
          normalizeOfficialXApiTweetPayload(prefetchedXPost, tweetId),
        )
      : this.fetchTweetPayload(tweetId, userId);
    return payload.pipe(
      Effect.flatMap((twitterPayload) =>
        attemptSync(() => toTweetSaveData(twitterPayload, tweetId)),
      ),
    );
  }

  getTwitterProfileData({
    username,
    userId,
    prefetchedXProfile,
  }: {
    username: string;
    userId: string | null;
    prefetchedXProfile?: PrefetchedXProfile;
  }): Effect.Effect<TwitterProfileContentEntity, unknown> {
    if (prefetchedXProfile) {
      return attemptSync(() =>
        buildPrefetchedTwitterProfile(prefetchedXProfile),
      );
    }

    return this.resolveRequestAccess(userId).pipe(
      Effect.flatMap((access) =>
        this.deps.services.twitter.fetchPublicXUserProfileByUsername(
          username,
          access,
        ),
      ),
      Effect.flatMap((profile) =>
        attemptSync(() => toTwitterProfileEntity(profile, username)),
      ),
    );
  }

  async hasTwitterImageAsset(params: { assetId: string }): Promise<boolean> {
    return this.deps.storage.twitter.hasImageAsset(
      `images/${getTwitterMediaAssetPath(params.assetId)}`,
    );
  }

  uploadTwitterImageAsset({
    media,
  }: {
    media: ImageMediaEntry;
  }): Effect.Effect<TwitterRemoteImageAsset, unknown> {
    if (!media.asset_id?.trim()) {
      return Effect.fail(new Error("Twitter image media asset_id is required"));
    }
    if (!media.original_url?.trim()) {
      return Effect.fail(
        new Error("Twitter image media original_url is required"),
      );
    }
    return this.copyImage(
      media.original_url,
      getTwitterMediaAssetPath(media.asset_id),
    );
  }

  uploadTwitterProfileImageAsset({
    media,
    assetPath,
  }: {
    media: AvatarMediaEntry | BannerMediaEntry;
    assetPath: string;
  }): Effect.Effect<TwitterRemoteImageAsset, unknown> {
    if (!media.original_url?.trim()) {
      return Effect.fail(
        new Error("Twitter profile media original_url is required"),
      );
    }
    return this.copyImage(media.original_url, assetPath);
  }

  /** A stop ends the image request. A write that started still finishes. */
  private copyImage(
    sourceUrl: string,
    assetPath: string,
  ): Effect.Effect<TwitterRemoteImageAsset, unknown> {
    return this.deps.services.twitter.fetchRemoteImageAsset(sourceUrl).pipe(
      Effect.tap(({ bytes, contentType }) =>
        attemptWrite(() =>
          this.deps.storage.twitter.uploadImageAsset({
            objectPath: `images/${assetPath}`,
            bytes,
            contentType,
          }),
        ),
      ),
    );
  }
}
