import { Effect } from "effect";
import { attempt, attemptWrite } from "~/features/core/utils/attempt.ts";
import { runBoundaryEffect } from "~/features/core/utils/boundary-effect.ts";
import type { WrapperDeps } from "../_shared/wrapper.ts";
import {
  compileAnnotationWithReferences,
  extractMemexReferenceContentIdsFromTiptapJSON,
} from "../../../common/src/features/core/utils/content/compile-annotation-with-references.ts";
import { legacyLookupKey } from "./index-helpers";
import { resolveLibraryIdsForLegacyEntries } from "./legacy-library-lookup.ts";
import { IN_QUERY_CHUNK_SIZE } from "./migration-constants.ts";
import {
  addWarningToState,
  advancePhase,
  completeMigration,
} from "./migration-state.ts";
import type { MigrationState } from "./types.ts";
import { chunkValues } from "./value-normalization.ts";

function recreateAnnotationText(
  deps: WrapperDeps,
  state: MigrationState,
  userId: string,
  pageSize: number,
): Effect.Effect<void, unknown> {
  return Effect.gen(function* () {
    let query = deps.db
      .from("content_entities")
      .select("id, metadata")
      .eq("user_id", userId)
      .eq("type", "annotation");

    const recreateCursor = state.cursors?.recreateAnnotationText;
    if (typeof recreateCursor === "string" && recreateCursor.trim() !== "") {
      query = query.gt("id", recreateCursor);
    }

    const { data: contentItems, error } = yield* attempt(() =>
      query.order("id", { ascending: true }).limit(pageSize),
    );

    if (error) {
      return yield* Effect.fail(
        new Error(
          `Failed to fetch annotations for recreation: ${error.message}`,
        ),
      );
    }

    if (!contentItems || contentItems.length === 0) {
      if (state.skipIndexing) {
        completeMigration(state);
      } else {
        advancePhase(state, "indexing");
      }
      return;
    }

    for (const item of contentItems) {
      const metadata = item.metadata as Record<string, unknown>;
      const annotationContent = metadata.content;

      if (!annotationContent) continue;

      const { data: sourceLibraryRows, error: sourceLibraryError } =
        yield* attempt(() =>
          deps.db
            .from("user_content_entities")
            .select("id")
            .eq("user_id", userId)
            .eq("content_id", item.id)
            .limit(1),
        );
      if (sourceLibraryError) {
        return yield* Effect.fail(
          new Error(
            `Failed to resolve annotation source library for ${item.id}: ${sourceLibraryError.message}`,
          ),
        );
      }
      const sourceLibraryId = sourceLibraryRows?.[0]?.id;
      if (!sourceLibraryId) {
        addWarningToState(state, {
          code: "ANNOTATION_REFERENCE_SOURCE_MISSING",
          message:
            "Skipping annotation text recreation due to missing source user_content_entity row.",
          details: { annotationContentId: item.id },
        });
        continue;
      }

      const { data: refEntries, error: refError } = yield* attempt(() =>
        deps.db
          .from("user_content_entity_references")
          .select("target_library_id")
          .eq("source_library_id", sourceLibraryId),
      );

      if (refError) {
        return yield* Effect.fail(
          new Error(
            `Failed to fetch references for annotation ${item.id}: ${refError.message}`,
          ),
        );
      }

      const targetLibraryIds =
        refEntries?.map((r) => r.target_library_id) || [];
      const inlineReferenceIds =
        extractMemexReferenceContentIdsFromTiptapJSON(annotationContent);
      const resolvedInlineLibraryIdsByLegacy =
        inlineReferenceIds.length > 0
          ? yield* attempt(() =>
              resolveLibraryIdsForLegacyEntries(
                deps,
                userId,
                inlineReferenceIds.map((legacyId) => ({ legacyId })),
              ),
            )
          : new Map<string, string>();
      const resolvedInlineLibraryIds = inlineReferenceIds
        .map((legacyId) =>
          resolvedInlineLibraryIdsByLegacy.get(legacyLookupKey({ legacyId })),
        )
        .filter(
          (libraryId): libraryId is string =>
            typeof libraryId === "string" && libraryId.trim() !== "",
        );
      const allTargetLibraryIds = [
        ...new Set([...targetLibraryIds, ...resolvedInlineLibraryIds]),
      ];

      const contentEntitiesCache: Record<string, unknown> = {};
      const referenceIds: string[] = [];

      if (allTargetLibraryIds.length > 0) {
        for (const idsChunk of chunkValues(
          allTargetLibraryIds,
          IN_QUERY_CHUNK_SIZE,
        )) {
          const { data: targets, error: targetError } = yield* attempt(() =>
            deps.db
              .from("user_content_entities")
              .select(
                "id, content_id, content_entities!content_id(id, type, metadata)",
              )
              .in("id", idsChunk),
          );

          if (targetError) {
            return yield* Effect.fail(
              new Error(
                `Failed to load annotation reference targets for ${item.id}: ${targetError.message}`,
              ),
            );
          }

          if (!targets) continue;
          for (const target of targets) {
            const ce = target.content_entities;
            if (ce) {
              const entityPayload = {
                id: ce.id,
                type: ce.type,
                ...(ce.metadata as Record<string, unknown>),
              };
              const libraryId = String(target.id);
              const contentId = String(target.content_id);
              contentEntitiesCache[libraryId] = entityPayload;
              contentEntitiesCache[contentId] = entityPayload;
              referenceIds.push(libraryId);
            }
          }
        }
      }

      const compiledText = compileAnnotationWithReferences({
        annotationContent,
        referenceIds,
        contentEntitiesCache,
      });

      if (!state.dryRun) {
        const updatedMetadata = {
          ...metadata,
          text: compiledText,
        };

        const { error: updateError } = yield* attemptWrite(() =>
          deps.db
            .from("content_entities")
            .update({ metadata: updatedMetadata })
            .eq("id", item.id),
        );
        if (updateError) return yield* Effect.fail(updateError);
      }

      state.cursors = {
        ...state.cursors,
        recreateAnnotationText: item.id,
      };
    }

    if (contentItems.length < pageSize) {
      if (state.skipIndexing) {
        completeMigration(state);
      } else {
        advancePhase(state, "indexing");
      }
    }
  });
}

export function stepRecreateAnnotationTextPhase(
  deps: WrapperDeps,
  state: MigrationState,
  userId: string,
  pageSize: number,
): Promise<void> {
  return runBoundaryEffect(
    recreateAnnotationText(deps, state, userId, pageSize),
  );
}
