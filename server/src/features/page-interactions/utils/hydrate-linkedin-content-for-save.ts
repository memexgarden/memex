import { postKeys } from "../../core/utils/linkedin-post-aliases";
import { isForcedRetryProcessingPayload } from "./is-forced-retry-processing-payload";
import { Effect } from "effect";
import { attempt } from "../../core/utils/attempt";
import { getPreferredString } from "./get-preferred-string";
import type {
  FunctionHandlerDeps,
  LinkedInCompanyContentEntity,
  LinkedInContentEntity,
  LinkedInProfileContentEntity,
} from "./save-content-entity-shared";
import type {
  SaveContentHydration,
  SaveContentHydrationInput,
} from "./save-content-hydration-types";

type LinkedInHydrationDeps = Pick<
  FunctionHandlerDeps,
  | "pageInteractionsRuntimeWorkflow"
  | "services"
  | "socialSaveWorkflow"
  | "storage"
>;

export function hydrateLinkedInPostForSave(
  params: SaveContentHydrationInput & { deps: LinkedInHydrationDeps },
): Effect.Effect<SaveContentHydration, unknown> {
  return Effect.gen(function* () {
    const { payload, externalId, existingEntity, authUserId, deps } = params;
    const { storage } = deps;
    const existingLinkedInEntity =
      existingEntity?.type === "linkedin"
        ? (existingEntity as LinkedInContentEntity)
        : null;
    const incomingLinkedInEntity =
      payload.data as Partial<LinkedInContentEntity> & {
        quoted_post_url?: unknown;
      };
    const incomingLinkedInUrl = getPreferredString(incomingLinkedInEntity.url);
    const incomingQuotedLinkedInPostUrl = getPreferredString(
      incomingLinkedInEntity.quoted_post_url,
    );
    if (
      existingLinkedInEntity?.text?.trim() &&
      !isForcedRetryProcessingPayload(payload)
    ) {
      const storedQuotedLinkedInPostEntity = yield* attempt(() =>
        storage.pageInteractions.loadStoredQuotedLinkedInPost(
          existingLinkedInEntity?.quote_post,
        ),
      );
      return {
        entityData: existingLinkedInEntity,
        ...(storedQuotedLinkedInPostEntity
          ? { fetchedEntities: [storedQuotedLinkedInPostEntity] }
          : {}),
      };
    }

    const identity =
      typeof externalId === "string"
        ? externalId.replace(/^linkedIn:/, "")
        : undefined;
    const sourceUrl =
      incomingLinkedInUrl ??
      (identity?.startsWith("urn:li:")
        ? `https://www.linkedin.com/feed/update/${identity}/`
        : identity);
    if (!sourceUrl) {
      return yield* Effect.fail(new Error("LinkedIn post URL is required"));
    }

    const linkedInPostData =
      yield* deps.socialSaveWorkflow.getLinkedInPostSaveData(
        sourceUrl,
        deps.services.linkedIn,
      );
    const quotedLinkedInPostSave =
      deps.pageInteractionsRuntimeWorkflow.saveQuotedLinkedInPostViaSaveFlow({
        quotedPostUrl:
          linkedInPostData.quotedPostUrl ?? incomingQuotedLinkedInPostUrl,
        parentPostUrl: linkedInPostData.entity.url ?? sourceUrl,
        parentPostExternalId: linkedInPostData.entity.external_id,
        ancestorPostUrls: payload.linkedInQuoteAncestorUrls,
        savesQuoteLater: payload.savesQuoteLater,
        saveContentEntity: params.saveReferencedContent,
      });
    const aliasKeys = [
      ...new Set([
        ...(linkedInPostData.aliasKeys ?? []),
        ...postKeys(
          sourceUrl,
          linkedInPostData.entity.external_id,
          linkedInPostData.entity.url,
        ),
      ]),
    ];
    let canonicalExistingEntity =
      linkedInPostData.entity.external_id &&
      linkedInPostData.entity.external_id !==
        existingLinkedInEntity?.external_id
        ? yield* attempt(() =>
            storage.pageInteractions.getContentEntityByExternalId(
              linkedInPostData.entity.external_id,
              authUserId,
            ),
          )
        : existingLinkedInEntity;
    if (!canonicalExistingEntity && aliasKeys.length) {
      const id = yield* storage.pageInteractions.findPostAlias(aliasKeys);
      if (id) {
        const [stored] = yield* attempt(() =>
          storage.pageInteractions.getDirectContentEntitiesByIds([id], {
            user_id: authUserId,
          }),
        );
        if (stored?.type === "linkedin") canonicalExistingEntity = stored;
      }
    }
    const linkedInPostEntity = linkedInPostData.entity;
    return {
      postAliasKeys: aliasKeys,
      storedPostId:
        canonicalExistingEntity?.type === "linkedin"
          ? canonicalExistingEntity.id
          : undefined,
      entityData:
        canonicalExistingEntity?.type === "linkedin"
          ? {
              ...canonicalExistingEntity,
              ...linkedInPostEntity,
              id: canonicalExistingEntity.id,
              external_id: canonicalExistingEntity.external_id,
            }
          : linkedInPostEntity,
      ...(quotedLinkedInPostSave
        ? {
            quotedPost: {
              ...quotedLinkedInPostSave,
              linkField: "quote_post" as const,
            },
          }
        : {}),
    };
  });
}

export function hydrateLinkedInCompanyForSave(
  params: Omit<SaveContentHydrationInput, "externalId"> & {
    externalId: string;
    deps: LinkedInHydrationDeps;
  },
): Effect.Effect<SaveContentHydration, unknown> {
  return Effect.gen(function* () {
    const { payload, externalId, existingEntity, authUserId, deps } = params;
    const existingLinkedInCompanyEntity =
      existingEntity?.type === "linkedinCompany"
        ? (existingEntity as LinkedInCompanyContentEntity)
        : null;
    const incomingLinkedInCompanyEntity =
      payload.data as Partial<LinkedInCompanyContentEntity>;
    const sourceUrl =
      getPreferredString(incomingLinkedInCompanyEntity.url) ??
      getPreferredString(incomingLinkedInCompanyEntity.canonical_url) ??
      getPreferredString(externalId);
    if (!sourceUrl) {
      return yield* Effect.fail(new Error("LinkedIn company URL is required"));
    }

    const fetchedLinkedInCompany =
      yield* deps.socialSaveWorkflow.getLinkedInCompanySaveData(
        sourceUrl,
        deps.services.linkedIn,
      );
    const canonicalExistingEntity =
      fetchedLinkedInCompany.external_id !== externalId
        ? yield* attempt(() =>
            deps.storage.pageInteractions.getContentEntityByExternalId(
              fetchedLinkedInCompany.external_id,
              authUserId,
            ),
          )
        : existingLinkedInCompanyEntity;
    const storedLinkedInCompanyEntity =
      canonicalExistingEntity?.type === "linkedinCompany"
        ? (canonicalExistingEntity as LinkedInCompanyContentEntity)
        : existingLinkedInCompanyEntity;
    return {
      entityData: {
        ...(storedLinkedInCompanyEntity ?? {}),
        ...incomingLinkedInCompanyEntity,
        ...fetchedLinkedInCompany,
        ...(storedLinkedInCompanyEntity
          ? { id: storedLinkedInCompanyEntity.id }
          : {}),
      },
    };
  });
}

export function hydrateLinkedInProfileForSave(
  params: Omit<SaveContentHydrationInput, "externalId"> & {
    externalId: string;
    deps: LinkedInHydrationDeps;
  },
): Effect.Effect<SaveContentHydration, unknown> {
  return Effect.gen(function* () {
    const { payload, externalId, existingEntity, authUserId, deps } = params;
    const existingLinkedInProfileEntity =
      existingEntity?.type === "linkedinProfile"
        ? (existingEntity as LinkedInProfileContentEntity)
        : null;
    const incomingLinkedInProfileEntity =
      payload.data as Partial<LinkedInProfileContentEntity>;
    const sourceUrl = getPreferredString(incomingLinkedInProfileEntity.url);
    const shouldFetchLinkedInProfile =
      sourceUrl != null &&
      (!existingLinkedInProfileEntity ||
        !existingLinkedInProfileEntity.author_name?.trim() ||
        !existingLinkedInProfileEntity.description?.trim() ||
        !Array.isArray(existingLinkedInProfileEntity.media) ||
        existingLinkedInProfileEntity.media.length === 0);

    if (!shouldFetchLinkedInProfile) {
      if (!existingLinkedInProfileEntity) {
        return { entityData: payload.data };
      }
      const entityData = {
        ...existingLinkedInProfileEntity,
        ...incomingLinkedInProfileEntity,
        id: existingLinkedInProfileEntity.id,
      };
      return { entityData, metadataToRefresh: entityData };
    }

    const fetchedLinkedInProfile =
      yield* deps.socialSaveWorkflow.getLinkedInProfileSaveData(
        sourceUrl,
        deps.services.linkedIn,
      );
    const canonicalExistingEntity =
      fetchedLinkedInProfile.external_id !== externalId
        ? yield* attempt(() =>
            deps.storage.pageInteractions.getContentEntityByExternalId(
              fetchedLinkedInProfile.external_id,
              authUserId,
            ),
          )
        : existingLinkedInProfileEntity;
    const storedLinkedInProfileEntity =
      canonicalExistingEntity?.type === "linkedinProfile"
        ? (canonicalExistingEntity as LinkedInProfileContentEntity)
        : existingLinkedInProfileEntity;
    const entityData = {
      ...(storedLinkedInProfileEntity ?? {}),
      ...incomingLinkedInProfileEntity,
      ...fetchedLinkedInProfile,
      ...(storedLinkedInProfileEntity
        ? { id: storedLinkedInProfileEntity.id }
        : {}),
    };
    return {
      entityData,
      ...(storedLinkedInProfileEntity ? { metadataToRefresh: entityData } : {}),
    };
  });
}
