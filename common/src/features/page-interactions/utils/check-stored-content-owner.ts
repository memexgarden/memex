import { Effect } from "effect";
import type { ContentEntity } from "../types";
import type { PageInteractionsStorage } from "../storage/page-interactions-storage";
import { ContentEntityNotSavableError } from "./content-entity-not-savable-error";
import { isGloballySharedUserSelector } from "./is-globally-shared-user-selector";
import { isSameKindOfContent } from "./is-same-kind-of-content";

/**
 * Refuses a stored row that a save of this account cannot use. A caller-chosen
 * ID can name a new row, a row the caller owns, an unowned row, or a globally
 * shared selector, which counts as unowned for another user. Only rows the
 * caller owns can be patched.
 */
export function checkStoredContentOwner(params: {
  storage: Pick<PageInteractionsStorage, "getContentEntityOwnershipForSave">;
  id: string;
  type: ContentEntity["type"];
  userId: string;
  /** The address that the ID was computed from, with the account. */
  computedFrom?: string;
}): Effect.Effect<"missing" | "own" | "unowned", unknown> {
  const { storage, id, type, userId, computedFrom } = params;
  return Effect.gen(function* () {
    const stored = yield* storage.getContentEntityOwnershipForSave(id);
    if (!stored) return "missing";
    const isOwn = stored.user_id === userId;
    if (computedFrom) {
      // Another account can store its own content under this ID. A row of the
      // same address is a save of the caller, also without an owner.
      return stored.type === type &&
        stored.external_id === computedFrom &&
        (isOwn || stored.user_id == null)
        ? "own"
        : yield* Effect.fail(new ContentEntityNotSavableError());
    }
    const isUnowned =
      stored.user_id == null ||
      (!isOwn &&
        isGloballySharedUserSelector({
          type: stored.type,
          metadata: stored.metadata as Record<string, unknown>,
        }));
    if (!isSameKindOfContent(stored.type, type) || (!isOwn && !isUnowned)) {
      return yield* Effect.fail(new ContentEntityNotSavableError());
    }
    return isUnowned ? "unowned" : "own";
  });
}
