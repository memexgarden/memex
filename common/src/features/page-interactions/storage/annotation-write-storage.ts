import { Effect } from "effect";
import { parseUpdatedAtIso } from "@app/common/features/annotations/types";
import type { AnnotationEntity } from "@app/common/features/page-interactions/types";
import type { CommonDataClient } from "@app/common/features/core/database/database-client-types";
import { runBoundaryEffect } from "@app/common/features/core/utils/boundary-effect";
import { readDatabaseRow } from "@app/common/features/core/storage/database-row-read";
import { getNowIso } from "@app/common/features/core/database/database-helpers";
import { toCommonJson } from "@app/common/features/core/utils/content/content-entity-row-normalization";
import {
  resolveContentEntityIdForUser,
  findLibraryEntryId,
} from "./library-entry-lookup-storage";

export type SetAnnotationPrivateResult = {
  previousUpdatedAtIso?: string;
  updatedAtIso?: string;
  content?: unknown;
  tagIds?: string[];
  relatedContentIds?: string[];
};

const toStringList = (value: unknown): string[] | undefined =>
  Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : undefined;

export function setAnnotationPrivate(
  db: CommonDataClient,
  params: {
    annotationId: string;
    isPrivate: boolean;
  },
): Promise<SetAnnotationPrivateResult | undefined> {
  return runBoundaryEffect(
    Effect.gen(function* () {
      const { data, error } = yield* Effect.tryPromise({
        try: () =>
          Promise.resolve(
            db.rpc("set_annotation_private", {
              p_annotation_id: params.annotationId,
              p_is_private: params.isPrivate,
            }),
          ),
        catch: (err) => err,
      });

      if (error) {
        return yield* Effect.fail(
          new Error(
            `Failed to set annotation privacy for ${params.annotationId}: ${error.message}`,
          ),
        );
      }

      if (typeof data === "string") {
        const updatedAtIso = parseUpdatedAtIso(data);
        return updatedAtIso ? { updatedAtIso } : undefined;
      }
      if (data && typeof data === "object" && !Array.isArray(data)) {
        const record = data as Record<string, unknown>;
        const previousUpdatedAtIso = parseUpdatedAtIso(
          record.previous_updated_at_iso,
        );
        const updatedAtIso = parseUpdatedAtIso(record.updated_at_iso);
        const tagIds = toStringList(record.tag_ids);
        const relatedContentIds = toStringList(record.related_content_ids);
        return {
          ...(previousUpdatedAtIso ? { previousUpdatedAtIso } : {}),
          ...(updatedAtIso ? { updatedAtIso } : {}),
          ...("content" in record ? { content: record.content } : {}),
          ...(tagIds ? { tagIds } : {}),
          ...(relatedContentIds ? { relatedContentIds } : {}),
        };
      }
      return undefined;
    }),
  );
}

/**
 * Changes only the content of a note. The database writes this one field into
 * the current row, so a change of another field at the same time stays.
 */
export function updateAnnotationEntity(
  db: CommonDataClient,
  id: string,
  data: AnnotationEntity,
): Effect.Effect<AnnotationEntity> {
  return Effect.gen(function* () {
    const libraryRow = yield* readDatabaseRow((signal) =>
      db
        .from("user_content_entities")
        .select("content_id")
        .eq("id", id)
        .abortSignal(signal)
        .maybeSingle(),
    );
    const { error } = yield* Effect.promise(() =>
      db.rpc("memex_write_content_entity_metadata", {
        p_content_entity_id: libraryRow?.content_id ?? id,
        p_previous_metadata: {},
        p_metadata: toCommonJson({ content: data.content }),
        p_write_keys: ["content"],
        p_updated_at: getNowIso(),
      }),
    );
    if (error) return yield* Effect.die(error);
    return data;
  });
}

export async function createReferenceBetweenUserLibraryEntries(
  db: CommonDataClient,
  userId: string,
  sourceLibraryId: string,
  targetLibraryId: string,
): Promise<{ id: string }> {
  const [sourceContentId, targetContentId] = await Promise.all([
    resolveContentEntityIdForUser(db, {
      userId,
      idOrContentId: sourceLibraryId,
    }),
    resolveContentEntityIdForUser(db, {
      userId,
      idOrContentId: targetLibraryId,
    }),
  ]);

  if (!sourceContentId) {
    throw new Error(`Source content entity not found for ${sourceLibraryId}`);
  }
  if (!targetContentId) {
    throw new Error(`Target content entity not found for ${targetLibraryId}`);
  }

  try {
    const { data: inserted, error } = await db
      .from("content_entities_relationships")
      .upsert(
        {
          source_id: sourceContentId,
          target_id: targetContentId,
        },
        {
          onConflict: "source_id,target_id,relationship_type",
        },
      )
      .select("id")
      .single();
    if (error) throw error;
    return { id: (inserted as { id: string }).id };
  } catch (error) {
    console.error("error", error);
    throw error;
  }
}

export async function createReferenceBetweenUserLibraryEntriesByContentId(
  db: CommonDataClient,
  userId: string,
  sourceContentId: string,
  targetContentId: string,
): Promise<{ id: string }> {
  const resolvedSourceLibraryId = await findLibraryEntryId(
    db,
    sourceContentId,
    userId,
  );
  if (!resolvedSourceLibraryId) {
    throw new Error(
      `Source user library entry not found for ${sourceContentId}`,
    );
  }

  const resolvedTargetLibraryId = await findLibraryEntryId(
    db,
    targetContentId,
    userId,
  );
  if (!resolvedTargetLibraryId) {
    throw new Error(
      `Target user library entry not found for ${targetContentId}`,
    );
  }

  return createReferenceBetweenUserLibraryEntries(
    db,
    userId,
    resolvedSourceLibraryId,
    resolvedTargetLibraryId,
  );
}

async function resolveLibraryContentMap(
  db: CommonDataClient,
  params: {
    userId: string;
    libraryIds: string[];
  },
): Promise<Map<string, string>> {
  if (params.libraryIds.length === 0) {
    return new Map();
  }

  const { data, error } = await db
    .from("user_content_entities")
    .select("id, content_id")
    .eq("user_id", params.userId)
    .in("id", params.libraryIds);

  if (error) {
    throw error;
  }

  return new Map(
    (data ?? []).flatMap((row) =>
      typeof row.id === "string" && typeof row.content_id === "string"
        ? [[row.id, row.content_id] as const]
        : [],
    ),
  );
}
