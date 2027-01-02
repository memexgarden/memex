import { Effect } from "effect";
import type { ContentEntity } from "@app/common/features/page-interactions/types";
import type { CommonDataClient } from "@app/common/features/core/database/database-client-types";
import { readByIdsEffect } from "@app/common/features/core/storage/read-by-ids";
import { runBoundaryEffect } from "@app/common/features/core/utils/boundary-effect";
import { chunkArray } from "@app/common/features/core/utils/chunk-array";
import type { ContentEntityRelationshipRow } from "./types";

/** The row limit of the server. It ends an answer there without an error. */
const READ_PAGE_SIZE = 1000;
/** A longer list of IDs makes the request too long for the gateway. */
const IDS_PER_REQUEST = 200;
const LOWEST_ID = "00000000-0000-0000-0000-000000000000";

/** Reads all relationships that start or end at the content. */
function readRelationships(
  db: CommonDataClient,
  end: "source_id" | "target_id",
  contentIds: string[],
) {
  const readBatch = Effect.fnUntraced(function* (batch: string[]) {
    const relationships: ContentEntityRelationshipRow[] = [];
    let afterId = LOWEST_ID;
    for (;;) {
      const { data, error } = yield* Effect.tryPromise({
        try: (signal) =>
          db
            .from("content_entities_relationships")
            .select("id, source_id, target_id")
            .in(end, batch)
            .gt("id", afterId)
            .order("id")
            .limit(READ_PAGE_SIZE)
            .abortSignal(signal),
        catch: (cause) => cause,
      });
      if (error) return yield* Effect.fail(error);
      const last = data.at(-1);
      if (!last) return relationships;
      relationships.push(...data);
      afterId = last.id;
    }
  });
  return Effect.forEach(
    chunkArray([...new Set(contentIds)], IDS_PER_REQUEST),
    readBatch,
  ).pipe(Effect.map((batches) => batches.flat()));
}

function readOwnedContentIds(
  db: CommonDataClient,
  params: {
    contentIds: string[];
    type: "annotation" | "selector";
    userId: string;
  },
) {
  return readByIdsEffect(params.contentIds, (batch, signal) =>
    db
      .from("content_entities")
      .select("id")
      .in("id", batch)
      .eq("type", params.type)
      .eq("user_id", params.userId)
      .abortSignal(signal),
  ).pipe(Effect.map((rows) => rows.map((row) => row.id)));
}

export function getUserOwnedAnnotationIdsForPage(
  db: CommonDataClient,
  params: {
    pageContentId: string;
    userId: string;
  },
): Promise<string[]> {
  return runBoundaryEffect(
    readRelationships(db, "target_id", [params.pageContentId]).pipe(
      Effect.flatMap((relationships) =>
        readOwnedContentIds(db, {
          contentIds: relationships.map((row) => row.source_id),
          type: "annotation",
          userId: params.userId,
        }),
      ),
    ),
  );
}

export function getUserOwnedSelectorIdsForDeletedAnnotations(
  db: CommonDataClient,
  params: {
    annotationContentIds: string[];
    userId: string;
  },
): Promise<string[]> {
  return runBoundaryEffect(
    Effect.gen(function* () {
      const references = yield* readRelationships(
        db,
        "source_id",
        params.annotationContentIds,
      );
      const selectorIds = yield* readOwnedContentIds(db, {
        contentIds: references.map((row) => row.target_id),
        type: "selector",
        userId: params.userId,
      });
      const deletedIds = new Set(params.annotationContentIds);
      const usedElsewhere = new Set(
        (yield* readRelationships(db, "target_id", selectorIds))
          .filter((row) => !deletedIds.has(row.source_id))
          .map((row) => row.target_id),
      );
      return selectorIds.filter((id) => !usedElsewhere.has(id));
    }),
  );
}

export async function deleteUserLibraryLinksForContentIds(
  db: CommonDataClient,
  params: {
    userId: string;
    contentIds: string[];
  },
): Promise<void> {
  const contentIds = [...new Set(params.contentIds)];
  if (contentIds.length === 0) {
    return;
  }

  const { error } = await db.rpc("memex_delete_user_library_links", {
    p_user_id: params.userId,
    p_content_ids: contentIds,
  });
  if (error) throw error;
}

export async function deleteRelationshipsForContentIds(
  db: CommonDataClient,
  contentIds: string[],
): Promise<void> {
  const uniqueContentIds = [...new Set(contentIds)];
  if (uniqueContentIds.length === 0) {
    return;
  }

  const { error: sourceError } = await db
    .from("content_entities_relationships")
    .delete()
    .in("source_id", uniqueContentIds);

  if (sourceError) {
    throw sourceError;
  }

  const { error: targetError } = await db
    .from("content_entities_relationships")
    .delete()
    .in("target_id", uniqueContentIds);

  if (targetError) {
    throw targetError;
  }
}

export async function deleteRelationshipsBySourceId(
  db: CommonDataClient,
  contentId: string,
): Promise<void> {
  const { error } = await db
    .from("content_entities_relationships")
    .delete()
    .eq("source_id", contentId);

  if (error) {
    throw error;
  }
}

export async function deleteRelationshipsByTargetId(
  db: CommonDataClient,
  contentId: string,
): Promise<void> {
  const { error } = await db
    .from("content_entities_relationships")
    .delete()
    .eq("target_id", contentId);

  if (error) {
    throw error;
  }
}

export function deleteUserOwnedContentEntityRows(
  db: CommonDataClient,
  params: {
    userId: string;
    contentIds: string[];
    type: ContentEntity["type"];
  },
): Promise<void> {
  return runBoundaryEffect(
    Effect.forEach(
      chunkArray([...new Set(params.contentIds)], IDS_PER_REQUEST),
      (batch) =>
        Effect.gen(function* () {
          const { error } = yield* Effect.tryPromise({
            try: () =>
              db
                .from("content_entities")
                .delete()
                .in("id", batch)
                .eq("type", params.type)
                .eq("user_id", params.userId),
            catch: (cause) => cause,
          });
          if (error) return yield* Effect.fail(error);
        }),
      { discard: true },
    ).pipe(Effect.uninterruptible),
  );
}

export async function deletePageContentAndLibraryLink(
  db: CommonDataClient,
  params: {
    pageContentId: string;
    userId: string;
  },
): Promise<string[]> {
  const { data, error } = await db.rpc(
    "memex_delete_page_content_and_library_link",
    {
      p_user_id: params.userId,
      p_content_id: params.pageContentId,
    },
  );
  if (error) throw error;
  return (data ?? []).map((row) => row.id);
}

export async function getUserOwnedSelectorIdsReferencedByAnnotation(
  db: CommonDataClient,
  params: {
    annotationContentId: string;
    userId: string;
  },
): Promise<string[]> {
  const { data: referenceRows, error: referenceRowsError } = await db
    .from("content_entities_relationships")
    .select("target_id")
    .eq("source_id", params.annotationContentId);

  if (referenceRowsError) {
    throw referenceRowsError;
  }

  const targetIds = [
    ...new Set(
      (referenceRows ?? [])
        .map((row) => row.target_id)
        .filter(
          (targetId): targetId is string =>
            typeof targetId === "string" && targetId.length > 0,
        ),
    ),
  ];

  if (targetIds.length === 0) {
    return [];
  }

  const { data: selectorRows, error: selectorRowsError } = await db
    .from("content_entities")
    .select("id")
    .in("id", targetIds)
    .eq("type", "selector")
    .eq("user_id", params.userId);

  if (selectorRowsError) {
    throw selectorRowsError;
  }

  return (selectorRows ?? [])
    .map((row) => row.id)
    .filter((id): id is string => typeof id === "string" && id.length > 0);
}

export async function getSelectorIdsWithNoNonAnchorReferences(
  db: CommonDataClient,
  selectorIds: string[],
): Promise<string[]> {
  const uniqueSelectorIds = [...new Set(selectorIds)];
  if (uniqueSelectorIds.length === 0) {
    return [];
  }

  const { data: relationshipRows, error: relationshipRowsError } = await db
    .from("content_entities_relationships")
    .select("source_id, target_id")
    .or(
      `source_id.in.(${uniqueSelectorIds.join(",")}),target_id.in.(${uniqueSelectorIds.join(",")})`,
    );

  if (relationshipRowsError) {
    throw relationshipRowsError;
  }

  const nonAnchorReferencesBySelectorId = new Set<string>();
  for (const row of (relationshipRows ??
    []) as ContentEntityRelationshipRow[]) {
    if (uniqueSelectorIds.includes(row.target_id)) {
      nonAnchorReferencesBySelectorId.add(row.target_id);
    }
  }

  return uniqueSelectorIds.filter(
    (selectorId) => !nonAnchorReferencesBySelectorId.has(selectorId),
  );
}
