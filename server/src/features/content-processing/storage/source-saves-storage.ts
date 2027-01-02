import { Effect } from "effect";
import type { BackendDatabaseClient } from "../../core/database/database";
import { attempt } from "../../core/utils/attempt";
import { URL_CLASSIFIED_CONTENT_TYPES } from "../../core/utils/url-classified-content-types";
import { IMPORT_ITEM_SOURCE, SAVE_SOURCE } from "../types";
import type {
  ContentProcessingPayloadIdentity,
  ContentProcessingStorageInterface,
  SavedSource,
} from "./types";

const SAVED_SOURCE_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const SAVED_SOURCE_LIMIT = 1000;

/** A value inside a PostgREST `or` filter. */
export const quote = (value: string) => `"${value.replace(/["\\]/g, "\\$&")}"`;

/**
 * The types of the saves of one item. A button sends only the URL of a page,
 * and a note sends the typed page at that URL.
 */
export function sameItemType({
  type,
  field,
}: Pick<ContentProcessingPayloadIdentity, "type" | "field">): string {
  const column = "original_payload->data->>type";
  return isPageByUrl({ type, field })
    ? `or(${column}.is.null,${column}.in.(${[...URL_CLASSIFIED_CONTENT_TYPES].join()}))`
    : type === null
      ? `${column}.is.null`
      : `${column}.eq.${quote(type)}`;
}

export function isPageByUrl({
  type,
  field,
}: Pick<ContentProcessingPayloadIdentity, "type" | "field">): boolean {
  return (
    field === "url" && (type === null || URL_CLASSIFIED_CONTENT_TYPES.has(type))
  );
}

export function listSourceSaves(
  db: BackendDatabaseClient,
  {
    userId,
    page,
    failed,
    offset,
  }: Parameters<ContentProcessingStorageInterface["listSourceSaves"]>[0],
) {
  const data = "original_payload->data->>";
  const reference = (entity: { id?: string; external_id?: string }) =>
    `original_payload->unsavedReferences.cs.${quote(JSON.stringify([{ entity }]))}`;
  // A payload can hold a whole page. Only saves that can bring this page are
  // read. A save by link has no external ID, so the caller compares its link.
  const canBringPage = [
    `${data}external_id.eq.${quote(page.externalId)}`,
    `${data}id.eq.${quote(page.contentId)}`,
    `and(${data}url.not.is.null,${data}external_id.is.null)`,
    reference({ external_id: page.externalId }),
    reference({ id: page.contentId }),
  ].join();
  return Effect.gen(function* () {
    const { data: rows, error } = yield* attempt((signal) => {
      const query = db
        .from("content_processing_requests")
        .select("id,original_payload")
        .eq("user_id", userId)
        .in("overall_status", failed ? ["failed"] : ["queued", "running"])
        .in("fetch_status", failed ? ["failed"] : ["pending", "running"])
        .or(canBringPage);
      // A forced retry can run a failed save again, but not an import item.
      return (
        failed
          ? query
              .eq("source", SAVE_SOURCE)
              .not("original_payload_hash", "is", null)
          : query.in("source", [SAVE_SOURCE, IMPORT_ITEM_SOURCE])
      )
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .range(offset, offset + 24)
        .abortSignal(signal);
    });
    if (error) return yield* Effect.fail(error);
    return rows;
  });
}

/**
 * The newest finished saves that can have brought this page. A site can give a
 * page another address than the browser shows, and the library has only that
 * one. The caller compares the address of a save by link.
 */
export function listSavedSources(
  db: BackendDatabaseClient,
  {
    userId,
    page,
  }: Parameters<ContentProcessingStorageInterface["listSavedSources"]>[0],
) {
  const data = "original_payload->data->>";
  return Effect.gen(function* () {
    const { data: rows, error } = yield* attempt((signal) =>
      db
        .from("content_processing_requests")
        .select(
          `content_entity_id, id:${data}id, external_id:${data}external_id, url:${data}url, type:${data}type`,
        )
        .eq("user_id", userId)
        .in("source", [SAVE_SOURCE, IMPORT_ITEM_SOURCE])
        .eq("fetch_status", "completed")
        .not("content_entity_id", "is", null)
        // A missing page reads every save since then.
        .gte(
          "created_at",
          new Date(Date.now() - SAVED_SOURCE_AGE_MS).toISOString(),
        )
        .or(
          `${data}external_id.eq.${quote(page.externalId)},${data}id.eq.${quote(page.contentId)},and(${data}url.not.is.null,${data}external_id.is.null)`,
        )
        .order("created_at", { ascending: false })
        .limit(SAVED_SOURCE_LIMIT)
        .abortSignal(signal)
        .overrideTypes<SavedSource[], { merge: false }>(),
    );
    if (error) return yield* Effect.fail(error);
    return rows;
  });
}
