import { Effect } from "effect";
import {
  extractTextFromTiptapJSON,
  formatPreservedLocalDraftText,
} from "@app/common/features/annotations/types";
import { extractReferencesFromTiptapJSON as extractReferencesAndTagsFromTiptapJSON } from "@app/common/features/core/utils/content/extract-references-from-tiptap";
import type { ContentEntity } from "@app/common/features/page-interactions/types";
import type { ExtGlobalUIState, PreservedLocalNoteDraft } from "../types";
import { failOnThrow } from "../utils/fail-on-throw";
import type { UnsavedAnnotationSaveEntry } from "./annotation-save-types";
import type { GlobalUIPartDeps } from "./global-ui-host";
import { classifyUnsavedAnnotationDraft } from "./note-save-draft-reconcile";

function samePreservedDrafts(
  previous: ExtGlobalUIState["preservedLocalNoteDraftsById"],
  next: Record<string, PreservedLocalNoteDraft>,
): boolean {
  const prevKeys = Object.keys(previous);
  const nextKeys = Object.keys(next);
  if (prevKeys.length !== nextKeys.length) return false;
  return nextKeys.every((id) => {
    const a = previous[id];
    const b = next[id];
    return (
      a != null &&
      b != null &&
      a.userId === b.userId &&
      a.savedAt === b.savedAt &&
      a.text === b.text &&
      Boolean(a.hasNonTextConflict) === Boolean(b.hasNonTextConflict)
    );
  });
}

export function loadAndReconcileUnsavedAnnotationSaves(params: {
  deps: Pick<
    GlobalUIPartDeps,
    | "bgModules"
    | "emitSharedEvent"
    | "getSignal"
    | "getState"
    | "getUnsavedAnnotationSaveEntries"
    | "markUnsavedAnnotationSaveMatched"
    | "removeUnsavedAnnotationSaveEntries"
    | "serverAnnotationSnapshots"
    | "services"
    | "setSharedState"
  >;
  finishedBeforeRead: number;
  isEntryActiveOrNewer: (
    ownerId: string,
    annotationId: string,
    finishedBeforeRead: number,
  ) => boolean;
  isLocallyMarkedMatched: (
    ownerId: string,
    entry: UnsavedAnnotationSaveEntry,
  ) => boolean;
  rememberLocallyMarkedMatched: (
    ownerId: string,
    entry: UnsavedAnnotationSaveEntry,
  ) => void;
  resolvedReferenceId: (ownerId: string, draftId: string) => string | undefined;
  applyEntry: (
    entry: UnsavedAnnotationSaveEntry,
    referenceIds: ContentEntity["id"][],
  ) => void;
}): Effect.Effect<void> {
  const { deps, finishedBeforeRead } = params;
  const signal = deps.getSignal();
  const ownerId = deps.getState().user?.id;
  return Effect.tryPromise({
    try: () => deps.getUnsavedAnnotationSaveEntries(),
    catch: (error) => error,
  }).pipe(
    Effect.flatMap((entries) => {
      if (!ownerId || signal.aborted || deps.getState().user?.id !== ownerId)
        return Effect.void;
      const isFresh = (entry: UnsavedAnnotationSaveEntry) =>
        !signal.aborted &&
        deps.getState().user?.id === ownerId &&
        entry.noteEntity.user_id === ownerId &&
        !params.isEntryActiveOrNewer(
          ownerId,
          entry.annotationId,
          finishedBeforeRead,
        );
      const classify = (entry: UnsavedAnnotationSaveEntry) =>
        classifyUnsavedAnnotationDraft({
          state: deps.getState(),
          entry,
          serverSnapshot: deps.serverAnnotationSnapshots.get(
            ownerId,
            entry.annotationId,
          ),
          resolvedReferenceId: (draftId) =>
            params.resolvedReferenceId(ownerId, draftId),
          isMarkedMatched: params.isLocallyMarkedMatched(ownerId, entry),
        });
      const updates: Array<{
        entry: UnsavedAnnotationSaveEntry;
        kind: "confirm-remove" | "mark-matched";
        serverUpdatedAt?: number;
      }> = [];
      const preservedDrafts: Record<string, PreservedLocalNoteDraft> = {};
      for (const entry of entries) {
        if (!isFresh(entry)) continue;
        const { match, exposesPreservedCopy } = classify(entry);
        if (exposesPreservedCopy && entry.noteEntity.user_id) {
          const draftText = extractTextFromTiptapJSON({
            content: entry.noteEntity.content,
          }).trim();
          const storedEntity =
            deps.serverAnnotationSnapshots.get(ownerId, entry.annotationId)
              ?.annotation ??
            deps.getState().contentEntities[entry.annotationId];
          const storedText =
            storedEntity?.type === "annotation"
              ? extractTextFromTiptapJSON({
                  content: storedEntity.content,
                }).trim()
              : undefined;
          const hasNonTextConflict =
            storedText !== undefined && storedText === draftText;
          preservedDrafts[entry.annotationId] = {
            userId: entry.noteEntity.user_id,
            savedAt: entry.savedAt,
            text: hasNonTextConflict
              ? formatPreservedLocalDraftText(entry.noteEntity.content)
              : draftText,
            content: entry.noteEntity.content,
            ...(hasNonTextConflict ? { hasNonTextConflict: true } : {}),
          };
        }
        if (match === "confirm-remove") {
          updates.push({ entry, kind: match });
        } else if (match === "mark-matched") {
          params.rememberLocallyMarkedMatched(ownerId, entry);
          const updatedAt = deps.serverAnnotationSnapshots.get(
            ownerId,
            entry.annotationId,
          )?.annotation.updated_at;
          updates.push({
            entry,
            kind: match,
            serverUpdatedAt:
              typeof updatedAt === "number" && Number.isFinite(updatedAt)
                ? updatedAt
                : 0,
          });
        } else if (match === "apply") {
          params.applyEntry(
            entry,
            entry.relatedContentIds ??
              extractReferencesAndTagsFromTiptapJSON({
                content: entry.noteEntity.content,
              }).referenceContentIds,
          );
        }
      }
      if (
        !signal.aborted &&
        deps.getState().user?.id === ownerId &&
        !samePreservedDrafts(
          deps.getState().preservedLocalNoteDraftsById,
          preservedDrafts,
        )
      ) {
        deps.setSharedState({
          preservedLocalNoteDraftsById: preservedDrafts,
        });
      }
      return Effect.forEach(
        updates,
        ({ entry, kind, serverUpdatedAt }) =>
          Effect.suspend(() => {
            if (!isFresh(entry)) return Effect.void;
            if (
              kind === "confirm-remove" &&
              classify(entry).match !== "confirm-remove"
            ) {
              return Effect.void;
            }
            const write =
              kind === "confirm-remove"
                ? deps.removeUnsavedAnnotationSaveEntries(entry)
                : deps.markUnsavedAnnotationSaveMatched(
                    entry,
                    serverUpdatedAt ?? 0,
                  );
            return write.pipe(
              Effect.catch((error) =>
                Effect.sync(() => {
                  if (signal.aborted || deps.getState().user?.id !== ownerId)
                    return;
                  deps.bgModules.errorHandling.events.emitDetached({
                    type: "captureError",
                    error,
                    options: {
                      context: "global-ui-state:reconcile-unsaved-notes",
                      errorClass: "red",
                    },
                  });
                  deps.emitSharedEvent({
                    type: "showError",
                    errorCategory: "red",
                    message:
                      kind === "mark-matched"
                        ? "Could not update local note backup state. Refresh before retrying."
                        : "Could not clear a saved note backup from local storage.",
                  });
                  deps.services.logger.error(
                    "Failed to update stored unsaved annotation save",
                    { action: kind, error },
                  );
                }),
              ),
            );
          }),
        { discard: true },
      );
    }),
    failOnThrow,
    Effect.catch((error) =>
      Effect.sync(() => {
        if (!signal.aborted)
          deps.services.logger.error(
            "Failed to load unsaved annotation saves",
            { error },
          );
      }),
    ),
  );
}
