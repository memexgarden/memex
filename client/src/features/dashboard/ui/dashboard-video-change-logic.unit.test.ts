// @vitest-environment happy-dom
import type { JSONContent } from "@tiptap/core";
import { expect, it } from "vitest";
import type { ContentEntity } from "@app/common/features/page-interactions/types";
import { setupLogicTest } from "@/features/core/tests/full-application";
import type { MemexEditorRef } from "@/features/editor/types";
import {
  buildPageEntity,
  buildTestUser,
} from "@/features/global-ui-state/ui/test-fixtures/global-ui-harness";
import { DEFAULT_NOTES_EDITOR_ID } from "@/features/notes-list/types";
import { DashboardVideoChangeLogic } from "./dashboard-video-change-logic";
import { setupDashboardLogicTest } from "./test-dashboard-logic";

const moment = { id: "moment", type: "selector" } as ContentEntity;
const note = buildPageEntity("note");
const draftText: JSONContent = {
  type: "doc",
  content: [
    {
      type: "paragraph",
      content: [
        { type: "memex-inline-reference", attrs: { contentId: "moment" } },
        { type: "text", text: "not saved" },
      ],
    },
  ],
};

async function setup() {
  const { logic: dashboard, globalLogic } = await setupDashboardLogicTest({
    inputs: { context: "sidebar" },
  });
  const firstPage = buildPageEntity("first-page");
  globalLogic.addContentEntitiesToCache([firstPage]);
  globalLogic.setCurrentContentEntity(firstPage.id);
  const unpinned: string[] = [];
  const inputs = {
    dashboard,
    unpinTranscript: (videoId: string) => unpinned.push(videoId),
    isNotesOpen: true,
  };
  const { logic } = await setupLogicTest(
    {},
    () =>
      new DashboardVideoChangeLogic({
        globalLogic,
        events: globalLogic.events,
        initialInputs: inputs,
      }),
  );
  return {
    dashboard,
    globalLogic,
    inputs,
    logic,
    unpinned,
    writeNote: (content: JSONContent | null, editorId?: string) =>
      globalLogic.registerEditor(editorId ?? DEFAULT_NOTES_EDITOR_ID, {
        isEmpty: () => content == null,
        isEditable: () => true,
        getEditorJSONState: () => content,
      } as unknown as MemexEditorRef),
    waiting: () =>
      globalLogic
        .getPendingEditorCommands(DEFAULT_NOTES_EDITOR_ID)
        .flatMap(({ operations }) => operations),
    change: (
      from: string | undefined,
      videoId: string | undefined,
      otherPage = "home",
    ) => {
      globalLogic.setCurrentContentEntity(undefined);
      return globalLogic.events.emit({
        type: "pageReplaced",
        videoId,
        pageKey: videoId ?? otherPage,
        earlier: {
          pageKey: from ?? otherPage,
          videoId: from,
          contentIds: [`${from}-page`],
          contentEntities: { moment, note, [firstPage.id]: firstPage },
        },
      });
    },
  };
}

it("shows the notes of the next video, and gives a draft back on its own video", async () => {
  const { dashboard, logic, unpinned, writeNote, waiting, change } =
    await setup();
  dashboard.showNotesForDashboardRequest({ contentEntityId: "first-page" });
  writeNote(draftText);

  await change("first", "second");
  expect(unpinned).toEqual(["first"]);
  expect(dashboard.state).toMatchObject({
    showNotes: true,
    selectedContentId: undefined,
    notesContentStack: [],
  });
  expect(logic.state.changeCount).toBe(1);
  expect(waiting()).toEqual([]);

  writeNote(null);
  await change("second", "first");
  const draft = {
    type: "setDocumentContent",
    content: draftText,
    contentEntities: [moment],
  };
  expect(waiting()).toEqual([draft]);

  // The person leaves again before the note editor opened.
  await change("first", undefined);
  expect(waiting()).toEqual([]);
  await change("second", "first");
  expect(waiting()).toEqual([draft]);
});

it("gives a draft back when the person returns through YouTube Home", async () => {
  const { writeNote, waiting, change } = await setup();
  writeNote(draftText);
  await change("first", undefined);
  writeNote(null);
  await change(undefined, "first");
  expect(waiting()).toMatchObject([{ content: draftText }]);
});

it("gives a draft of YouTube Home back there, and not on another page", async () => {
  const { writeNote, waiting, change } = await setup();
  writeNote(draftText);
  await change(undefined, "first");
  writeNote(null);
  await change("first", undefined, "search");
  expect(waiting()).toEqual([]);
  await change(undefined, "first", "search");
  await change("first", undefined);
  expect(waiting()).toMatchObject([{ content: draftText }]);
});

it("keeps the reply that the person writes to a note", async () => {
  const { dashboard, globalLogic, logic, writeNote, waiting, change } =
    await setup();
  dashboard.showNotesForDashboardRequest({ contentEntityId: "first-page" });
  dashboard.openNestedNotes("note");
  const stack = dashboard.getNotesContentStack();
  expect(stack).toEqual([undefined, "note"]);

  writeNote(draftText);
  await change("first", "second");
  expect(dashboard.getNotesContentStack()).toEqual(stack);
  // The save of the reply needs it.
  expect(globalLogic.state.contentEntities).toHaveProperty("note");

  // Without a reply, the notes follow the video.
  writeNote(null);
  await change("first", "second");
  expect(dashboard.getNotesContentStack()).toEqual([]);
  expect(waiting()).toEqual([]);
  expect(logic.state.changeCount).toBe(1);
});

it("leaves the focus on the page only while the notes stay open", async () => {
  const { logic, inputs, change } = await setup();
  await change("first", "second");
  expect(logic.state.keepsFocusOnPage).toBe(true);
  logic.receiveInputs({ ...inputs, isNotesOpen: false });
  expect(logic.state.keepsFocusOnPage).toBe(false);
  await change("second", "third");
  expect(logic.state.keepsFocusOnPage).toBe(false);
});

it("does not give a draft to another account", async () => {
  const { globalLogic, writeNote, waiting, change } = await setup();
  writeNote(draftText);
  await change("first", "second");
  writeNote(null);
  globalLogic.acceptAuthenticatedUser(buildTestUser({ id: "another-account" }));
  await change("second", "first");
  expect(waiting()).toEqual([]);
});

it("keeps the notes of another item, and a saved note in edit", async () => {
  const { dashboard, globalLogic, logic, writeNote, change } = await setup();
  globalLogic.addContentEntitiesToCache([buildPageEntity("library-item")]);
  dashboard.showNotesForDashboardRequest({ contentEntityId: "library-item" });
  await change("first", "second");
  expect(dashboard.state.selectedContentId).toBe("library-item");

  globalLogic.setCurrentContentEntity("first-page");
  dashboard.showNotesForDashboardRequest({});
  writeNote(draftText, "notes-list-note");
  await change("first", "second");
  expect(dashboard.state.selectedContentId).toBe("first-page");
  // The save of the note needs it.
  expect(globalLogic.state.contentEntities).toHaveProperty("note");
  expect(logic.state.changeCount).toBe(0);
});
