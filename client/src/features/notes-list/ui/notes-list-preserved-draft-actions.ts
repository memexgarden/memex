import { Effect } from "effect";
import type { ExtUIContextType } from "@/features/core/live/ui/types";
import type { NotesListViewLogicState } from "../utils/notes-list-view-state";

export function copyNotesListPreservedLocalDraft(params: {
  noteId: string;
  text: string;
  ownerId: string | undefined;
  isCurrent: () => boolean;
  clipboard: Pick<ExtUIContextType["services"]["clipboard"], "copyText">;
  errorHandling: Pick<ExtUIContextType["bgModules"]["errorHandling"], "events">;
  getState: () => Pick<
    NotesListViewLogicState,
    "copiedPreservedDraftNoteIds" | "preservedDraftCopyErrorByNoteId"
  >;
  setState: (
    updates: Partial<
      Pick<
        NotesListViewLogicState,
        "copiedPreservedDraftNoteIds" | "preservedDraftCopyErrorByNoteId"
      >
    >,
  ) => void;
}): Effect.Effect<void> {
  const { noteId, text } = params;
  return Effect.tryPromise({
    try: () => params.clipboard.copyText(text),
    catch: (error) => error,
  }).pipe(
    Effect.tap(() =>
      Effect.sync(() => {
        if (!params.isCurrent()) return;
        const errors = { ...params.getState().preservedDraftCopyErrorByNoteId };
        delete errors[noteId];
        params.setState({
          copiedPreservedDraftNoteIds: {
            ...params.getState().copiedPreservedDraftNoteIds,
            [noteId]: true,
          },
          preservedDraftCopyErrorByNoteId: errors,
        });
      }),
    ),
    Effect.catch((error) =>
      Effect.sync(() => {
        params.errorHandling.events.emitDetached({
          type: "captureError",
          error,
          options: {
            context: "notes-list:copy-preserved-local-draft",
            errorClass: "yellow",
          },
        });
        if (!params.isCurrent()) return;
        params.setState({
          preservedDraftCopyErrorByNoteId: {
            ...params.getState().preservedDraftCopyErrorByNoteId,
            [noteId]: "Could not copy local backup to clipboard.",
          },
        });
      }),
    ),
  );
}
