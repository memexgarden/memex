import { Effect, Result } from "effect";
import {
  extractTextFromTiptapJSON,
  formatPreservedLocalDraftText,
  isStaleAnnotationConflictError,
  sameJsonValue,
  type AnnotationExpectedUpdatedAt,
} from "@app/common/features/annotations/types";
import type { AnnotationEntity } from "@app/common/features/page-interactions/types";
import { waitForStoredNote } from "@/features/core/utils/stored-note-wait";
import {
  applyRetriedNoteSource,
  notePage,
  prepareRetryUnsavedReferences,
  resolveReceiptSavedSource,
} from "./annotation-save-source";
import type { UnsavedAnnotationSaveEntry } from "./annotation-save-types";
import type { GlobalUIPartDeps } from "./global-ui-host";

export type SavedAnnotationRevision = {
  updatedAt?: number;
  updatedAtIso?: string;
};

export function getLiveSaveExpectedUpdatedAt(
  entry: Pick<
    UnsavedAnnotationSaveEntry,
    "isUpdate" | "baseUpdatedAt" | "baseUpdatedAtIso"
  >,
  resolvedBaseRevision?: SavedAnnotationRevision,
  options?: { requireAbsentWhenBaseMissing?: boolean },
): AnnotationExpectedUpdatedAt | undefined {
  const resolved =
    resolvedBaseRevision?.updatedAtIso ?? resolvedBaseRevision?.updatedAt;
  if (resolved !== undefined) return resolved;
  if (!entry.isUpdate) return null;
  const base = entry.baseUpdatedAtIso ?? entry.baseUpdatedAt;
  if (base !== undefined) return base;
  return options?.requireAbsentWhenBaseMissing ? null : undefined;
}

/**
 * Backup retries never send an unconditional overwrite: creates and legacy
 * backups without a known base revision require row absence (`null`), while
 * edits with a base revision require that exact revision on the server.
 */
function getRetryExpectedUpdatedAt(
  entry: Pick<
    UnsavedAnnotationSaveEntry,
    "isUpdate" | "baseUpdatedAt" | "baseUpdatedAtIso"
  >,
): AnnotationExpectedUpdatedAt {
  if (!entry.isUpdate) return null;
  return entry.baseUpdatedAtIso ?? entry.baseUpdatedAt ?? null;
}

export function extractSavedAnnotationRevision(
  entity: unknown,
): SavedAnnotationRevision | undefined {
  if (
    !entity ||
    typeof entity !== "object" ||
    (entity as { type?: unknown }).type !== "annotation"
  ) {
    return undefined;
  }
  const annotation = entity as Partial<AnnotationEntity>;
  const updatedAt =
    typeof annotation.updated_at === "number" &&
    Number.isFinite(annotation.updated_at)
      ? annotation.updated_at
      : undefined;
  const updatedAtIso =
    typeof annotation.updated_at_iso === "string" &&
    annotation.updated_at_iso.trim().length > 0
      ? annotation.updated_at_iso.trim()
      : undefined;
  return updatedAt !== undefined || updatedAtIso !== undefined
    ? { updatedAt, updatedAtIso }
    : undefined;
}

type ServerAnnotationReadResult =
  | { ok: true; annotation: AnnotationEntity | undefined }
  | { ok: false; annotation: undefined };

function readServerAnnotationEntityEffect(params: {
  pageInteractions: Pick<
    GlobalUIPartDeps["bgModules"]["pageInteractions"],
    "getContentEntities"
  >;
  annotationId: string;
}): Effect.Effect<ServerAnnotationReadResult> {
  return Effect.tryPromise({
    try: async (): Promise<ServerAnnotationReadResult> => {
      const getContentEntities = params.pageInteractions.getContentEntities;
      if (typeof getContentEntities !== "function") {
        return { ok: false, annotation: undefined };
      }
      const entities = await getContentEntities({
        contentIds: [params.annotationId],
      });
      return {
        ok: true,
        annotation: entities.find(
          (entity): entity is AnnotationEntity =>
            entity.type === "annotation" && entity.id === params.annotationId,
        ),
      };
    },
    catch: (error) => error,
  }).pipe(
    Effect.catch(() => Effect.succeed({ ok: false, annotation: undefined })),
  );
}

export function handleStaleAnnotationConflictEffect(params: {
  deps: Pick<
    GlobalUIPartDeps,
    | "bgModules"
    | "emitSharedEvent"
    | "getState"
    | "markUnsavedAnnotationSaveMatched"
    | "services"
    | "setSharedState"
  >;
  ownerId: string;
  entry: UnsavedAnnotationSaveEntry;
  isCurrent: () => boolean;
  rememberMatched?: () => void;
}): Effect.Effect<boolean> {
  const { deps, ownerId, entry, isCurrent, rememberMatched } = params;
  return Effect.gen(function* () {
    rememberMatched?.();
    const serverRead = yield* readServerAnnotationEntityEffect({
      pageInteractions: deps.bgModules.pageInteractions,
      annotationId: entry.annotationId,
    });
    const serverAnnotation = serverRead.annotation;

    if (serverAnnotation) {
      const serverUpdatedAt =
        typeof serverAnnotation.updated_at === "number" &&
        Number.isFinite(serverAnnotation.updated_at)
          ? serverAnnotation.updated_at
          : 0;
      yield* deps.markUnsavedAnnotationSaveMatched(entry, serverUpdatedAt).pipe(
        Effect.catch((error) =>
          Effect.sync(() => {
            deps.bgModules.errorHandling.events.emitDetached({
              type: "captureError",
              error,
              options: {
                context: "global-ui-state:reconcile-unsaved-notes",
                errorClass: "red",
              },
            });
            deps.services.logger.error(
              "Failed to mark conflicted unsaved annotation save",
              { error },
            );
          }),
        ),
      );
    }

    if (!isCurrent()) return serverAnnotation != null;
    const state = deps.getState();
    const draftPlainText = extractTextFromTiptapJSON({
      content: entry.noteEntity.content,
    }).trim();
    const serverText = serverAnnotation
      ? extractTextFromTiptapJSON({ content: serverAnnotation.content }).trim()
      : undefined;
    const sameServerDocument =
      serverAnnotation != null &&
      sameJsonValue(serverAnnotation.content, entry.noteEntity.content) &&
      Boolean(serverAnnotation.private) === Boolean(entry.noteEntity.private);
    const hasNonTextConflict =
      serverAnnotation != null &&
      !sameServerDocument &&
      serverText === draftPlainText;
    const nextContentEntities = serverAnnotation
      ? {
          ...state.contentEntities,
          [entry.annotationId]: { ...serverAnnotation, unsaved: false },
        }
      : state.contentEntities;
    const nextPreservedDrafts = sameServerDocument
      ? state.preservedLocalNoteDraftsById
      : {
          ...state.preservedLocalNoteDraftsById,
          [entry.annotationId]: {
            userId: ownerId,
            savedAt: entry.savedAt,
            text: hasNonTextConflict
              ? formatPreservedLocalDraftText(entry.noteEntity.content)
              : draftPlainText,
            content: entry.noteEntity.content,
            ...(hasNonTextConflict ? { hasNonTextConflict: true } : {}),
          },
        };

    deps.setSharedState({
      contentEntities: nextContentEntities,
      preservedLocalNoteDraftsById: nextPreservedDrafts,
    });
    if (!sameServerDocument) {
      const message = serverAnnotation
        ? "This note was updated on another device. Showing the latest version; your local copy is preserved."
        : serverRead.ok
          ? "This note was deleted on another device. Your local copy is preserved."
          : "This note was updated on another device. Could not load the latest version; your local copy is preserved.";
      deps.emitSharedEvent({
        type: "showError",
        errorCategory: "red",
        message,
      });
    }
    return serverAnnotation != null;
  });
}

export function retrySingleUnsavedAnnotationSaveEffect(params: {
  deps: Pick<
    GlobalUIPartDeps,
    | "applySavedUnsavedReferenceEntities"
    | "bgModules"
    | "buildSourceContentUnsavedReferenceForNoteSave"
    | "clearSourceContentUnsavedReferenceForNoteSave"
    | "emitSharedEvent"
    | "getSavedEntityForUnsavedReference"
    | "getState"
    | "hasUnsavedAnnotationSaveEntry"
    | "markOptimisticNotePersisted"
    | "markUnsavedAnnotationSaveMatched"
    | "rememberSavedPdf"
    | "removeUnsavedAnnotationSaveEntries"
    | "services"
    | "setSharedState"
  >;
  ownerId: string;
  entry: UnsavedAnnotationSaveEntry;
  savedPdfId?: string;
  isCurrent: () => boolean;
  releaseEditsBehind: () => Effect.Effect<void>;
  rememberMatched: () => void;
  onServerRevisionSaved?: (revision: SavedAnnotationRevision) => void;
}): Effect.Effect<"succeeded" | "skipped" | "conflict", unknown> {
  const { deps, ownerId, entry, isCurrent } = params;
  const id = entry.annotationId;
  return Effect.gen(function* () {
    if (!(yield* deps.hasUnsavedAnnotationSaveEntry(entry))) return "skipped";
    const prepared = yield* prepareRetryUnsavedReferences({
      savedPdfId: params.savedPdfId,
      state: deps.getState(),
      entry,
      pageInteractions: deps.bgModules.pageInteractions,
      buildSourceContentUnsavedReferenceForNoteSave: (contentId) =>
        deps.buildSourceContentUnsavedReferenceForNoteSave(contentId),
    });
    const save = yield* Effect.result(
      Effect.tryPromise({
        // oxlint-disable-next-line architecture/logic-signal -- Rule W: the submitted retry survives view cleanup.
        try: () =>
          deps.bgModules.pageInteractions.saveAnnotationWithRelationships({
            expectedUserId: ownerId,
            retrySavedAt: entry.savedAt,
            annotationId: id,
            ...notePage(entry),
            annotationMetadata: {
              content: prepared.noteContent,
              ...(entry.noteEntity.private === true ? { private: true } : {}),
            },
            unsavedReferences: prepared.unsavedReferences,
            relatedContentIds: prepared.relatedContentIds,
            publicToken: entry.publicToken,
            sharedResourceId: entry.sharedResourceId,
            tag_ids: entry.tag_ids,
            isUpdate: entry.isUpdate,
            expectedUpdatedAt: getRetryExpectedUpdatedAt(entry),
          }),
        catch: (error) => error,
      }),
    );
    if (Result.isFailure(save)) {
      if (isStaleAnnotationConflictError(save.failure)) {
        yield* handleStaleAnnotationConflictEffect({
          deps,
          ownerId,
          entry,
          isCurrent,
          rememberMatched: params.rememberMatched,
        });
        return "conflict";
      }
      // An automatic replay can save the note while this retry waits.
      const draft = yield* Effect.result(
        deps.hasUnsavedAnnotationSaveEntry(entry),
      );
      if (Result.isSuccess(draft) && !draft.success) return "skipped";
      return yield* Effect.fail(save.failure);
    }
    const saveResult = save.success;
    const saveContentResult =
      saveResult && !("processingRequestId" in saveResult)
        ? saveResult
        : undefined;
    const saveReceiptResult =
      saveResult && "processingRequestId" in saveResult
        ? saveResult
        : undefined;
    let sourcePageId: string | undefined;
    let receiptSavedRevision: SavedAnnotationRevision | undefined;
    if (saveReceiptResult) {
      yield* params.releaseEditsBehind();
      const waited = yield* Effect.result(
        waitForStoredNote(
          deps.bgModules.pageInteractions,
          saveReceiptResult.processingRequestId,
          (resolvedId) => {
            sourcePageId = resolvedId;
          },
        ),
      );
      if (Result.isFailure(waited)) {
        if (isStaleAnnotationConflictError(waited.failure)) {
          yield* handleStaleAnnotationConflictEffect({
            deps,
            ownerId,
            entry,
            isCurrent,
            rememberMatched: params.rememberMatched,
          });
          return "conflict";
        }
        return yield* Effect.fail(waited.failure);
      }
      if (
        waited.success.annotationUpdatedAt !== undefined ||
        waited.success.annotationUpdatedAtIso
      ) {
        receiptSavedRevision = {
          ...(waited.success.annotationUpdatedAt !== undefined
            ? { updatedAt: waited.success.annotationUpdatedAt }
            : {}),
          ...(waited.success.annotationUpdatedAtIso
            ? { updatedAtIso: waited.success.annotationUpdatedAtIso }
            : {}),
        };
      }
    }
    const receiptSavedSourceEntity =
      saveReceiptResult && prepared.sourceRef
        ? yield* resolveReceiptSavedSource({
            sourcePageId,
            pageInteractions: deps.bgModules.pageInteractions,
            sourceContentUnsavedReference: prepared.sourceRef,
            noteId: id,
          })
        : undefined;
    yield* deps.removeUnsavedAnnotationSaveEntries(entry);
    const savedRevision =
      extractSavedAnnotationRevision(saveContentResult?.entity) ??
      receiptSavedRevision;
    if (savedRevision) {
      params.onServerRevisionSaved?.(savedRevision);
    }
    if (isCurrent()) {
      applyRetriedNoteSource({
        deps,
        retrySourceRef: prepared.sourceRef,
        storedSource: prepared.storedSource,
        saveContentResult,
        receiptSavedSourceEntity,
        targetContentId: entry.targetContentId,
        noteId: id,
      });
      deps.applySavedUnsavedReferenceEntities({
        saveResult: saveContentResult,
        unsavedReferences: prepared.unsavedReferences,
      });
      deps.markOptimisticNotePersisted(id, savedRevision);
    }
    return "succeeded";
  });
}
