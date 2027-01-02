import type { NotesListState } from "./logic-types";

/** What failed in the loads of a notes list, for the reader. */
export function getNotesListLoadError(params: {
  state: Pick<
    NotesListState,
    | "notesLoadState"
    | "restoreUnsavedNotesState"
    | "selectedSharedSourceNotesLoadState"
    | "sharedNoteSourcesLoadState"
  >;
  /** The load state of the shown notes, which another view can refresh too. */
  notesLoadState: string | undefined;
}): { hasNotesError: boolean; message: string | null } {
  const { state, notesLoadState } = params;
  const hasNotesError =
    notesLoadState === "error" ||
    (notesLoadState !== "success" &&
      notesLoadState !== "running" &&
      [
        state.restoreUnsavedNotesState,
        state.notesLoadState,
        state.selectedSharedSourceNotesLoadState,
      ].includes("error"));
  if (hasNotesError)
    return { hasNotesError, message: "Could not load the latest notes." };
  return {
    hasNotesError,
    message:
      state.sharedNoteSourcesLoadState === "error"
        ? "Could not load the shared notes."
        : null,
  };
}
