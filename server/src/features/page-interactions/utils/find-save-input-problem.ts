import { isValidExpectedUpdatedAt } from "@app/common/features/annotations/types";
import { findInputProblem } from "./assert-function-input";

const REQUEST_ACTIONS: unknown[] = [
  "processQueuedSaveContentBulkImportItem",
  "retryFailedSaveContentProcessingRequest",
];

function findItemProblem(item: unknown): string | null {
  const problem = findInputProblem(item, {
    optional: {
      publicToken: "string",
      sharedResourceId: "string",
      sourceContentId: "string",
      sourceContentExternalId: "string",
      responseMode: "string",
      tags: "string-list",
      tag_ids: "string-list",
      relatedContentIds: "string-list",
      unsavedReferences: "list",
    },
  });
  if (problem) return problem;

  const { expectedUpdatedAt } = item as { expectedUpdatedAt?: unknown };
  if (
    expectedUpdatedAt !== undefined &&
    !isValidExpectedUpdatedAt(expectedUpdatedAt)
  ) {
    return "expectedUpdatedAt must be null, a finite timestamp, or an ISO date string";
  }

  const { sourcePage } = item as { sourcePage?: unknown };
  if (sourcePage !== undefined) {
    const problem = findInputProblem(sourcePage, {
      required: { contentId: "string", externalId: "string" },
    });
    if (problem) return "sourcePage." + problem;
  }
  const { data } = item as { data?: unknown };
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    return "data must be an object";
  }
  const dataProblem = findInputProblem(data, {
    optional: { type: "string", url: "string" },
  });
  if (dataProblem) return `data.${dataProblem}`;
  const { type, url } = data as { type?: string; url?: string };
  return type?.trim() || url?.trim() ? null : "data must have a type or a url";
}

/** The first part of a save that has none of the supported shapes. */
export function findSaveInputProblem(payload: unknown): string | null {
  const problem = findInputProblem(payload, { optional: { items: "list" } });
  if (problem) return problem;

  const { action, items } = payload as { action?: unknown; items?: unknown[] };
  if (action != null) {
    return REQUEST_ACTIONS.includes(action)
      ? findInputProblem(payload, {
          required: { processingRequestId: "string" },
        })
      : "action is not supported";
  }
  if (!items) return findItemProblem(payload);
  for (const [index, item] of items.entries()) {
    const itemProblem = findItemProblem(item);
    if (itemProblem) return `items[${index}].${itemProblem}`;
  }
  return null;
}
