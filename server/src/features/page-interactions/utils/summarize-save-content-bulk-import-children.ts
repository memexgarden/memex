import { Effect } from "effect";
import type { ContentProcessingStorageInterface } from "../../content-processing/storage/types";
import {
  SAVE_CONTENT_BULK_IMPORT_ITEM_SOURCE,
  type FunctionHandlerDeps,
} from "./save-content-entity-shared";

/**
 * A link that failed left the import, and so did one that the user saved
 * alone. Both count as failed here.
 */
export function summarizeSaveContentBulkImportChildren(params: {
  deps: {
    storage: Pick<FunctionHandlerDeps["storage"], "pageInteractions"> & {
      contentProcessing: Pick<
        ContentProcessingStorageInterface,
        "loadImportSize"
      >;
    };
  };
  parentRequestId: string;
}): Effect.Effect<
  {
    hasItems: boolean;
    isHeld: boolean;
    total: number;
    processed: number;
    failed: number;
    pending: number;
  },
  unknown
> {
  const { contentProcessing, pageInteractions } = params.deps.storage;
  return Effect.gen(function* () {
    const [size, items] = yield* Effect.all(
      [
        contentProcessing.loadImportSize(params.parentRequestId),
        pageInteractions.listBulkImportChildStatuses(
          params.parentRequestId,
          SAVE_CONTENT_BULK_IMPORT_ITEM_SOURCE,
        ),
      ],
      { concurrency: "unbounded" },
    );
    let saved = 0;
    let pending = 0;
    for (const item of items) {
      if (item.overall_status === "failed" || item.fetch_status === "failed") {
        continue;
      }
      if (
        item.fetch_status === "completed" ||
        item.fetch_status === "skipped"
      ) {
        saved += 1;
      } else {
        pending += 1;
      }
    }
    const { total, queued, isHeld } = size;
    return {
      hasItems: items.length > 0 || queued > 0,
      isHeld,
      total,
      processed: total - pending,
      failed: total - pending - saved,
      pending,
    };
  });
}
