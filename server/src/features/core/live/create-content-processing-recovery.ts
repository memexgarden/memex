import { Effect } from "effect";
import { ContentProcessingRecoveryLogic } from "~/features/content-processing/logic/content-processing-recovery-logic";
import { isStoredContentEntityIndexingDone } from "~/features/page-interactions/utils/is-stored-content-entity-indexing-done";
import { recordSaveFailure } from "~/features/page-interactions/utils/resume-save-stages";
import { SAVE_CONTENT_BULK_IMPORT_ITEM_SOURCE } from "~/features/page-interactions/utils/save-content-entity-shared";
import {
  areContentEmbeddingsDisabled,
  logContentEmbeddingsDisabledOnce,
} from "~/features/search/indexing/shared/embeddings";
import { getContentEmbeddingConcurrency } from "~/features/search/utils/content-embedding-concurrency";
import { syncAndEmbedContentEntityEffect } from "~/features/search/logic/content-entity-embedding-logic";
import type { FunctionHandlerDeps } from "../handlers/types";
import { attempt } from "../utils/attempt";
import { createStageOperations } from "./content-processing-stages";
import { hasNewerSave, SOURCES_WITHOUT_SAVE } from "./newer-save";

export function createContentProcessingRecoveryLogic(
  deps: FunctionHandlerDeps,
): ContentProcessingRecoveryLogic {
  const { asOwner, resumeStage, failStage } = createStageOperations(deps);
  return new ContentProcessingRecoveryLogic({
    storage: {
      contentProcessing: deps.storage.contentProcessing,
      search: deps.storage.search,
    },
    services: {
      backendSentry: deps.services.backendSentry,
      logger: deps.services.logger,
      workOwnership: deps.services.workOwnership,
    },
    concurrency: getContentEmbeddingConcurrency(
      deps.services.contentEmbeddingConcurrency,
    ),
    sources: {
      // Their own runners recover them.
      excluded: SOURCES_WITHOUT_SAVE,
      bulkImportItem: SAVE_CONTENT_BULK_IMPORT_ITEM_SOURCE,
    },
    areEmbeddingsDisabled: () => {
      const disabled = areContentEmbeddingsDisabled();
      if (disabled) {
        logContentEmbeddingsDisabledOnce({
          context: "content-processing-recovery",
          logger: deps.services.logger,
        });
      }
      return disabled;
    },
    resumeStage,
    failStage,
    isWaitingForPdf: ({ content_entity_id: contentEntityId, content_type }) =>
      contentEntityId && content_type === "pdf"
        ? deps.storage.pageInteractions.hasUnfinishedPdfIngestionJob(
            contentEntityId,
          )
        : Effect.succeed(false),
    isSavedWithoutTags: (request) => {
      const isSaved = [
        request.fetch_status,
        request.enrichment_status,
        request.indexing_status,
      ].every((status) => ["completed", "skipped"].includes(status));
      const contentEntityId = request.content_entity_id;
      // The save of a PDF skips the stages that its own jobs do.
      return isSaved && contentEntityId && request.content_type === "pdf"
        ? attempt(() =>
            isStoredContentEntityIndexingDone({ deps, contentEntityId }),
          )
        : Effect.succeed(isSaved);
    },
    isReplaced: (request) => hasNewerSave({ deps, request }),
    recordFailure: (request, error) =>
      recordSaveFailure({ deps: asOwner(request), request, error }),
    embedPendingEntity: ({ entityId, userId }) =>
      syncAndEmbedContentEntityEffect({
        deps,
        entityId,
        billingUserId: userId,
        embedPendingChunks: true,
        errorLabel: "Recovery content embedding error:",
      }),
  });
}
