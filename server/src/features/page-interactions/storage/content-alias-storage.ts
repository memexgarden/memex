import { Effect } from "effect";
import type { BackendDatabaseClient } from "../../core/database/database";
import { findPostAlias } from "../../core/storage/content-alias-storage";
import { writePostgrestEffect } from "../../core/utils/postgrest-write";
import { attempt } from "../../core/utils/attempt";

import type { CommonPageOperations } from "./types";

// Never use metadata from the save payload as evidence for an alias.
export function recordPostAliases(
  db: BackendDatabaseClient,
  contentId: string,
  keys: string[],
) {
  return writePostgrestEffect(() =>
    db.from("content_identity_aliases").upsert(
      keys.map((alias_key) => ({
        alias_key,
        content_id: contentId,
        alias_source: "linkedin-post",
      })),
      { onConflict: "alias_key", ignoreDuplicates: true },
    ),
  ).pipe(Effect.asVoid);
}

export function lookupEntity(
  { db, common }: { db: BackendDatabaseClient; common: CommonPageOperations },
  externalId: string,
  userId: string,
) {
  return Effect.gen(function* () {
    const exact = yield* attempt(() =>
      common.getContentEntityByExternalId(externalId, userId),
    );
    if (exact) return exact;
    const id = yield* findPostAlias(db, externalId);
    if (!id) return null;
    const [entity] = yield* attempt(() =>
      common.getDirectContentEntitiesByIds([id], { user_id: userId }),
    );
    return entity?.type === "linkedin" ? entity : null;
  });
}
