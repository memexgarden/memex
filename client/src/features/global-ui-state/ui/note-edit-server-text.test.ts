import { expect, it, onTestFinished } from "vitest";
import type { ContentEntity } from "@app/common/features/page-interactions/types";
import { selectIsCurrentPageSaved } from "@/features/dashboard/ui/action-bar/global-subscriptions";
import { SidebarCurrentPageNotesLogic } from "@/features/in-page-ui/ui/sidebar/sidebar-current-page-notes-logic";
import { createOutbox } from "@/features/page-interactions/logic/test-save-outbox";
import {
  buildPageEntity,
  setupGlobalUILogicTest,
} from "./test-fixtures/global-ui-harness";
import { watchCloudCalls } from "./test-fixtures/cloud-call-watch";
import {
  answerOutside,
  buildSavedPage,
  runOnTestServer,
  seedOwnNote,
  setupSharedReadApp,
} from "./test-fixtures/shared-read-app";

runOnTestServer();

const buildNote = (text: string) => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});

it("shows the kept edit when the server has the text of the first save", async () => {
  const { localArea, localEntry } = createOutbox();
  const app = await setupSharedReadApp({ localArea });
  const { first, firstUser, globalLogic, second, secondUser } = app;
  const { note, page, externalId } = await seedOwnNote(app);
  globalLogic.addContentEntitiesToCache([buildSavedPage(page, externalId)]);
  const saves = watchCloudCalls(app).holdEach("save-content-entity");
  const save = (text: string) =>
    globalLogic.saveNoteToPage(buildNote(text), page, note, true);
  const firstSave = save("First text");
  const { release } = await saves.next();
  const waitingEdit = save("Second text");

  await app.switchTo(second);
  globalLogic.acceptAuthenticatedUser(secondUser);
  release();
  await Promise.all([firstSave, waitingEdit]);
  expect(await localEntry("memex-unsaved-annotation-saves-v1")).toContain(
    "Second text",
  );
  await app.switchTo(first);
  globalLogic.acceptAuthenticatedUser(firstUser);
  await globalLogic.loadNotesForContentId(page, true);

  const keptEdit = {
    localSaveFailed: true,
    content: {
      content: expect.arrayContaining(buildNote("Second text").content),
    },
  };
  const { state } = globalLogic;
  expect(state.notesLoadStateByContentEntityId[page]).toBe("success");
  expect(state.contentEntities[note]).toMatchObject(keptEdit);
  expect(saves.requests).toHaveLength(1);

  // The app reads a note again when it hears that the note changed.
  await globalLogic.refreshContentEntities([note]);
  await expect
    .poll(() => globalLogic.state.contentEntities[note])
    .toMatchObject(keptEdit);
});

it("carries the server baseUpdatedAt across queued edits when a waiting edit is kept", async () => {
  const { localArea, localEntry } = createOutbox();
  const app = await setupSharedReadApp({ localArea });
  const { firstUser, globalLogic, second, secondUser } = app;
  const { note, page, externalId } = await seedOwnNote(app);
  globalLogic.addContentEntitiesToCache([buildSavedPage(page, externalId)]);
  await globalLogic.loadNotesForContentId(page, true);
  const initialUpdatedAt = globalLogic.state.contentEntities[note]?.updated_at;
  expect(typeof initialUpdatedAt).toBe("number");

  const saves = watchCloudCalls(app).holdEach("save-content-entity");
  const firstSave = globalLogic.saveNoteToPage(
    buildNote("Edited B"),
    page,
    note,
    true,
  );
  const { release } = await saves.next();
  const revertToA = globalLogic.saveNoteToPage(
    buildNote("Reverted A"),
    page,
    note,
    true,
  );

  await app.switchTo(second);
  globalLogic.acceptAuthenticatedUser(secondUser);
  release();
  await Promise.all([firstSave, revertToA]);

  const raw = await localEntry("memex-unsaved-annotation-saves-v1");
  expect(raw).toBeDefined();
  const stored = JSON.parse(raw!) as {
    entries: Array<{
      annotationId: string;
      isUpdate: boolean;
      baseUpdatedAt?: number;
      noteEntity: { user_id?: string };
    }>;
  };
  expect(stored.entries).toMatchObject([
    {
      annotationId: note,
      isUpdate: true,
      baseUpdatedAt: initialUpdatedAt,
      noteEntity: { user_id: firstUser.id },
    },
  ]);
});

it("keeps a saved note clean when a stale slow-save backup remains after reopening the page", async () => {
  const { localArea, localEntry } = createOutbox();
  const app = await setupSharedReadApp({ localArea });
  const { firstUser, globalLogic } = app;
  const server = watchCloudCalls(app);
  const url = `https://example.com/${crypto.randomUUID()}`;
  await answerOutside({
    address: url,
    body: "<html><body><p>MDN 204 body</p></body></html>",
  });
  const unsavedPageId = crypto.randomUUID();
  const noteId = crypto.randomUUID();
  globalLogic.addContentEntitiesToCache([
    {
      ...buildPageEntity(unsavedPageId, { external_id: url }),
      url,
      html: "<html><body><p>MDN 204 body</p></body></html>",
      unsaved: true,
    } as ContentEntity,
  ]);
  // Simulate closing the tab right after the slow-save backup is written while
  // the server finishes storing the page and note.
  const statusHold = app.holdNext("get_content_processing_wait_status");
  await globalLogic.saveNoteToPage(
    buildNote("Saved before tab close"),
    unsavedPageId,
    noteId,
  );
  await statusHold.reached;
  const storedBackup = await localEntry("memex-unsaved-annotation-saves-v1");
  expect(storedBackup).toContain("Saved before tab close");
  await expect
    .poll(async () =>
      (await server.saved(firstUser.id)).find(({ id }) => id === noteId),
    )
    .toBeDefined();
  statusHold.release();
  await expect
    .poll(() => localEntry("memex-unsaved-annotation-saves-v1"))
    .toBeUndefined();

  // Open a fresh UI instance with the captured slow-save backup still in
  // storage (matching a browser closed before waitForStoredNote cleared it).
  const reopened = await setupGlobalUILogicTest({
    initialUser: firstUser,
    modules: app.modules,
  });
  await localArea.set({
    "memex-unsaved-annotation-saves-v1": JSON.parse(storedBackup!),
  });
  const savedEntities = await server.saved(firstUser.id);
  const savedPage = savedEntities.find((entity) => entity.type === "web");
  const savedNote = savedEntities.find((entity) => entity.id === noteId);
  expect(savedPage).toBeDefined();
  expect(savedPage!.metadata).not.toHaveProperty("unsaved");
  expect(savedPage!.metadata).not.toHaveProperty("localSaveFailed");
  expect(savedNote?.metadata).not.toHaveProperty("unsaved");
  expect(savedNote?.metadata).not.toHaveProperty("localSaveFailed");
  reopened.globalLogic.addContentEntitiesToCache([
    buildSavedPage(savedPage!.id, url),
  ]);
  reopened.globalLogic.setCurrentContentEntity(savedPage!.id);
  const sidebarNotes = new SidebarCurrentPageNotesLogic({
    globalReader: reopened.globalLogic.reader,
  });
  onTestFinished(() => sidebarNotes.cleanup());
  await sidebarNotes.initialize();

  // Restore drafts before loading server notes (NotesListLogic startup order),
  // then reload the saved page and its notes from the real server RPC.
  await reopened.globalLogic.loadUnsavedAnnotationSavesFromLocalStorage();
  await reopened.globalLogic.loadNotesForContentId(savedPage!.id, true);

  expect(
    reopened.globalLogic.state.contentEntities[savedPage!.id],
  ).not.toMatchObject({ unsaved: true });
  expect(reopened.globalLogic.state.contentEntities[noteId]).not.toHaveProperty(
    "localSaveFailed",
  );
  expect(sidebarNotes.state.noteCount).toBe(1);
  expect(selectIsCurrentPageSaved(reopened.globalLogic.state)).toBe(true);
  expect(await localEntry("memex-unsaved-annotation-saves-v1")).toBeUndefined();
}, 30_000);
