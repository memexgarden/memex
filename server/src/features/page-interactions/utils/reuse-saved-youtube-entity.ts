import { needsRequiredMediaEnrichment } from "@app/common/features/core/utils/content/required-media-ready";
import { hasRequestedSaveTags } from "./has-requested-save-tags";
import { isContentEntityIndexingDone } from "./is-content-entity-indexing-done";
import { isIndexedYoutubeEntityForSave } from "./is-indexed-youtube-entity-for-save";
import { needsYoutubeTranscriptEnrichment } from "./needs-youtube-transcript-enrichment";
import { Effect } from "effect";
import { attempt } from "../../core/utils/attempt";
import { hydrateSaveOutputTranscripts } from "./hydrate-save-output-transcripts";
import { isForcedRetryProcessingPayload } from "./is-forced-retry-processing-payload";
import type { SaveContentInputInternal } from "../logic/types";
import {
  type FunctionHandlerDeps,
  type SaveContentOutput,
  type SavedContentEntity,
  getContentIdForUrl,
  mapSharedContentIdDeterministic,
} from "./save-content-entity-shared";
/** A complete video in the library of the user needs no new fetch. */
export function reuseSavedYoutubeEntity(
  payload: SaveContentInputInternal,
  deps: FunctionHandlerDeps,
): Effect.Effect<SaveContentOutput | null, unknown> {
  const { userId } = deps;
  return Effect.gen(function* () {
    const canReuseSavedYoutubeEntity =
      userId &&
      (payload.data.type === "youtube" ||
        payload.data.type === "youtubeShorts") &&
      Object.keys(payload.data).every((key) =>
        ["id", "type", "external_id", "url"].includes(key),
      ) &&
      !payload.skipUserLibrary &&
      !payload.skipFetchHydration &&
      !payload.sourceContentId &&
      !payload.sourceContentExternalId &&
      !payload.sharedResourceId &&
      !payload.publicToken &&
      !payload.relatedContentIds?.length &&
      !payload.unsavedReferences?.length &&
      !hasRequestedSaveTags(payload) &&
      !isForcedRetryProcessingPayload(payload);

    if (canReuseSavedYoutubeEntity) {
      const externalId =
        payload.data.external_id ??
        (typeof payload.data.url === "string"
          ? getContentIdForUrl(payload.data.url)
          : undefined);
      if (externalId) {
        const contentEntityId = yield* attempt(() =>
          mapSharedContentIdDeterministic({
            type: "youtube",
            externalId,
          }),
        );
        if (!payload.data.id || payload.data.id === contentEntityId) {
          const [libraryEntryId, [existingEntity]] = yield* attempt(() =>
            Promise.all([
              deps.storage.pageInteractions.getUserLibraryEntryIdForContentId({
                userId,
                contentEntityId,
              }),
              deps.storage.pageInteractions.getDirectContentEntitiesByIds(
                [contentEntityId],
                { user_id: userId, includeTags: true },
              ),
            ]),
          );
          if (
            libraryEntryId &&
            existingEntity != null &&
            existingEntity.type === payload.data.type &&
            (existingEntity.type === "youtube" ||
              existingEntity.type === "youtubeShorts") &&
            !needsYoutubeTranscriptEnrichment(existingEntity) &&
            (!payload.waitForEnrichment ||
              isIndexedYoutubeEntityForSave(existingEntity)) &&
            (!payload.waitForIndexing ||
              isContentEntityIndexingDone(existingEntity)) &&
            (!payload.waitForRequiredMediaEnrichment ||
              !needsRequiredMediaEnrichment(existingEntity, {
                allowUnavailableTranscripts: false,
              }))
          ) {
            const entity: SavedContentEntity = {
              ...existingEntity,
              contentEntityId,
              isNew: false,
              isUpdate: false,
            };
            return yield* hydrateSaveOutputTranscripts(
              { entity, entities: [entity], isNew: false },
              deps,
            );
          }
        }
      }
    }
    return null;
  });
}
