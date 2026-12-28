import { Effect, Result } from "effect";
import {
  isUuidString,
  mapUserLibraryIdDeterministic,
} from "@app/common/features/core/utils/content/content-id-policy";

export type SaveUserLibraryEntryInput = {
  userId: string;
  contentEntityId: string;
  userLibraryId?: string;
  now?: number;
  chargeMicros?: number;
  priceVersion?: string;
};

export interface UserLibraryEntryPersistence {
  findByContentId(params: {
    userId: string;
    contentEntityId: string;
  }): Promise<string | null>;
  create(params: {
    userId: string;
    userLibraryId: string;
    contentEntityId: string;
    now?: number;
    chargeMicros?: number;
    priceVersion?: string;
  }): Effect.Effect<{ id: string; isNew: boolean }, unknown>;
}

function isUniqueViolationError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const maybeError = error as { code?: string; message?: string };
  return (
    maybeError.code === "23505" ||
    maybeError.message?.toLowerCase().includes("duplicate key") === true
  );
}

function isProvisioningDelayError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const message = String(
    (error as { message?: unknown }).message ?? "",
  ).toLowerCase();
  return (
    message.includes("user_content_entities_user_id_fkey") ||
    message.includes("user_profiles_id_fkey") ||
    message.includes("user_tags_user_id_fkey") ||
    message.includes("user_content_entity_references_user_id_fkey") ||
    message.includes('is not present in table "users"')
  );
}

export function saveUserLibraryEntryWorkflow(
  params: SaveUserLibraryEntryInput,
  persistence: UserLibraryEntryPersistence,
) {
  return Effect.gen(function* () {
    const requestedLibraryId = params.userLibraryId?.trim() || undefined;
    if (requestedLibraryId != null && !isUuidString(requestedLibraryId)) {
      return yield* Effect.fail(
        new Error(`Invalid user library ID "${requestedLibraryId}"`),
      );
    }
    const lookup = Effect.tryPromise({
      try: () => persistence.findByContentId(params),
      catch: (error) => error,
    });
    const existingId = yield* lookup;
    if (existingId) return { libraryId: existingId, isNew: false };
    const userLibraryId =
      requestedLibraryId ??
      (yield* Effect.tryPromise(() =>
        mapUserLibraryIdDeterministic({
          userId: params.userId,
          contentId: params.contentEntityId,
        }),
      ));
    const create = persistence.create({ ...params, userLibraryId });
    for (let attempt = 1; ; attempt++) {
      const result = yield* Effect.result(create);
      if (Result.isSuccess(result))
        return { libraryId: result.success.id, isNew: result.success.isNew };
      const error = result.failure;
      if (isUniqueViolationError(error)) {
        const conflictingId = yield* lookup;
        if (!conflictingId) return yield* Effect.fail(error);
        return { libraryId: conflictingId, isNew: false };
      }
      if (!isProvisioningDelayError(error) || attempt === 50)
        return yield* Effect.fail(error);
      yield* Effect.sleep(200);
    }
  }).pipe(Effect.uninterruptible);
}
