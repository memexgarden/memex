import { Effect } from "effect";
import type { TagEntity } from "@app/common/features/page-interactions/types";
import type { BackendDatabaseClient } from "../../core/database/database";
import {
  READ_PAGE_SIZE,
  readAllRowsEffect,
} from "../../core/storage/backend-read-query";
import { mapMutationsWithConcurrencyEffect } from "../../core/utils/map-with-concurrency";
import type { PageInteractionsStorageInterface } from "../../page-interactions/storage/types";
import type { MemexV1Projection } from "./contracts";

const TAG_CONCURRENCY = 25;

/** Gives the V2 tag of each V1 tag and list. Those with one name share a tag. */
export function createProjectedTags(
  deps: {
    db: BackendDatabaseClient;
    storage: {
      pageInteractions: Pick<
        PageInteractionsStorageInterface,
        "createTagEntity"
      >;
    };
  },
  {
    userId,
    projection,
  }: { userId: string; projection: Pick<MemexV1Projection, "tags"> },
): Effect.Effect<Map<string, string>, unknown> {
  return Effect.gen(function* () {
    const resolvedTagIds = new Map<string, string>();

    const tagsByName = new Map<string, MemexV1Projection["tags"]>();
    for (const tag of projection.tags) {
      const lookupKey = tag.name.trim().toLowerCase();
      const tags = tagsByName.get(lookupKey) ?? [];
      tags.push(tag);
      tagsByName.set(lookupKey, tags);
    }

    const existingTags = yield* readAllRowsEffect(({ afterId, signal }) =>
      deps.db
        .from("user_tags")
        .select("id")
        .eq("user_id", userId)
        .gt("id", afterId)
        .order("id")
        .limit(READ_PAGE_SIZE)
        .abortSignal(signal),
    );
    const existingTagIds = new Set(existingTags.map((tag) => tag.id));
    const missingTagGroups = [...tagsByName.values()].filter((tags) => {
      const existing = tags.find((tag) => existingTagIds.has(tag.id));
      if (!existing) return true;
      // An earlier start stored one tag for all V1 tags with this name.
      for (const tag of tags) {
        const id = existingTagIds.has(tag.id) ? tag.id : existing.id;
        resolvedTagIds.set(tag.id, id);
      }
      return false;
    });
    yield* mapMutationsWithConcurrencyEffect({
      items: missingTagGroups,
      concurrency: TAG_CONCURRENCY,
      mapper: (tags) => {
        const tag = tags[0];
        return deps.storage.pageInteractions
          .createTagEntity(
            {
              id: tag.id,
              name: tag.name,
              created_at: Date.parse(tag.createdAt),
              updated_at: Date.parse(tag.updatedAt),
            } as TagEntity,
            userId,
          )
          .pipe(
            Effect.map(({ id }) => {
              for (const { id: v1TagId } of tags)
                resolvedTagIds.set(v1TagId, id);
            }),
          );
      },
    });
    return resolvedTagIds;
  });
}
