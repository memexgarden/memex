import { Cause, Effect, Exit } from "effect";
import { Logic } from "@app/common/features/core/logic/logic";
import { ObjectStorageError } from "@app/common/features/object-storage/types";
import type { SaveContentItemInput } from "@app/common/features/page-interactions/handlers/types";
import type { BackendDatabaseClient } from "../../core/database/database";
import type { FunctionHandlerDeps } from "../../core/handlers/types";
import {
  attempt,
  attemptWrite,
  DATABASE_RETRY,
} from "../../core/utils/attempt";
import { mapMutationsWithConcurrencyEffect } from "../../core/utils/map-with-concurrency";
import { JOB_STOP_LIMIT, stopWithin } from "../../core/utils/stop-within";
import type {
  ClaimedSaveRequest,
  SaveRequestTurn,
} from "../../content-processing/types";
import type { BackendSentryServiceInterface } from "../../error-handling/types";
import type {
  MemexV1Import,
  MemexV1ImportStorageInterface,
} from "../storage/types";
import { V1_IMPORT_COLLECTING } from "../types";
import {
  annotationPayload,
  imageEntity,
  readImage,
} from "../utils/annotation-payload";
import {
  contentPayloadForItem,
  prepareContentPayloadForItem,
} from "../utils/content-payload";
import type {
  MemexV1AnnotationImage,
  MemexV1ProjectedAnnotation,
  MemexV1ProjectedContent,
  MemexV1Projection,
} from "../utils/contracts";
import { earliestContentItems } from "../utils/earliest-content-items";
import { getMigrationErrorMessage } from "../utils/migration-error-message";
import { projectMemexV1Snapshot } from "../utils/projection";
import type { MemexV1FirestoreSource } from "../utils/source";
import { createProjectedTags } from "../utils/tag-import";
import { TRANSIENT_RETRY } from "../utils/transient-retry";

const COLLECT_CONCURRENCY = 25;
const IMAGE_CONCURRENCY = 5;
const MAX_COLLECTION_STARTS = 10;

type CollectionLogicDeps = {
  db: BackendDatabaseClient;
  source: MemexV1FirestoreSource;
  imports: MemexV1ImportStorageInterface;
  backendSentry: BackendSentryServiceInterface;
  /** What the save pipeline needs to act for the user. */
  createFunctionDeps: (userId: string) => FunctionHandlerDeps;
  /** Makes sure that two saves of one item share a request. */
  claimSaveRequest: (
    services: FunctionHandlerDeps["services"],
    request: SaveRequestTurn,
  ) => Effect.Effect<ClaimedSaveRequest, unknown>;
};

/** `skipped`: the import was paused, released, ended or deleted before. */
export type MemexV1CollectionOutcome = "collected" | "failed" | "skipped";

type Collection = {
  importId: string;
  legacyFirebaseUid: string;
  userId: string;
  deps: FunctionHandlerDeps;
  projection: MemexV1Projection;
  tagIds: Map<string, string>;
  /** The request of each page, by the ID that V1 data gives its content. */
  pageRequestIds: Map<string, string>;
  queuedSourceIds: Set<string>;
};

/** The storage refuses this file. A missing route has the status 404. */
function isRefusedFile(error: unknown): boolean {
  return (
    error instanceof ObjectStorageError &&
    (error.code === "EntityTooLarge" ||
      (error.code === "InvalidRequest" && error.status === 400))
  );
}

function groupTagIds(
  relationships: Array<{ ownerId: string; tagId: string }>,
  tagIds: Map<string, string>,
): Map<string, string[]> {
  const groups = new Map<string, Set<string>>();
  for (const { ownerId, tagId } of relationships) {
    const id = tagIds.get(tagId);
    if (!id) continue;
    const group = groups.get(ownerId) ?? new Set();
    groups.set(ownerId, group.add(id));
  }
  return new Map([...groups].map(([owner, ids]) => [owner, [...ids]]));
}

/**
 * Reads a V1 library and queues it as the items of a bulk import, which then
 * saves them like the links of any other import. No item runs before all are
 * queued. A second start queues only what is missing.
 */
export class MemexV1ImportCollectionLogic extends Logic<
  CollectionLogicDeps,
  Record<string, never>
> {
  constructor(deps: CollectionLogicDeps) {
    super({ deps, initialState: {} });
  }

  collect(importId: string): Effect.Effect<MemexV1CollectionOutcome, unknown> {
    return Effect.gen({ self: this }, function* () {
      const v1Import = yield* this.deps.imports
        .loadImport(importId)
        .pipe(Effect.retry(DATABASE_RETRY));
      if (
        !v1Import?.user_id ||
        v1Import.overall_status !== "running" ||
        v1Import.hold !== V1_IMPORT_COLLECTING
      ) {
        return "skipped";
      }
      const deps = this.deps.createFunctionDeps(v1Import.user_id);
      const exit = yield* this.collectLibrary({
        v1Import,
        userId: v1Import.user_id,
        deps,
      }).pipe(
        // Some storage reads report a database error as a defect.
        Effect.catchDefect((defect) => Effect.fail(defect)),
        (work) =>
          stopWithin(work, {
            limit: JOB_STOP_LIMIT,
            onLimit: () =>
              deps.services.logger.warn(
                "[user-data-migration-worker] stopped during a write",
                { importId },
              ),
          }),
        Effect.exit,
      );
      if (Exit.isSuccess(exit)) return "collected";
      // The next start of the service goes on with it.
      if (Cause.hasInterrupts(exit.cause)) {
        return yield* Effect.failCause(exit.cause);
      }
      yield* this.failCollection(v1Import, deps, Cause.squash(exit.cause));
      return "failed";
    });
  }

  private failCollection(
    v1Import: MemexV1Import,
    deps: FunctionHandlerDeps,
    error: unknown,
  ): Effect.Effect<void, unknown> {
    const failure =
      error instanceof Error
        ? error
        : new Error(getMigrationErrorMessage(error), { cause: error });
    this.deps.backendSentry.captureException(failure, {
      context: "memex-v1-import.collect",
      extras: { importId: v1Import.id, userId: v1Import.user_id },
    });
    return attemptWrite(() =>
      deps.pageInteractionsRuntimeWorkflow.contentProcessing.failCurrentContentProcessingStage(
        { deps, requestId: v1Import.id, error: failure },
      ),
    ).pipe(Effect.asVoid);
  }

  private collectLibrary({
    v1Import,
    userId,
    deps,
  }: {
    v1Import: MemexV1Import;
    userId: string;
    deps: FunctionHandlerDeps;
  }): Effect.Effect<void, unknown> {
    const { source, imports, db } = this.deps;
    const { id: importId, legacy_firebase_uid: legacyFirebaseUid } = v1Import;
    return Effect.gen({ self: this }, function* () {
      const starts = Number(v1Import.collection_starts ?? 0) + 1;
      if (starts > MAX_COLLECTION_STARTS) {
        return yield* Effect.fail(
          new Error("The import stopped several times while it read V1."),
        );
      }
      yield* this.patchImport(deps, importId, { collectionStarts: starts });
      const snapshot = yield* attempt(() =>
        source.readSnapshot(legacyFirebaseUid),
      ).pipe(Effect.retry(TRANSIENT_RETRY));
      const projection = yield* attempt(() =>
        projectMemexV1Snapshot({ snapshot, destinationUserId: userId }),
      );
      if (projection.content.length === 0) {
        return yield* Effect.fail(
          new Error("V1 source contains no resolvable saved content"),
        );
      }
      const tagIds = yield* createProjectedTags(
        { db, storage: deps.storage },
        { userId, projection },
      ).pipe(Effect.retry(TRANSIENT_RETRY));
      const queued = yield* imports.listItems(importId);
      const collection: Collection = {
        importId,
        legacyFirebaseUid,
        userId,
        deps,
        projection,
        tagIds,
        pageRequestIds: new Map(
          queued.flatMap(({ id, content_id: contentId }) =>
            contentId ? [[contentId, id] as const] : [],
          ),
        ),
        queuedSourceIds: new Set(
          queued.map((item) => `${item.collection}:${item.source_id}`),
        ),
      };
      yield* this.queuePages(collection);
      yield* this.queueNotes(collection);
      yield* this.releaseImport(collection);
    });
  }

  private queuePages(collection: Collection): Effect.Effect<void, unknown> {
    const { projection, pageRequestIds } = collection;
    const tagIds = groupTagIds(
      projection.contentTagRelationships.map(({ contentId, tagId }) => ({
        ownerId: contentId,
        tagId,
      })),
      collection.tagIds,
    );
    return mapMutationsWithConcurrencyEffect({
      items: earliestContentItems(projection.content).filter(
        (item) => !pageRequestIds.has(item.contentId),
      ),
      concurrency: COLLECT_CONCURRENCY,
      mapper: (item) =>
        Effect.gen({ self: this }, function* () {
          const { payload, copyError } = yield* this.preparePage(
            collection,
            item,
          );
          const pageTagIds = tagIds.get(item.contentId);
          const id = yield* this.queueItem(
            collection,
            { ...payload, ...(pageTagIds ? { tag_ids: pageTagIds } : {}) },
            copyError ? { v1CopyError: copyError } : {},
          );
          pageRequestIds.set(item.contentId, id);
        }),
    }).pipe(Effect.asVoid);
  }

  /** A page whose V1 copy cannot be read is saved from its address alone. */
  private preparePage(
    { deps, legacyFirebaseUid, userId }: Collection,
    item: MemexV1ProjectedContent,
  ): Effect.Effect<{ payload: SaveContentItemInput; copyError?: string }> {
    return prepareContentPayloadForItem({
      item,
      legacyFirebaseUid,
      userId,
      source: this.deps.source,
      deps,
    }).pipe(
      Effect.retry(TRANSIENT_RETRY),
      Effect.map((payload) => ({ payload })),
      Effect.catch((error) =>
        Effect.succeed({
          payload: contentPayloadForItem(item),
          copyError: getMigrationErrorMessage(error),
        }),
      ),
    );
  }

  private queueNotes(collection: Collection): Effect.Effect<void, unknown> {
    const { projection, pageRequestIds, queuedSourceIds } = collection;
    const tagIds = groupTagIds(
      projection.annotationTagRelationships.map(({ annotationId, tagId }) => ({
        ownerId: annotationId,
        tagId,
      })),
      collection.tagIds,
    );
    const notes = projection.annotations.filter(
      ({ sourceId }) => !queuedSourceIds.has(`personalAnnotation:${sourceId}`),
    );
    return Effect.gen({ self: this }, function* () {
      const missingImages = yield* this.storeImages(collection, notes);
      yield* mapMutationsWithConcurrencyEffect({
        items: notes,
        concurrency: COLLECT_CONCURRENCY,
        mapper: (note) => {
          const requestId = pageRequestIds.get(note.parentContentId);
          if (!requestId) {
            return Effect.fail(
              new Error(`The page of V1 note ${note.sourceId} is not queued`),
            );
          }
          const lost = (note.images ?? []).filter(({ id }) =>
            missingImages.has(id),
          );
          const payload = annotationPayload({
            annotation: note,
            targetContentId: note.parentContentId,
            tagIds: tagIds.get(note.id) ?? [],
            unavailableImageIds: missingImages,
          });
          return this.queueItem(
            collection,
            {
              ...payload,
              afterRequest: { requestId, contentId: note.parentContentId },
              unsavedReferences: [
                ...payload.unsavedReferences,
                ...(note.images ?? [])
                  .filter(({ id }) => !missingImages.has(id))
                  .map((image) => ({
                    clientReferenceId: image.id,
                    relationship_type: "reference" as const,
                    entity: {
                      ...imageEntity(image, note),
                      unsaved: true as const,
                    },
                  })),
              ],
            },
            lost.length > 0 ? { missingImages: lost.length } : {},
          );
        },
      });
    });
  }

  /** Stores the image files of the notes. Gives the images that V1 lost or broke. */
  private storeImages(
    { deps }: Collection,
    notes: MemexV1ProjectedAnnotation[],
  ): Effect.Effect<Set<string>, unknown> {
    const images = new Map<string, MemexV1AnnotationImage>(
      notes.flatMap((note) =>
        (note.images ?? []).map((image) => [image.id, image] as const),
      ),
    );
    const missing = new Set<string>();
    return mapMutationsWithConcurrencyEffect({
      items: [...images.values()],
      concurrency: IMAGE_CONCURRENCY,
      mapper: (image) =>
        readImage(this.deps, image, deps).pipe(
          Effect.retry(TRANSIENT_RETRY),
          Effect.matchEffect({
            onFailure: () => Effect.sync(() => void missing.add(image.id)),
            onSuccess: (asset) =>
              attemptWrite(() =>
                deps.uploadImageWorkflow(
                  {
                    id: image.id,
                    bytesBase64: Buffer.from(asset.bytes).toString("base64"),
                    mimeType: asset.contentType,
                    skipContentEntitySave: true,
                  },
                  deps,
                ),
              ).pipe(
                Effect.retry(TRANSIENT_RETRY),
                Effect.asVoid,
                // A broken file stays broken, so it must not end the import.
                Effect.catchIf(isRefusedFile, () =>
                  Effect.sync(() => void missing.add(image.id)),
                ),
              ),
          }),
        ),
    }).pipe(Effect.as(missing));
  }

  private queueItem(
    { deps, importId }: Collection,
    payload: SaveContentItemInput,
    resultPayload: Record<string, unknown>,
  ): Effect.Effect<string, unknown> {
    const { contentProcessing } = deps.pageInteractionsRuntimeWorkflow;
    return this.deps
      .claimSaveRequest(
        deps.services,
        contentProcessing.createImportItemTurn({
          deps,
          parentRequestId: importId,
          payload,
          resultPayload,
        }),
      )
      .pipe(
        // A second claim finds the request of the first.
        Effect.retry(TRANSIENT_RETRY),
        Effect.map(({ id }) => id),
      );
  }

  /** Hands the import to the workers that save the items of all imports. */
  private releaseImport({
    deps,
    importId,
    projection,
  }: Collection): Effect.Effect<void, unknown> {
    const { contentProcessing } = deps.pageInteractionsRuntimeWorkflow;
    return Effect.gen({ self: this }, function* () {
      const items = yield* this.deps.imports.listItems(importId);
      const notes = items.filter(
        ({ collection }) => collection === "personalAnnotation",
      );
      const result = {
        hold: null,
        totalItems: items.length,
        queuedItems: items.length,
        collected: {
          pages: items.length - notes.length,
          notes: notes.length,
          pagesWithoutV1Copy: items.filter((item) => item.v1_copy_error).length,
          missingImages: notes.reduce(
            (sum, note) => sum + Number(note.missing_images ?? 0),
            0,
          ),
          skipped: projection.skipped,
        },
      };
      if (items.length === 0) {
        // Other saves of the user hold every page already.
        return yield* attemptWrite(() =>
          contentProcessing.markContentProcessingPipelineCompleted({
            deps,
            requestId: importId,
            resultPatch: result,
          }),
        );
      }
      yield* Effect.uninterruptibleMask((restore) =>
        this.patchImport(deps, importId, result).pipe(
          Effect.andThen(
            restore(
              deps.services.saveContentBulkImportRunner.trigger({
                parentRequestId: importId,
              }),
            ),
          ),
          // After a failure the user can start it again, and after a stop the
          // next start of the service goes on. Both queue nothing twice.
          Effect.onError(() =>
            this.deps.imports
              .returnToCollecting(importId)
              .pipe(Effect.retry(DATABASE_RETRY), Effect.ignore),
          ),
        ),
      );
    });
  }

  private patchImport(
    deps: FunctionHandlerDeps,
    importId: string,
    resultPatch: Record<string, unknown>,
  ): Effect.Effect<void, unknown> {
    return attemptWrite(() =>
      deps.pageInteractionsRuntimeWorkflow.contentProcessing.patchContentProcessingResult(
        { deps, requestId: importId, resultPatch },
      ),
    ).pipe(Effect.retry(DATABASE_RETRY));
  }
}
