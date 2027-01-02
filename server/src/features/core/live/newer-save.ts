import { BACKFILL_QUEUE_SOURCE } from "~/features/auto-tagging/utils/auto-tagging-storage-helpers";
import type { ContentProcessingOperations } from "~/features/content-processing/types";
import { getContentProcessingPayloadIdentity } from "~/features/content-processing/utils/create-content-processing-request";
import { MEDIA_TRANSCRIPTION_SOURCE } from "~/features/page-interactions/utils/media-transcription-processing-queue";
import { SAVE_CONTENT_BULK_IMPORT_SOURCE } from "~/features/page-interactions/utils/save-content-entity-shared";

/**
 * The backfill and the media transcription have no save behind them, and a bulk
 * import is only a parent.
 */
export const SOURCES_WITHOUT_SAVE = [
  MEDIA_TRANSCRIPTION_SOURCE,
  BACKFILL_QUEUE_SOURCE,
  SAVE_CONTENT_BULK_IMPORT_SOURCE,
];

export const hasNewerSave: ContentProcessingOperations["hasNewerSave"] = ({
  deps,
  request,
}) =>
  deps.storage.contentProcessing.hasNewerSave({
    request,
    identity: getContentProcessingPayloadIdentity(request.original_payload),
    excludedSources: SOURCES_WITHOUT_SAVE,
  });
