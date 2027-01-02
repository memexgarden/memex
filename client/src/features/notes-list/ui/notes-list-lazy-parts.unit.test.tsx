// @vitest-environment happy-dom
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { renderInApp } from "@/features/core/logic/use-logic-test-app";
import {
  lazyEntityResultList,
  lazyShareDisplayNameGate,
} from "@/features/core/live/ui/lazy-app-ui-modules";
import { ExtUIContext } from "@/features/core/live/ui/context-provider";
import { NotesListAnonymousUserHeader } from "./notes-list-display-name-prompts";
import { NotesListRepliesContent } from "./notes-list-search-content";
import { setupNotesListViewLogicTest } from "./test-notes-list-view-logic";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const renderNotes = (
  props: Partial<Parameters<typeof NotesListRepliesContent>[0]>,
) => (
  <ExtUIContext.Provider value={{ bgModules: {} } as never}>
    <NotesListRepliesContent
      {...({
        displayContext: "sidebar",
        selectedNotesRenderKey: "notes",
        noteIds: [],
        notesContentEntitySetLoadState: "running",
        shouldRenderNotesSearchList: true,
        ...props,
      } as Parameters<typeof NotesListRepliesContent>[0])}
    />
  </ExtUIContext.Provider>
);

it("loads the result cards only for a page with a note", async () => {
  const list = Promise.withResolvers<never>();
  const load = vi
    .spyOn(lazyEntityResultList, "load")
    .mockReturnValue(list.promise);
  const { rerender } = renderInApp(renderNotes({}));
  expect(screen.getByLabelText("Loading notes")).toBeTruthy();

  rerender(
    renderNotes({
      shouldShowEmptyNotesPlaceholder: true,
      shouldRenderNotesSearchList: false,
    }),
  );
  expect(screen.getByText("No notes yet")).toBeTruthy();
  expect(load).not.toHaveBeenCalled();

  rerender(
    renderNotes({
      noteIds: ["note"],
      notesContentEntitySetLoadState: "success",
    }),
  );
  expect(load).toHaveBeenCalledOnce();
  expect(screen.getByLabelText("Loading notes")).toBeTruthy();

  const EntityResultList = (props: { contentEntitySet: { ids: string[] } }) => (
    <div>{`Shows ${props.contentEntitySet.ids.join()}`}</div>
  );
  list.resolve({ EntityResultList } as never);
  expect(await screen.findByText("Shows note")).toBeTruthy();
});

it("loads the name dialog from its button and reports a failed load one time", async () => {
  const { logic, capturedErrors } = await setupNotesListViewLogicTest();
  const load = vi
    .spyOn(lazyShareDisplayNameGate, "load")
    .mockRejectedValue(new Error("Chunk missing"));
  renderInApp(
    <NotesListAnonymousUserHeader
      setIsAnonymousDisplayNameGateOpen={logic.setAnonymousDisplayNameGateOpen}
      preloadDisplayNameGate={logic.preloadShareDisplayNameGate}
    />,
  );
  const button = screen.getByText("edit");
  expect(load).not.toHaveBeenCalled();

  fireEvent.pointerDown(button);
  expect(load).toHaveBeenCalledOnce();
  fireEvent.focusIn(button);
  await expect
    .poll(() => capturedErrors)
    .toMatchObject([
      {
        type: "captureError",
        options: { context: "notes-list:preload-share-display-name-gate" },
      },
    ]);

  fireEvent.click(button);
  expect(logic.state.isAnonymousDisplayNameGateOpen).toBe(true);
});
