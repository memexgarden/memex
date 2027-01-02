import { expect, it } from "vitest";
import { getNotesListLoadError } from "./notes-list-load-error";

const loaded = {
  notesLoadState: "success",
  restoreUnsavedNotesState: "success",
  selectedSharedSourceNotesLoadState: "pristine",
  sharedNoteSourcesLoadState: "success",
} as const;

it.each([
  { label: "a failed refresh", state: {}, shown: "error" },
  {
    label: "a failed restore before the first load",
    state: { restoreUnsavedNotesState: "error" },
    shown: "pristine",
  },
] as const)("reports failed notes for $label", ({ state, shown }) => {
  expect(
    getNotesListLoadError({
      state: { ...loaded, ...state },
      notesLoadState: shown,
    }).hasNotesError,
  ).toBe(true);
});

it("reports no failed notes after another view loaded them", () => {
  expect(
    getNotesListLoadError({
      state: { ...loaded, notesLoadState: "error" },
      notesLoadState: "success",
    }),
  ).toEqual({ hasNotesError: false, message: null });
});

it("names failed shared notes apart from the notes that show", () => {
  const { hasNotesError, message } = getNotesListLoadError({
    state: { ...loaded, sharedNoteSourcesLoadState: "error" },
    notesLoadState: "success",
  });
  expect(hasNotesError).toBe(false);
  expect(message).not.toBeNull();
});
