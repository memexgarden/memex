import { Effect } from "effect";
import { attempt, attemptWrite } from "../../core/utils/attempt";
import { toCommonJson } from "../../core/utils/to-common-json";
import { Logic } from "@app/common/features/core/logic/logic";
import {
  isUuidString,
  type AnnotationEntity,
  type SaveContentOutput,
  type SavedContentEntity,
} from "../utils/save-content-entity-shared";

import { dedupeFetchedEntities } from "../utils/dedupe-fetched-entities";
import { extractAnnotationRelationshipIdsFromContent } from "../utils/extract-annotation-relationship-ids-from-content";
import { normalizeAnnotationReferenceIds } from "../utils/normalize-annotation-reference-ids";
import { normalizeAnnotationTagIds } from "../utils/normalize-annotation-tag-ids";
import { assertUnsavedReferencesCanBeSaved } from "../utils/assert-unsaved-references-can-be-saved";
import { belongsToAnotherAccount } from "../utils/belongs-to-another-account";
import { ContentEntityNotSavableError } from "@app/common/features/page-interactions/utils/content-entity-not-savable-error";
import {
  isStaleAnnotationConflictError,
  isValidExpectedUpdatedAt,
} from "@app/common/features/annotations/types";
import { getContentEntityById } from "../utils/get-content-entity-by-id";
import { runInAnnotationSaveTurn } from "../utils/run-in-save-turn";
import type { FunctionHandlerDeps } from "../../core/handlers/types";
import { getContentEntityCreatedAt } from "@app/common/features/page-interactions/utils/content-entity-created-at";
import type {
  SaveContentInputInternal,
  WithoutHandlerDeps,
  AnnotationSaveOperations,
} from "./types";

type AnnotationSaveLogicDeps = {
  storage: Pick<FunctionHandlerDeps["storage"], "pageInteractions">;
  services?: Pick<
    FunctionHandlerDeps["services"],
    "backendSentry" | "workOwnership"
  >;
};

export class AnnotationSaveLogic extends Logic<
  AnnotationSaveLogicDeps,
  Record<string, never>
> {
  constructor(deps: AnnotationSaveLogicDeps) {
    super({ deps, initialState: {} });
  }

  saveAnnotationContentEntity(params: {
    payload: SaveContentInputInternal;
    userId: string | null;
    processingRequestId?: string;
    saveContentEntity: Parameters<
      AnnotationSaveOperations["resolveReferences"]
    >[0]["saveContentEntity"];
    operations: AnnotationSaveOperations;
  }): Effect.Effect<SaveContentOutput, unknown> {
    return Effect.gen({ self: this }, function* () {
      const { userId, processingRequestId, saveContentEntity, operations } =
        params;
      let { payload } = params;
      if (!userId) {
        return yield* Effect.fail(new Error("Authentication required"));
      }

      const annotationId = payload.data.id;
      if (!isUuidString(annotationId)) {
        return yield* Effect.fail(
          new Error("Content entity ID must be a valid UUID"),
        );
      }
      if (
        payload.expectedUpdatedAt !== undefined &&
        !isValidExpectedUpdatedAt(payload.expectedUpdatedAt)
      ) {
        return yield* Effect.fail(
          Object.assign(
            new Error(
              "expectedUpdatedAt must be null, a finite timestamp, or an ISO date string",
            ),
            { httpStatus: 400 },
          ),
        );
      }
      yield* this.assertNoteCanBeSaved({
        annotationId,
        userId,
      });

      yield* assertUnsavedReferencesCanBeSaved({
        unsavedReferences: payload.unsavedReferences,
        userId,
        storage: this.deps.storage,
      });

      const resolvedReferences = yield* attempt(() =>
        operations.resolveReferences({
          payload,
          userId,
          saveContentEntity: saveContentEntity,
        }),
      );
      payload = resolvedReferences.payload;

      const annotation = payload.data as Partial<AnnotationEntity>;
      const normalizedReferenceContentIds = normalizeAnnotationReferenceIds([
        ...extractAnnotationRelationshipIdsFromContent(annotation.content),
        ...(payload.relatedContentIds ?? []),
      ]);

      const annotationMetadata = {
        content: annotation.content,
        text: annotation.text,
        ...(typeof annotation.private === "boolean"
          ? { private: annotation.private }
          : {}),
      };
      // Read again here, because a segment that this save brings can be one
      // that other accounts already use.
      const closedPageIds = yield* operations.listClosedSegmentPages({
        payload,
        userId,
        noteReferenceIds: normalizedReferenceContentIds,
      });

      const persistWrite = Effect.gen({ self: this }, function* () {
        const hasPrecondition = payload.expectedUpdatedAt !== undefined;
        let isUpdate: boolean;
        if (hasPrecondition) {
          isUpdate = payload.expectedUpdatedAt !== null;
        } else {
          const hasStoredNote = yield* this.assertNoteCanBeSaved({
            annotationId,
            userId,
          });
          const existingAnnotation = yield* attempt(() =>
            getContentEntityById({
              deps: this.deps,
              userId,
              contentEntityId: annotationId,
            }),
          );
          isUpdate = existingAnnotation?.type === "annotation";

          if (!hasStoredNote) {
            // The save below replaces the text of a stored note without a check of
            // the owner. An owner never changes, so store the note first: of two
            // saves at the same time, only one can.
            yield* attemptWrite(() =>
              this.deps.storage.pageInteractions.upsertContentEntity({
                row: {
                  id: annotationId,
                  type: "annotation",
                  user_id: userId,
                  metadata: toCommonJson(annotationMetadata),
                },
                ignoreDuplicates: true,
              }),
            );
            yield* this.assertNoteCanBeSaved({ annotationId, userId });
          }
        }

        const committedUpdatedAtIso = yield* this.deps.storage.pageInteractions
          .saveAnnotationWithRelationships({
            closedPageIds,
            userId,
            annotationId,
            annotationMetadata,
            newSelectors: [],
            sourceContentExternalId: payload.sourceContentExternalId,
            relatedContentIds: normalizeAnnotationReferenceIds(
              normalizedReferenceContentIds,
            ),
            tag_ids: normalizeAnnotationTagIds(annotation.tag_ids),
            isUpdate,
            createdAt: getContentEntityCreatedAt(annotation),
            ...(payload.expectedUpdatedAt !== undefined
              ? { expectedUpdatedAt: payload.expectedUpdatedAt }
              : {}),
          })
          .pipe(
            Effect.catch((error) =>
              isStaleAnnotationConflictError(error)
                ? this.assertNoteCanBeSaved({ annotationId, userId }).pipe(
                    Effect.andThen(Effect.fail(error)),
                  )
                : Effect.fail(error),
            ),
          );

        const [savedAnnotation] = yield* attempt(() =>
          this.deps.storage.pageInteractions.getContentEntitiesByIds(
            [annotationId],
            { user_id: userId },
          ),
        );
        if (!savedAnnotation || savedAnnotation.type !== "annotation") {
          return yield* Effect.fail(
            new Error(
              `Failed to reload saved annotation for content id ${annotationId}`,
            ),
          );
        }
        return { isUpdate, savedAnnotation, committedUpdatedAtIso };
      });

      // The revision precondition itself executes atomically inside
      // `save_annotation_with_relationships`. Serialize updates and unguarded
      // writes so post-write selector/timestamp adjustments and reloads do not
      // interleave across concurrent requests for the same note.
      const needsAnnotationTurn =
        this.deps.services != null && payload.expectedUpdatedAt !== null;
      const { isUpdate, savedAnnotation, committedUpdatedAtIso } =
        needsAnnotationTurn
          ? yield* runInAnnotationSaveTurn({
              userId,
              annotationId,
              services: this.deps.services!,
              work: persistWrite,
            })
          : yield* persistWrite;

      const contentEntityId = annotationId;
      const responseEntity = {
        ...savedAnnotation,
        id: contentEntityId,
        contentEntityId,
        ...(committedUpdatedAtIso
          ? {
              updated_at: Date.parse(committedUpdatedAtIso),
              updated_at_iso: committedUpdatedAtIso,
            }
          : {}),
        isNew: !isUpdate,
        isUpdate,
      } as SavedContentEntity;

      yield* attempt(() =>
        operations.completeStage({
          requestId: processingRequestId,
          stage: "fetch",
          contentEntityId,
          contentType: "annotation",
          resultPatch: {
            ...(payload.sourcePage &&
            normalizedReferenceContentIds.includes(payload.sourcePage.contentId)
              ? { sourcePageId: payload.sourcePage.contentId }
              : {}),
            ...(committedUpdatedAtIso
              ? {
                  annotationUpdatedAt: Date.parse(committedUpdatedAtIso),
                  annotationUpdatedAtIso: committedUpdatedAtIso,
                }
              : {}),
            entity: {
              contentEntityId,
              type: "annotation",
            },
          },
        }),
      );

      if (payload.waitForEnrichment || payload.waitForIndexing) {
        const enrichResult = yield* operations.invokeEnrichment({
          contentEntityId,
          contentType: "annotation",
          reason: isUpdate ? "update" : "insert",
          waitForEnrichment: true,
          waitForIndexing: payload.waitForIndexing,
          processingRequestId,
        });
        if (payload.waitForIndexing) {
          yield* attempt(() =>
            operations.waitForStage({
              requestId: processingRequestId,
              stage: "indexing",
            }),
          );
        }

        if (enrichResult?.entity) {
          const enrichedEntity = {
            ...responseEntity,
            ...enrichResult.entity,
            id: contentEntityId,
            contentEntityId,
            isNew: !isUpdate,
            isUpdate,
          } as SavedContentEntity;
          return {
            entity: enrichedEntity,
            entities: dedupeFetchedEntities([
              enrichedEntity,
              ...resolvedReferences.savedReferenceEntities,
            ]) ?? [enrichedEntity],
            isNew: !isUpdate,
          };
        }

        return yield* Effect.fail(
          new Error(
            `Failed to resolve required enrichment for annotation ${contentEntityId}`,
          ),
        );
      } else if (!payload.skipEnrichmentScheduling) {
        operations.scheduleEnrichment({
          contentEntityId,
          contentType: "annotation",
          reason: isUpdate ? "update" : "insert",
          processingRequestId,
        });
      } else {
        // The caller indexes this note outside this request.
        yield* attempt(() =>
          operations.completePipeline({
            requestId: processingRequestId,
            contentEntityId,
            contentType: "annotation",
            resultPatch: {
              reason: "annotation-save-completed",
            },
          }),
        );
      }

      return {
        entity: responseEntity,
        entities: dedupeFetchedEntities([
          responseEntity,
          ...resolvedReferences.savedReferenceEntities,
        ]) ?? [responseEntity],
        isNew: !isUpdate,
      };
    });
  }

  /**
   * Refuses an ID that belongs to something else than a note of the user or a
   * note without an owner.
   * The ID can name the note itself or its library entry. Returns whether the
   * note is stored.
   */
  private assertNoteCanBeSaved(params: {
    annotationId: string;
    userId: string;
  }): Effect.Effect<boolean, unknown> {
    const { annotationId, userId } = params;
    const { pageInteractions } = this.deps.storage;
    return Effect.gen(function* () {
      const [storedNote, libraryEntry] = yield* Effect.all(
        [
          attempt(() =>
            pageInteractions.getStoredContentEntity({
              contentEntityId: annotationId,
            }),
          ),
          pageInteractions.getLibraryEntryById(annotationId),
        ],
        { concurrency: "unbounded" },
      );
      const linkedNote =
        libraryEntry && libraryEntry.content_id !== annotationId
          ? yield* attempt(() =>
              pageInteractions.getStoredContentEntity({
                contentEntityId: libraryEntry.content_id,
              }),
            )
          : null;
      const isOfAnotherAccount =
        libraryEntry != null && libraryEntry.user_id !== userId;
      const isNotOwnNote = [storedNote, linkedNote].some(
        (note) =>
          note &&
          (note.type !== "annotation" || belongsToAnotherAccount(note, userId)),
      );
      if (isOfAnotherAccount || isNotOwnNote) {
        return yield* Effect.fail(new ContentEntityNotSavableError());
      }
      return storedNote != null;
    });
  }
}
