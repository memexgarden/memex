import { findPostAlias } from "../../core/storage/content-alias-storage";
import { Effect } from "effect";
import type { Tables } from "@app/common/features/core/database/database.types";
import {
  mapSearchReferenceRows,
  mapHybridSearchRowsToContentEntities,
} from "@app/common/features/core/utils/search/hybrid-search-row-mapping";
import type { SearchResultProjection } from "@app/common/features/search/utils/stream-search";
import { isUuidString } from "@app/common/features/core/utils/content/content-id-policy";
import {
  isDirectPgSearchAvailable,
  type createDirectSearchQueries,
} from "../utils/pg-direct";
import type { BackendDatabaseClient } from "../../core/database/database";
import { readPostgrestEffect } from "../../core/storage/backend-read-query";
import type { PgAuthContext } from "../types";

export const getSocialBacklinks = Effect.fnUntraced(function* (
  db: BackendDatabaseClient,
  directQueries: ReturnType<typeof createDirectSearchQueries>,
  userId: string,
  targets: Map<string, string>,
  projection?: SearchResultProjection,
) {
  const targetIds = [...targets.keys()];
  const args = {
    p_user_id: userId,
    p_target_ids: targetIds,
  };
  const data = !targetIds.length
    ? []
    : yield* Effect.suspend(() => {
        if (isDirectPgSearchAvailable()) {
          // Backend and Edge storage both receive the service-role client.
          return directQueries.callGetSocialBacklinksDirect(args, {
            role: "service_role",
          });
        }
        return readPostgrestEffect((signal) =>
          db.rpc("memex_search_social_backlinks", args).abortSignal(signal),
        ).pipe(Effect.map((rows) => rows ?? []));
      });
  const mapped = mapSearchReferenceRows(
    data.map((row) => ({ ...row, entity: { id: row.target_id } })),
    projection,
  );
  return {
    referencedEntities: mapped.referencedEntities,
    referencesByContentEntityId: Object.fromEntries(
      Object.entries(mapped.referencesByContentEntityId).map(([id, refs]) => [
        targets.get(id) ?? id,
        refs,
      ]),
    ),
  };
});

export const getRankedPageEntities = Effect.fnUntraced(function* (
  db: BackendDatabaseClient,
  directQueries: ReturnType<typeof createDirectSearchQueries>,
  userId: string,
  ids: string[],
  compact: boolean,
) {
  const contentIds = [...new Set(ids.filter(isUuidString))];
  if (!contentIds.length) return [];
  const args = {
    p_user_id: userId,
    p_entity_ids: contentIds,
    p_content_types: [],
    p_include_selectors: false,
  };
  const loadRows = Effect.suspend(() => {
    if (isDirectPgSearchAvailable()) {
      // Backend and Edge storage both receive the service-role client.
      const load = compact
        ? directQueries.callGetContentEntitiesSearchHydrationDirect
        : directQueries.callGetContentEntitiesDirect;
      return load(args, { role: "service_role" });
    }
    return readPostgrestEffect((signal) =>
      db
        .rpc(
          compact
            ? "get_content_entities_search_hydration"
            : "get_content_entities",
          args,
        )
        .abortSignal(signal),
    ).pipe(Effect.map((data) => data ?? []));
  });
  const tagArgs = {
    p_user_id: userId,
    p_content_entity_ids: contentIds,
  };
  const loadTags = Effect.suspend(() => {
    if (isDirectPgSearchAvailable()) {
      // Backend and Edge storage both receive the service-role client.
      return directQueries.callGetAccessibleContentEntityTagsDirect(tagArgs, {
        role: "service_role",
      });
    }
    return readPostgrestEffect((signal) =>
      db.rpc("get_accessible_content_entity_tags", tagArgs).abortSignal(signal),
    ).pipe(Effect.map((data) => data ?? []));
  });
  const [rows, tags] = yield* Effect.all([loadRows, loadTags], {
    concurrency: "unbounded",
  });
  const byContentId = new Map(tags?.map((row) => [row.content_entity_id, row]));
  // The shared mapper normalizes web, selector and annotation payloads.
  const { results } = mapHybridSearchRowsToContentEntities(
    rows.map(({ payload }) => ({
      payload,
      fts_score: 0,
      vector_score: 0,
      matched_source_content_id: null,
    })),
  );
  const byId = new Map(
    results.map((entity) => {
      const tag = byContentId.get(entity.id);
      return [
        entity.id,
        {
          ...entity,
          tag_ids: tag?.tag_ids ?? [],
          tag_ratings: (tag?.tag_ratings ?? {}) as Record<
            string,
            number | null
          >,
        },
      ];
    }),
  );
  return ids.flatMap((id) => byId.get(id) ?? []);
});

export const getContentEntityLifecycleStatuses = Effect.fnUntraced(function* (
  db: BackendDatabaseClient,
  directQueries: ReturnType<typeof createDirectSearchQueries>,
  entityIds: string[],
  authContext: PgAuthContext = { role: "service_role" },
) {
  const ids = [...new Set(entityIds.filter(isUuidString))];
  if (!ids.length) return new Map<string, string>();
  const rows = yield* Effect.suspend(() => {
    if (isDirectPgSearchAvailable()) {
      return directQueries.callGetContentEntityLifecycleStatusesDirect(
        ids,
        authContext,
      );
    }
    return readPostgrestEffect((signal) =>
      db
        .from("content_entities")
        .select("id, lifecycle_status")
        .in("id", ids)
        .abortSignal(signal),
    ).pipe(Effect.map((data) => data ?? []));
  });
  const statuses = new Map<string, string>();
  for (const row of rows) {
    if (typeof row.lifecycle_status === "string") {
      statuses.set(row.id, row.lifecycle_status);
    }
  }
  return statuses;
});

export function listLibraryCopies(
  db: BackendDatabaseClient,
  {
    userId,
    types,
    externalId,
  }: {
    userId: string;
    types: Tables<"content_entities">["type"][];
    externalId: string;
  },
): Effect.Effect<
  {
    id: string;
    type: Tables<"content_entities">["type"];
    ownerId: string | null;
  }[],
  unknown
> {
  const read = (
    field: "content_entities.external_id" | "content_id",
    value: string,
  ) =>
    readPostgrestEffect((signal) =>
      db
        .from("user_content_entities")
        .select(
          "content_entities!user_content_entities_content_id_fkey!inner(id, type, user_id)",
        )
        .eq("user_id", userId)
        .eq(field, value)
        .in("content_entities.type", types)
        .order("created_at", { ascending: false })
        .limit(20)
        .abortSignal(signal),
    ).pipe(
      Effect.map((rows) =>
        rows.map(({ content_entities: item }) => ({
          id: item.id,
          type: item.type,
          ownerId: item.user_id,
        })),
      ),
    );
  return Effect.gen(function* () {
    const exact = yield* read("content_entities.external_id", externalId);
    if (exact.length || !types.includes("linkedin")) return exact;
    const id = yield* findPostAlias(db, externalId);
    return id ? yield* read("content_id", id) : [];
  });
}
