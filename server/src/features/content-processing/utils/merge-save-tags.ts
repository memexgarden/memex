import { Effect } from "effect";
import { attemptWrite } from "../../core/utils/attempt";
import { nowIso } from "./processing-requests-helpers";
import type { ContentProcessingOperations, SaveTags } from "../types";

/** Another write of the same request can win a round. */
export const MAX_SHARE_ROUNDS = 5;

function readTags(payload: unknown, field: keyof SaveTags): string[] {
  const tags = (payload as Partial<SaveTags> | null)?.[field];
  return Array.isArray(tags) ? tags : [];
}

/** The tags of both saves, or null when the first one has them all. */
export function mergeSaveTags(
  payload: unknown,
  other: unknown,
): SaveTags | null {
  const merge = (field: keyof SaveTags) => [
    ...new Set([...readTags(payload, field), ...readTags(other, field)]),
  ];
  const merged = { tags: merge("tags"), tag_ids: merge("tag_ids") };
  const isComplete =
    merged.tags.length === new Set(readTags(payload, "tags")).size &&
    merged.tag_ids.length === new Set(readTags(payload, "tag_ids")).size;
  return isComplete ? null : merged;
}

export const takeSharedSaveTags: ContentProcessingOperations["takeSharedSaveTags"] =
  ({ deps, requestId, payload }) =>
    Effect.gen(function* () {
      const { contentProcessing } = deps.storage;
      for (let round = 0; round < MAX_SHARE_ROUNDS; round += 1) {
        const stored = yield* contentProcessing.loadSaveTags(requestId);
        if (!stored) return null;
        const isTaken = yield* attemptWrite(() =>
          contentProcessing.updateRequestIfUnchanged({
            requestId,
            updatedAt: stored.updated_at,
            patch: { fetch_finished_at: nowIso() },
          }),
        );
        if (isTaken) return mergeSaveTags(payload, stored);
      }
      return yield* Effect.fail(
        new Error(`Could not take the tags of request ${requestId}`),
      );
    });
