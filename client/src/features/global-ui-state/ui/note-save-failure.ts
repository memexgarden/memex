import { Effect } from "effect";
import { isReadOnlyDemoAccountError } from "@app/common/features/core/utils/read-only-demo-error";
import { isStaleAnnotationConflictError } from "@app/common/features/annotations/types";
import type { AnnotationEntity } from "@app/common/features/page-interactions/types";
import type { ExtUIEvent } from "@/features/core/live/ui/types";
import type {
  SaveNoteToPageRequest,
  SaveNoteToPageResult,
  UnsavedAnnotationSaveEntry,
} from "./annotation-save-types";
import type { GlobalUIPartDeps } from "./global-ui-host";
import { handleStaleAnnotationConflictEffect } from "./note-save-conflict";

type NoteSaveFailureDeps = Pick<
  GlobalUIPartDeps,
  | "bgModules"
  | "decrementInFlightSourceContentSave"
  | "emitSharedEvent"
  | "events"
  | "getState"
  | "hasInFlightSourceContentSave"
  | "markUnsavedAnnotationSaveMatched"
  | "removeUnsavedAnnotationSaveEntries"
  | "rollbackOptimisticNoteCache"
  | "services"
  | "setSharedState"
  | "showReadOnlyDemoAccountOverlay"
  | "upsertUnsavedAnnotationSaveEntry"
>;

export function handleNoteSaveFailureEffect(params: {
  deps: NoteSaveFailureDeps;
  error: unknown;
  request: SaveNoteToPageRequest;
  sameAccount: () => boolean;
  noteId: AnnotationEntity["id"] | undefined;
  optimisticReferenceTargetId: string;
  optimisticCacheSnapshot:
    ReturnType<GlobalUIPartDeps["applyOptimisticNoteToCache"]> | undefined;
  unsavedAnnotationSaveEntry: UnsavedAnnotationSaveEntry | undefined;
  draft: UnsavedAnnotationSaveEntry | undefined;
  trackedSourceContentSave: boolean;
  sourceSaveTrackingHandedOff: boolean;
  keepDraftOfPreviousAccount: (
    draft: UnsavedAnnotationSaveEntry,
  ) => Effect.Effect<void, unknown>;
}): Effect.Effect<SaveNoteToPageResult, unknown> {
  const {
    deps,
    error,
    request,
    sameAccount,
    noteId,
    optimisticReferenceTargetId,
    optimisticCacheSnapshot,
    unsavedAnnotationSaveEntry,
    draft,
    trackedSourceContentSave,
    sourceSaveTrackingHandedOff,
    keepDraftOfPreviousAccount,
  } = params;
  const { targetContentId } = request;
  return Effect.gen(function* () {
    const isConflict = isStaleAnnotationConflictError(error);
    if (!isConflict) {
      deps.bgModules.errorHandling.events.emitDetached({
        type: "captureError",
        error,
        options: {
          context: "global-ui-state:note-save",
          errorClass: "red",
        },
      });
    }
    if (trackedSourceContentSave && !sourceSaveTrackingHandedOff) {
      deps.decrementInFlightSourceContentSave(targetContentId);
    }
    const state = deps.getState();
    const page = state.contentEntities[targetContentId];
    if (
      request.isCurrent() &&
      (trackedSourceContentSave ||
        unsavedAnnotationSaveEntry?.unsavedReferences.some(
          (ref) => ref.pendingPage,
        )) &&
      !isReadOnlyDemoAccountError(error) &&
      !isConflict &&
      page &&
      page.type !== "pdf" &&
      (!deps.hasInFlightSourceContentSave(targetContentId) ||
        state.pendingSearchEntries[targetContentId]?.loadState === "running")
    ) {
      deps.setSharedState({
        contentEntities: {
          ...state.contentEntities,
          [targetContentId]: { ...page, unsaved: true },
        },
        failedPageSave: { pageId: targetContentId, noteId },
      });
    }
    // A read-only denial cannot be retried as an offline draft.
    const readOnly = isReadOnlyDemoAccountError(error);
    const fallbackDraft =
      !readOnly &&
      unsavedAnnotationSaveEntry == null &&
      draft != null &&
      noteId != null &&
      optimisticCacheSnapshot != null
        ? {
            ...draft,
            annotationId: noteId,
            noteEntity: {
              ...draft.noteEntity,
              id: noteId,
            },
          }
        : undefined;
    const entryToPreserve = unsavedAnnotationSaveEntry ?? fallbackDraft;
    if (
      request.isCurrent() &&
      noteId != null &&
      optimisticCacheSnapshot != null &&
      (readOnly || entryToPreserve == null)
    ) {
      deps.rollbackOptimisticNoteCache({
        noteId,
        targetContentId: optimisticReferenceTargetId,
        ...optimisticCacheSnapshot,
      });
    }
    if (readOnly) {
      if (unsavedAnnotationSaveEntry)
        yield* Effect.ignore(
          deps.removeUnsavedAnnotationSaveEntries(unsavedAnnotationSaveEntry),
        );
      if (request.isCurrent()) deps.showReadOnlyDemoAccountOverlay();
      return;
    }
    if (entryToPreserve == null && !sameAccount() && draft) {
      const annotationId = noteId ?? request.pregeneratedId;
      if (annotationId) {
        yield* keepDraftOfPreviousAccount({
          ...draft,
          annotationId,
          noteEntity: {
            ...draft.noteEntity,
            id: annotationId,
            localSaveFailed: true,
          },
        });
        return annotationId;
      }
    }
    if (isConflict && entryToPreserve) {
      yield* deps.upsertUnsavedAnnotationSaveEntry(entryToPreserve);
      const refreshed = yield* handleStaleAnnotationConflictEffect({
        deps,
        ownerId: request.ownerId,
        entry: entryToPreserve,
        isCurrent: request.isCurrent,
      });
      if (
        !refreshed &&
        request.isCurrent() &&
        noteId != null &&
        optimisticCacheSnapshot != null
      ) {
        deps.rollbackOptimisticNoteCache({
          noteId,
          targetContentId: optimisticReferenceTargetId,
          ...optimisticCacheSnapshot,
        });
      }
      return noteId;
    }
    if (entryToPreserve != null) {
      const failedNoteEntity = {
        ...entryToPreserve.noteEntity,
        localSaveFailed: true,
      } as UnsavedAnnotationSaveEntry["noteEntity"];
      const failedEntry = {
        ...entryToPreserve,
        noteEntity: failedNoteEntity,
      };
      const failedNoteId = failedEntry.annotationId;
      if (request.isCurrent())
        deps.setSharedState({
          contentEntities: {
            ...deps.getState().contentEntities,
            [failedNoteId]: failedNoteEntity,
          },
        });
      yield* deps.upsertUnsavedAnnotationSaveEntry(failedEntry);
      if (!sameAccount()) return noteId;
      // oxlint-disable-next-line architecture/logic-signal -- Rule W: the note save runs to the end after cleanup, so its failure is still reported.
      deps.events.emitDetached({
        type: "showError",
        errorCategory: "red",
        message:
          "There was an issue saving your note. We saved it to local storage so you can retry",
      } as ExtUIEvent);
      return noteId;
    }

    // oxlint-disable-next-line architecture/logic-signal -- Rule W: the note save runs to the end after cleanup, so its failure is still reported.
    if (sameAccount())
      deps.events.emitDetached({
        type: "showError",
        errorCategory: "red",
        message: "Error saving note to page: " + (error as Error).message,
      } as ExtUIEvent);
    return yield* Effect.fail(error);
  });
}
