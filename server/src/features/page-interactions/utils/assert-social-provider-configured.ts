import { Effect } from "effect";
import { detectContentType } from "@app/common/features/core/utils/url-utils/detect-content-type";
import { isSameKindOfContent } from "@app/common/features/page-interactions/utils/is-same-kind-of-content";
import {
  isProviderNotConfiguredError,
  ProviderNotConfiguredError,
  SOCIAL_PROVIDER_NOT_CONFIGURED_ERROR_CODE,
  type MemexSocialOperation,
} from "@app/common/features/self-hosting/types";
import { XOwnKeysUnavailableError } from "../../twitter/types";
import { attempt } from "../../core/utils/attempt";
import { claimSharesOfItems, withoutShareLink } from "./authorize-save";
import { normalizeTwitterProfileEntityForSave } from "../handlers/normalize-twitter-profile-entity-for-save";
import type {
  SaveContentEntityOperation,
  SaveContentInputInternal,
} from "../logic/types";
import { shouldQueueSaveContentBatch } from "./should-queue-save-content-batch";
import { getBatchSaveErrorMessage } from "./get-batch-save-error-message";
import { hasYoutubeChannelSeedMetadata } from "./has-youtube-channel-seed-metadata";
import { isForcedRetryProcessingPayload } from "./is-forced-retry-processing-payload";
import { isIndexedYoutubeEntityForSave } from "./is-indexed-youtube-entity-for-save";
import { needsTwitterProfileMetadataRefresh } from "./needs-twitter-profile-metadata-refresh";
import { needsYoutubeChannelMetadataRefresh } from "./needs-youtube-channel-metadata-refresh";
import { normalizeTypedWebEntityContentTypeFromUrl } from "./normalize-typed-web-entity-content-type-from-url";
import {
  ENRICHMENT_DONE_STATUS,
  getContentIdForUrl,
  mapSharedContentIdDeterministic,
  type ContentEntity,
  type FunctionHandlerDeps,
  type SaveContentBatchInput,
  type SaveContentBatchOutput,
} from "./save-content-entity-shared";
import { shouldRefreshTwitterMetadata } from "./should-refresh-twitter-metadata";

const SOCIAL_OPERATIONS_BY_TYPE: Partial<Record<string, MemexSocialOperation>> =
  {
    youtube: "youtube-video",
    youtubeShorts: "youtube-video",
    youtubeChannel: "youtube-channel",
    twitter: "x-post",
    twitterProfile: "x-profile",
  };

type ResolvedSocialSaveTarget = {
  contentType: string;
  operation: MemexSocialOperation;
  externalId: string | undefined;
};

function resolveSocialSaveTarget(
  payload: SaveContentInputInternal,
): ResolvedSocialSaveTarget | null {
  if (payload.skipFetchHydration) {
    return null;
  }
  const normalizedData = normalizeTwitterProfileEntityForSave(
    normalizeTypedWebEntityContentTypeFromUrl(payload.data),
  ) as Record<string, unknown>;
  const explicitType =
    typeof normalizedData.type === "string" ? normalizedData.type : undefined;
  const contentType =
    explicitType ??
    (typeof normalizedData.url === "string"
      ? detectContentType(normalizedData.url)
      : undefined);
  if (!contentType) {
    return null;
  }
  if (contentType === "twitter" && payload.prefetchedXPost) {
    return null;
  }
  if (contentType === "twitterProfile" && payload.prefetchedXProfile) {
    return null;
  }
  if (
    contentType === "youtubeChannel" &&
    hasYoutubeChannelSeedMetadata(normalizedData)
  ) {
    return null;
  }
  const operation = SOCIAL_OPERATIONS_BY_TYPE[contentType];
  if (!operation) {
    return null;
  }
  const externalId =
    typeof normalizedData.external_id === "string" &&
    normalizedData.external_id.length > 0
      ? normalizedData.external_id
      : typeof normalizedData.url === "string"
        ? getContentIdForUrl(normalizedData.url)
        : undefined;
  return { contentType, operation, externalId };
}

function hasCompleteStoredSocialEntity(params: {
  payload: SaveContentInputInternal;
  target: ResolvedSocialSaveTarget;
  deps: Pick<FunctionHandlerDeps, "storage" | "userId">;
}): Effect.Effect<boolean, unknown> {
  return Effect.gen(function* () {
    const { payload, target, deps } = params;
    const { contentType, externalId } = target;
    const pageInteractions = deps.storage?.pageInteractions;
    if (!externalId || !pageInteractions) {
      return false;
    }
    const authUserId = deps.userId ?? "";
    let existingEntity: ContentEntity | null =
      typeof pageInteractions.getContentEntityByExternalId === "function"
        ? yield* attempt(() =>
            pageInteractions.getContentEntityByExternalId(
              externalId,
              authUserId,
            ),
          )
        : null;
    if (
      existingEntity &&
      !isSameKindOfContent(existingEntity.type, contentType) &&
      typeof pageInteractions.getDirectContentEntitiesByIds === "function"
    ) {
      const sharedContentId = yield* attempt(() =>
        mapSharedContentIdDeterministic({ type: contentType, externalId }),
      );
      const [storedEntity] = yield* attempt(() =>
        pageInteractions.getDirectContentEntitiesByIds([sharedContentId], {
          user_id: authUserId,
        }),
      );
      existingEntity =
        storedEntity && isSameKindOfContent(storedEntity.type, contentType)
          ? storedEntity
          : null;
    }
    const shouldReturnExistingImmediately =
      payload.waitForEnrichment === true &&
      !(
        ["linkedin", "twitter"].includes(contentType) &&
        isForcedRetryProcessingPayload(payload)
      ) &&
      existingEntity != null &&
      (existingEntity as { status?: unknown }).status ===
        ENRICHMENT_DONE_STATUS &&
      !shouldRefreshTwitterMetadata(existingEntity);
    if (shouldReturnExistingImmediately) {
      return true;
    }
    switch (contentType) {
      case "linkedin":
        return (
          existingEntity?.type === "linkedin" &&
          Boolean(existingEntity.text?.trim()) &&
          !isForcedRetryProcessingPayload(payload)
        );
      case "youtube":
      case "youtubeShorts":
        return (
          existingEntity != null &&
          (existingEntity.type === "youtube" ||
            existingEntity.type === "youtubeShorts") &&
          existingEntity.type === contentType &&
          isIndexedYoutubeEntityForSave(existingEntity)
        );
      case "youtubeChannel":
        return (
          existingEntity?.type === "youtubeChannel" &&
          !needsYoutubeChannelMetadataRefresh(existingEntity)
        );
      case "twitter": {
        const storedTwitterEntity =
          existingEntity?.type === "twitter"
            ? existingEntity
            : typeof pageInteractions.loadSharedTwitterContentEntity ===
                "function"
              ? yield* attempt(() =>
                  pageInteractions.loadSharedTwitterContentEntity(externalId),
                )
              : null;
        return (
          storedTwitterEntity != null &&
          !shouldRefreshTwitterMetadata(storedTwitterEntity)
        );
      }
      case "twitterProfile":
        return (
          existingEntity?.type === "twitterProfile" &&
          !needsTwitterProfileMetadataRefresh(existingEntity)
        );
      default:
        return false;
    }
  });
}

type ProviderGuardDeps = Pick<
  FunctionHandlerDeps,
  "services" | "storage" | "userId" | "twitterWorkflow"
>;

function hasOwnXKeys(deps: ProviderGuardDeps) {
  return attempt(() =>
    deps.twitterWorkflow.resolveUserXApiAccess({
      userId: deps.userId,
      twitterCredentials: deps.storage.twitterCredentials,
      xOwnKeys: deps.services.xOwnKeys,
    }),
  ).pipe(Effect.map((access) => access.source === "own_keys"));
}

/**
 * Refuses a YouTube or X save as a typed Effect failure when the save must fetch from a provider and neither
 * the server provider nor the user's own X keys can serve that fetch.
 */
export function ensureSocialProviderConfiguredForSave(
  payload: SaveContentInputInternal,
  deps: ProviderGuardDeps,
  ownXKeys = hasOwnXKeys(deps),
): Effect.Effect<void, unknown> {
  return Effect.gen(function* () {
    const socialContent = deps.services.socialContent;
    if (!socialContent?.isOperationConfigured) {
      return;
    }
    const target = resolveSocialSaveTarget(payload);
    if (!target) {
      return;
    }
    if (socialContent.isOperationConfigured(target.operation)) {
      return;
    }
    if (yield* hasCompleteStoredSocialEntity({ payload, target, deps })) {
      return;
    }
    if (
      target.operation.startsWith("x-") &&
      deps.userId &&
      socialContent.isOperationConfigured(target.operation, {
        userBearerToken: "",
      }) &&
      (yield* ownXKeys)
    ) {
      return;
    }
    return yield* Effect.fail(new ProviderNotConfiguredError("social"));
  });
}

/** Check an import only after each link has its own request. */
export function runBulkImportBatchWithSocialProviderGuard(params: {
  payload: SaveContentBatchInput;
  deps: FunctionHandlerDeps;
  saveClientEntity: SaveContentEntityOperation;
}): Effect.Effect<SaveContentBatchOutput, unknown> {
  const { payload, deps, saveClientEntity } = params;
  const queued = shouldQueueSaveContentBatch(payload);
  const save = deps.pageInteractionsRuntimeWorkflow.saveContentEntityBatch;
  if (!queued) return save({ payload, queued }, deps, saveClientEntity);
  return Effect.gen(function* () {
    const ownXKeys = yield* Effect.cached(hasOwnXKeys(deps));
    const reported = new Set<unknown>();
    return yield* save(
      {
        queued,
        payload: { items: payload.items.map((item) => withoutShareLink(item)) },
        checkItem: (id, index) =>
          Effect.gen(function* () {
            const item = payload.items[index]!;
            if (item.publicToken) {
              const [granted] = yield* claimSharesOfItems([item], deps);
              yield* deps.pageInteractionsRuntimeWorkflow.contentProcessing.storeSavePayload(
                deps,
                id,
                granted,
              );
            }
            yield* ensureSocialProviderConfiguredForSave(item, deps, ownXKeys);
          }).pipe(
            Effect.mapError((error) => {
              const missing = isProviderNotConfiguredError(error, "social");
              const actionable =
                missing || error instanceof XOwnKeysUnavailableError;
              if (!actionable && !reported.has(error)) {
                reported.add(error);
                deps.services.backendSentry.captureException(error, {
                  context: "save-content:bulk-provider-check",
                });
              }
              return {
                ok: false as const,
                processingRequestId: id,
                error: actionable
                  ? getBatchSaveErrorMessage(error)
                  : "Could not check access to this item. Try again.",
                ...(missing
                  ? { errorCode: SOCIAL_PROVIDER_NOT_CONFIGURED_ERROR_CODE }
                  : {}),
              };
            }),
          ),
      },
      deps,
      saveClientEntity,
    );
  });
}
