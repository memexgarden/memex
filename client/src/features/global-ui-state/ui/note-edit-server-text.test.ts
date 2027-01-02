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

it("prevents retrying a slow note backup A over newer remote revision B while preserving local edits", async () => {
  const { localArea, localEntry } = createOutbox();
  const app = await setupSharedReadApp({ localArea });
  const { firstUser, globalLogic } = app;
  const server = watchCloudCalls(app);
  const url = `https://example.com/${crypto.randomUUID()}`;
  await answerOutside({
    address: url,
    body: "<html><body><p>Cross-device slow note page</p></body></html>",
  });
  const unsavedPageId = crypto.randomUUID();
  const noteId = crypto.randomUUID();
  globalLogic.addContentEntitiesToCache([
    {
      ...buildPageEntity(unsavedPageId, { external_id: url }),
      url,
      html: "<html><body><p>Cross-device slow note page</p></body></html>",
      unsaved: true,
    } as ContentEntity,
  ]);

  // Browser 1 starts slow save A and closes before waitForStoredNote clears the backup.
  const statusHold = app.holdNext("get_content_processing_wait_status");
  await globalLogic.saveNoteToPage(buildNote("Note A"), unsavedPageId, noteId);
  await statusHold.reached;
  const capturedBackupA = await localEntry("memex-unsaved-annotation-saves-v1");
  expect(capturedBackupA).toContain("Note A");
  await expect
    .poll(async () =>
      (await server.saved(firstUser.id)).find(({ id }) => id === noteId),
    )
    .toBeDefined();
  statusHold.release();
  await expect
    .poll(() => localEntry("memex-unsaved-annotation-saves-v1"))
    .toBeUndefined();

  // Device 2 loads Note A and edits it to Note B before Browser 1 reopens.
  const savedEntities = await server.saved(firstUser.id);
  const savedPage = savedEntities.find((entity) => entity.type === "web")!;
  const device2 = await setupGlobalUILogicTest({
    initialUser: firstUser,
    modules: app.modules,
  });
  device2.globalLogic.addContentEntitiesToCache([
    buildSavedPage(savedPage.id, url),
  ]);
  await device2.globalLogic.loadNotesForContentId(savedPage.id, true);
  await device2.globalLogic.saveNoteToPage(
    buildNote("Note B"),
    savedPage.id,
    noteId,
    true,
  );
  await expect
    .poll(
      async () =>
        (await server.saved(firstUser.id)).find(({ id }) => id === noteId)
          ?.metadata?.text,
    )
    .toBe("Note B");

  // Browser 1 reopens with backup A still on disk.
  await localArea.set({
    "memex-unsaved-annotation-saves-v1": JSON.parse(capturedBackupA!),
  });
  const reopened = await setupGlobalUILogicTest({
    initialUser: firstUser,
    modules: app.modules,
  });
  reopened.globalLogic.addContentEntitiesToCache([
    buildSavedPage(savedPage.id, url),
  ]);

  // Even a direct Retry before loading server notes must not overwrite B on the server.
  const directRetry = await reopened.globalLogic.retryUnsavedAnnotationSaves([
    noteId,
  ]);
  expect(directRetry.succeeded).toEqual([]);
  const afterDirectRetry = (await server.saved(firstUser.id)).find(
    ({ id }) => id === noteId,
  );
  expect(afterDirectRetry?.metadata?.text).toBe("Note B");

  // Reopen again with backup A and follow normal startup (load drafts, then load server notes).
  await localArea.set({
    "memex-unsaved-annotation-saves-v1": JSON.parse(capturedBackupA!),
  });
  const reopenedAfterLoad = await setupGlobalUILogicTest({
    initialUser: firstUser,
    modules: app.modules,
  });
  reopenedAfterLoad.globalLogic.addContentEntitiesToCache([
    buildSavedPage(savedPage.id, url),
  ]);
  await reopenedAfterLoad.globalLogic.loadUnsavedAnnotationSavesFromLocalStorage();
  await reopenedAfterLoad.globalLogic.loadNotesForContentId(savedPage.id, true);

  expect(
    reopenedAfterLoad.globalLogic.state.contentEntities[noteId],
  ).not.toHaveProperty("localSaveFailed");
  expect(
    JSON.stringify(reopenedAfterLoad.globalLogic.state.contentEntities[noteId]),
  ).toContain("Note B");
  expect(
    reopenedAfterLoad.globalLogic.state.preservedLocalNoteDraftsById[noteId]
      ?.text,
  ).toBe("Note A");
  expect(
    await reopenedAfterLoad.globalLogic.retryUnsavedAnnotationSaves([noteId]),
  ).toEqual({ succeeded: [], failed: [] });
  const afterLoadRetry = (await server.saved(firstUser.id)).find(
    ({ id }) => id === noteId,
  );
  expect(afterLoadRetry?.metadata?.text).toBe("Note B");
}, 30_000);

it("blocks retrying an edit backup and a legacy backup over newer remote revision B while keeping local edits accessible", async () => {
  const { localArea } = createOutbox();
  const app = await setupSharedReadApp({ localArea });
  const { firstUser, globalLogic } = app;
  const server = watchCloudCalls(app);
  const { note, page, externalId } = await seedOwnNote(app);
  globalLogic.addContentEntitiesToCache([buildSavedPage(page, externalId)]);
  await globalLogic.loadNotesForContentId(page, true);
  const initialNote = globalLogic.state.contentEntities[note]!;
  expect(typeof initialNote.updated_at).toBe("number");

  // Device 2 advances the server note to Edit B.
  const device2 = await setupGlobalUILogicTest({
    initialUser: firstUser,
    modules: app.modules,
  });
  device2.globalLogic.addContentEntitiesToCache([
    buildSavedPage(page, externalId),
  ]);
  await device2.globalLogic.loadNotesForContentId(page, true);
  await device2.globalLogic.saveNoteToPage(
    buildNote("Edit B"),
    page,
    note,
    true,
  );
  await expect
    .poll(
      async () =>
        (await server.saved(firstUser.id)).find(({ id }) => id === note)
          ?.metadata?.text,
    )
    .toBe("Edit B");

  // Case 1: Stale edit backup A carrying initial baseUpdatedAt cannot overwrite B.
  const staleEditEntry = {
    annotationId: note,
    targetContentId: page,
    referenceCacheKey: page,
    noteEntity: {
      ...initialNote,
      content: buildNote("Edit A"),
      unsaved: true,
      localSaveFailed: true,
      baseUpdatedAt: initialNote.updated_at,
      ...(initialNote.updated_at_iso
        ? { baseUpdatedAtIso: initialNote.updated_at_iso }
        : {}),
    },
    relatedContentIds: [page],
    unsavedReferences: [],
    tag_ids: [],
    isUpdate: true,
    savedAt: 1,
    baseUpdatedAt: initialNote.updated_at,
    ...(initialNote.updated_at_iso
      ? { baseUpdatedAtIso: initialNote.updated_at_iso }
      : {}),
  };
  await localArea.set({
    "memex-unsaved-annotation-saves-v1": { entries: [staleEditEntry] },
  });
  const browser1 = await setupGlobalUILogicTest({
    initialUser: firstUser,
    modules: app.modules,
  });
  browser1.globalLogic.addContentEntitiesToCache([
    buildSavedPage(page, externalId),
  ]);
  const staleRetry = await browser1.globalLogic.retryUnsavedAnnotationSaves([
    note,
  ]);
  expect(staleRetry).toEqual({ succeeded: [], failed: [note] });
  expect(
    (await server.saved(firstUser.id)).find(({ id }) => id === note)?.metadata
      ?.text,
  ).toBe("Edit B");
  expect(
    browser1.globalLogic.state.preservedLocalNoteDraftsById[note]?.text,
  ).toBe("Edit A");
  expect(
    JSON.stringify(browser1.globalLogic.state.contentEntities[note]),
  ).toContain("Edit B");
  expect(browser1.globalLogic.state.contentEntities[note]).not.toHaveProperty(
    "localSaveFailed",
  );
  // Subsequent Retry is a no-op once marked conflicted.
  expect(
    await browser1.globalLogic.retryUnsavedAnnotationSaves([note]),
  ).toEqual({ succeeded: [], failed: [] });

  // Case 2: Legacy backup without baseUpdatedAt also cannot overwrite B.
  const legacyEntry = {
    annotationId: note,
    targetContentId: page,
    referenceCacheKey: page,
    noteEntity: {
      ...initialNote,
      content: buildNote("Legacy A"),
      unsaved: true,
      localSaveFailed: true,
    },
    relatedContentIds: [page],
    unsavedReferences: [],
    tag_ids: [],
    isUpdate: true,
    savedAt: 2,
  };
  await localArea.set({
    "memex-unsaved-annotation-saves-v1": { entries: [legacyEntry] },
  });
  const browser1Legacy = await setupGlobalUILogicTest({
    initialUser: firstUser,
    modules: app.modules,
  });
  browser1Legacy.globalLogic.addContentEntitiesToCache([
    buildSavedPage(page, externalId),
  ]);
  const legacyRetry =
    await browser1Legacy.globalLogic.retryUnsavedAnnotationSaves([note]);
  expect(legacyRetry).toEqual({ succeeded: [], failed: [note] });
  expect(
    (await server.saved(firstUser.id)).find(({ id }) => id === note)?.metadata
      ?.text,
  ).toBe("Edit B");
  expect(
    browser1Legacy.globalLogic.state.preservedLocalNoteDraftsById[note]?.text,
  ).toBe("Legacy A");
}, 30_000);

it("saves a follow-up edit cleanly after loading via page notes and toggling privacy on the same device", async () => {
  const { localArea } = createOutbox();
  const app = await setupSharedReadApp({ localArea });
  const { firstUser, globalLogic } = app;
  const server = watchCloudCalls(app);
  const { note, page, externalId } = await seedOwnNote(app);
  globalLogic.addContentEntitiesToCache([buildSavedPage(page, externalId)]);

  await globalLogic.loadNotesForContentId(page, true);
  const loaded = globalLogic.state.contentEntities[note];
  expect(loaded?.type).toBe("annotation");
  expect(loaded?.updated_at_iso).toBeTruthy();

  await globalLogic.setNotePrivate(note, true);
  const afterPrivacy = globalLogic.state.contentEntities[note];
  expect(afterPrivacy?.updated_at_iso).toBeTruthy();
  expect(afterPrivacy?.updated_at_iso).not.toBe(loaded?.updated_at_iso);

  await globalLogic.saveNoteToPage(
    buildNote("Edited after privacy toggle"),
    page,
    note,
    true,
  );
  expect(globalLogic.state.preservedLocalNoteDraftsById).toEqual({});
  expect(globalLogic.state.contentEntities[note]).not.toHaveProperty(
    "localSaveFailed",
  );

  // Toggle privacy again directly after a local save (ProseMirror key order in
  // cache vs Postgres jsonb key order returned by set_annotation_private).
  await globalLogic.setNotePrivate(note, false);
  await globalLogic.saveNoteToPage(
    buildNote("Edited after second privacy toggle"),
    page,
    note,
    true,
  );
  expect(globalLogic.state.preservedLocalNoteDraftsById).toEqual({});
  expect(globalLogic.state.contentEntities[note]).not.toHaveProperty(
    "localSaveFailed",
  );
  const stored = (await server.saved(firstUser.id)).find(
    ({ id }) => id === note,
  );
  expect(stored?.metadata).toMatchObject({
    text: "Edited after second privacy toggle",
  });
  expect(stored?.metadata?.private).toBeUndefined();
}, 30_000);
