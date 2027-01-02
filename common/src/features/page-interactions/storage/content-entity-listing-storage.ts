import { Effect } from "effect";
import { readDatabaseRow } from "../../core/storage/database-row-read";
import { runBoundaryEffect } from "../../core/utils/boundary-effect";
import type {
  ContentEntity,
  YoutubeContentEntity,
} from "@app/common/features/page-interactions/types";
import type { CommonDataClient } from "@app/common/features/core/database/database-client-types";
import type { SearchEntitiesFilters } from "@app/common/features/search/types";
import {
  getNowIso,
  mapTimestamps,
} from "@app/common/features/core/database/database-helpers";
import {
  NormalizeContentEntityOptions,
  normalizeContentEntityForUi,
} from "@app/common/features/core/utils/content/content-entity-row-normalization";
import { readDatabase } from "@app/common/features/core/storage/storage-read";
import { isUuidString } from "@app/common/features/core/utils/content/content-id-policy";
import { resolveNamedEntityScopedContentEntityIds } from "./named-entity-storage";
import {
  getContentEntitiesByRpcEffect,
  filterContentIdsByTags,
} from "./content-entity-query-storage";
import { findContentEntityIdByExternalIdEffect } from "./external-id-lookup-storage";

export function getContentEntities(
  ...args: Parameters<typeof getContentEntitiesEffect>
): Promise<ContentEntity[]> {
  return runBoundaryEffect(getContentEntitiesEffect(...args));
}

function getContentEntitiesEffect(
  db: CommonDataClient,
  userId: string,
  params: string[] | Record<string, unknown>,
): Effect.Effect<ContentEntity[]> {
  return Effect.gen(function* () {
    if (Array.isArray(params)) {
      if (params.length === 0) return [];
      return yield* getContentEntitiesByRpcEffect(db, userId, params);
    }

    const filterParams = params as {
      tag_ids?: string[];
      dateFrom?: number;
      dateTo?: number;
      limit?: number;
      contentTypes?: ContentEntity["type"][];
      contentEntityIds?: string[];
      sortBy?: string;
    };

    const {
      tag_ids,
      dateFrom,
      dateTo,
      limit = 50,
      contentTypes,
      contentEntityIds,
      sortBy = "date-desc",
    } = filterParams;

    // An account ID that is not a UUID owns nothing, and the database refuses it.
    if (!isUuidString(userId)) return [];
    let contentIdsFilter: string[] | undefined;
    if (tag_ids && tag_ids.length > 0) {
      contentIdsFilter = yield* Effect.promise(() =>
        filterContentIdsByTags(db, [userId], tag_ids, "OR"),
      );
      if (contentIdsFilter.length === 0) {
        return []; // No content matches the tags
      }
    }

    let query = db
      .from("user_content_entities")
      .select("content_id, created_at, content_entities!inner(id, type)")
      .eq("user_id", userId);

    if (contentIdsFilter !== undefined) {
      query = query.in("content_id", contentIdsFilter);
    }

    if (contentEntityIds && contentEntityIds.length > 0) {
      query = query.in("content_id", contentEntityIds.slice(0, 30));
    }

    if (contentTypes && contentTypes.length > 0) {
      query = query.in("content_entities.type", contentTypes);
    }

    if (dateFrom) {
      query = query.gte("created_at", getNowIso(dateFrom));
    }
    if (dateTo) {
      query = query.lte("created_at", getNowIso(dateTo));
    }

    const orderDirection =
      sortBy === "date-asc" ? { ascending: true } : { ascending: false };
    query = query.order("created_at", orderDirection).limit(limit);

    const data = yield* readDatabase(() => query);

    const contentIds = (data ?? []).map(
      (item) => (item as { content_id: string }).content_id,
    );
    if (contentIds.length === 0) return [];

    const entities = yield* getContentEntitiesByRpcEffect(
      db,
      userId,
      contentIds,
    );

    // Maintain original order from query
    const entityMap = new Map(entities.map((entity) => [entity.id, entity]));
    return contentIds
      .map((id) => entityMap.get(id))
      .filter((entity): entity is ContentEntity => entity != null);
  });
}

export function getLatestContentEntities(
  ...args: Parameters<typeof getLatestContentEntitiesEffect>
): Promise<ContentEntity[]> {
  return runBoundaryEffect(getLatestContentEntitiesEffect(...args));
}

function getLatestContentEntitiesEffect(
  db: CommonDataClient,
  args: {
    limit: number;
    startAfterTime?: number;
    filters: SearchEntitiesFilters;
  },
  userId: string,
): Effect.Effect<ContentEntity[]> {
  return Effect.gen(function* () {
    if (!isUuidString(userId)) return [];
    const ascending = args.filters.sortBy === "date-asc";
    let query = db
      .from("user_content_entities")
      .select("content_id, created_at, content_entities!inner(type)")
      .eq("user_id", userId)
      .order("created_at", { ascending });

    if (args.startAfterTime != null) {
      const cursor = getNowIso(args.startAfterTime);
      query = ascending
        ? query.gt("created_at", cursor)
        : query.lt("created_at", cursor);
    }
    if (args.filters.timeRange.start) {
      query = query.gte("created_at", getNowIso(args.filters.timeRange.start));
    }
    if (args.filters.timeRange.end) {
      query = query.lte("created_at", getNowIso(args.filters.timeRange.end));
    }
    if (args.filters.contentTypes.length > 0) {
      query = query.in("content_entities.type", args.filters.contentTypes);
    }

    const namedEntityScopedContentIds = yield* Effect.promise(() =>
      resolveNamedEntityScopedContentEntityIds(db, {
        user_id: userId,
        filters: args.filters,
      }),
    );
    if (args.filters.namedEntityIds?.length) {
      query = query.in("content_id", namedEntityScopedContentIds);
    }

    // Fetch more than needed to account for tag filtering
    const fetchLimit =
      args.filters.tag_ids.length > 0 ? args.limit * 3 : args.limit;
    query = query.limit(fetchLimit);

    const data = yield* readDatabase(() => query);

    let contentIds = (data ?? []).map(
      (item) => (item as { content_id: string }).content_id,
    );

    if (args.filters.tag_ids.length > 0 && contentIds.length > 0) {
      const tagFilteredIds = yield* Effect.promise(() =>
        filterContentIdsByTags(db, [userId], args.filters.tag_ids, "OR"),
      );
      contentIds = contentIds.filter((id) => tagFilteredIds.includes(id));
    }

    if (contentIds.length === 0) return [];

    // Limit after tag filtering
    contentIds = contentIds.slice(0, args.limit);

    const entities = yield* getContentEntitiesByRpcEffect(
      db,
      userId,
      contentIds,
    );

    // Maintain original order
    const entityMap = new Map(entities.map((entity) => [entity.id, entity]));
    return contentIds
      .map((id) => entityMap.get(id))
      .filter((entity): entity is ContentEntity => entity != null);
  });
}

export async function listContentEntitiesForChunkBackfill(
  db: CommonDataClient,
  params: {
    afterId?: string;
    batchSize: number;
    types: ContentEntity["type"][];
  },
): Promise<{
  rows: Array<{
    id: string;
    type: string;
    hasChunks: boolean;
  }>;
  hasMore: boolean;
}> {
  const normalizedTypes = [...new Set(params.types)]
    .map((type) => type.trim())
    .filter((type): type is ContentEntity["type"] => type.length > 0);

  if (normalizedTypes.length === 0 || params.batchSize <= 0) {
    return {
      rows: [],
      hasMore: false,
    };
  }

  let query = db
    .from("content_entities")
    .select("id, type")
    .in("type", normalizedTypes)
    .order("id", { ascending: true })
    .limit(params.batchSize + 1);

  if (params.afterId) {
    query = query.gt("id", params.afterId);
  }

  const { data, error } = await query;
  if (error) {
    throw error;
  }

  const scannedRows = (data ?? []).slice(0, params.batchSize);
  const hasMore = (data?.length ?? 0) > params.batchSize;
  const entityIds = scannedRows.map((row) => row.id);

  if (entityIds.length === 0) {
    return {
      rows: [],
      hasMore,
    };
  }

  const { data: searchChunkRows, error: searchChunkRowsError } = await db
    .from("content_search_chunks")
    .select("content_entity_id")
    .in("content_entity_id", entityIds);

  if (searchChunkRowsError) {
    throw searchChunkRowsError;
  }

  const entityIdsWithChunks = new Set(
    (searchChunkRows ?? []).map((row) => row.content_entity_id),
  );

  return {
    rows: scannedRows.map((row) => ({
      id: row.id,
      type: row.type,
      hasChunks: entityIdsWithChunks.has(row.id),
    })),
    hasMore,
  };
}

export function getContentEntityByExternalId(
  ...args: Parameters<typeof getContentEntityByExternalIdEffect>
): Promise<ContentEntity | null> {
  return runBoundaryEffect(getContentEntityByExternalIdEffect(...args));
}

function getContentEntityByExternalIdEffect(
  db: CommonDataClient,
  externalId: string,
  userId: string,
): Effect.Effect<ContentEntity | null> {
  return Effect.gen(function* () {
    const entityId = yield* findContentEntityIdByExternalIdEffect(db, {
      externalId,
      userId,
      excludeSelectors: true,
    });
    if (!entityId) {
      return null;
    }

    const entity = yield* readDatabaseRow((signal) =>
      db
        .from("content_entities")
        .select(
          "id, type, external_id, user_id, metadata, lifecycle_status, created_at, updated_at",
        )
        .eq("id", entityId)
        .abortSignal(signal)
        .maybeSingle(),
    );
    if (!entity) {
      return null;
    }

    const timestamps = mapTimestamps(entity);
    return normalizeContentEntityForUi({
      ...((entity.metadata as Record<string, unknown>) || {}),
      status: entity.lifecycle_status ?? undefined,
      id: entity.id,
      type: entity.type,
      external_id: entity.external_id,
      user_id: entity.user_id,
      created_at: timestamps.created_at,
      updated_at: timestamps.updated_at,
      ...(entity.type === "annotation" && timestamps.updated_at_iso
        ? { updated_at_iso: timestamps.updated_at_iso }
        : {}),
    } as unknown as ContentEntity);
  });
}

export function getContentEntityByUserLibraryId(
  ...args: Parameters<typeof getContentEntityByUserLibraryIdEffect>
): Promise<ContentEntity | null> {
  return runBoundaryEffect(getContentEntityByUserLibraryIdEffect(...args));
}

function getContentEntityByUserLibraryIdEffect(
  db: CommonDataClient,
  userLibraryId: string,
  userId: string,
  options?: NormalizeContentEntityOptions,
): Effect.Effect<ContentEntity | null> {
  return Effect.gen(function* () {
    // Callers can pass an external ID here and then look it up in another way.
    if (!isUuidString(userLibraryId)) {
      return null;
    }
    const libraryRows = yield* readDatabase(() =>
      db
        .from("user_content_entities")
        .select("content_id")
        .eq("id", userLibraryId)
        .eq("user_id", userId),
    );
    const libraryEntry = libraryRows?.[0];
    if (!libraryEntry) {
      return null;
    }

    const entities = yield* getContentEntitiesByRpcEffect(
      db,
      userId,
      [libraryEntry.content_id],
      undefined,
      undefined,
      options,
    );

    return entities[0] ?? null;
  });
}

export function getYoutubeTranscriptByExternalId(
  ...args: Parameters<typeof getYoutubeTranscriptByExternalIdEffect>
): Promise<YoutubeContentEntity | null> {
  return runBoundaryEffect(getYoutubeTranscriptByExternalIdEffect(...args));
}

function getYoutubeTranscriptByExternalIdEffect(
  db: CommonDataClient,
  userId: string,
  externalId: string,
): Effect.Effect<YoutubeContentEntity | null> {
  return Effect.gen(function* () {
    const rows = yield* readDatabase(() =>
      db
        .from("content_entities")
        .select("id, metadata, lifecycle_status")
        .in("type", ["youtube", "youtubeShorts"])
        .eq("external_id", externalId)
        .limit(1),
    );
    const entityRow = rows?.[0];
    if (!entityRow) {
      return null;
    }

    const youtubeEntity = {
      ...((entityRow?.metadata as Record<string, unknown>) ?? {}),
      status: entityRow.lifecycle_status ?? undefined,
      id: entityRow?.id,
      type: "youtube",
      external_id: externalId,
    };

    return (youtubeEntity as unknown as YoutubeContentEntity) ?? null;
  });
}
