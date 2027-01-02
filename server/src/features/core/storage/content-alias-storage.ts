import { Effect } from "effect";
import type { BackendDatabaseClient } from "../database/database";
import { readPostgrestEffect } from "./backend-read-query";
import { postKeys } from "../utils/linkedin-post-aliases";
export function findPostAlias(
  db: BackendDatabaseClient,
  address: string | string[],
) {
  const keys = typeof address === "string" ? postKeys(address) : address;
  if (!keys.length) return Effect.succeed(undefined);
  return readPostgrestEffect((signal) =>
    db
      .from("content_identity_aliases")
      .select("alias_key,content_id,content_entities!inner(type,user_id)")
      .in("alias_key", keys)
      .eq("content_entities.type", "linkedin")
      .is("content_entities.user_id", null)
      .abortSignal(signal),
  ).pipe(
    Effect.map((rows) => {
      const matches = new Map(
        rows.map((row) => [row.alias_key, row.content_id]),
      );
      return keys.map((key) => matches.get(key)).find(Boolean);
    }),
  );
}
