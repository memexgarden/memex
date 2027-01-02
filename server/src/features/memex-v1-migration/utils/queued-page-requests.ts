import type { MemexV1ImportItem } from "../storage/types";
import type { MemexV1ProjectedContent } from "./contracts";

/**
 * The request of each page that the import already queued, by content ID. A
 * release can change the ID of a page while its import still runs, so the V1
 * record finds the page first.
 */
export function getQueuedPageRequestIds(
  queued: readonly Pick<MemexV1ImportItem, "id" | "source_id" | "content_id">[],
  content: readonly Pick<MemexV1ProjectedContent, "sourceId" | "contentId">[],
): Map<string, string> {
  const contentIds = new Map(
    content.map((item) => [item.sourceId, item.contentId]),
  );
  return new Map(
    queued.flatMap(({ id, source_id: sourceId, content_id: queuedId }) =>
      queuedId
        ? [[contentIds.get(sourceId ?? "") ?? queuedId, id] as const]
        : [],
    ),
  );
}
