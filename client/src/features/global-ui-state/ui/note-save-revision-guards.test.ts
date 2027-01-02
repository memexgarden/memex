import { expect, it } from "vitest";
import type { ContentEntity } from "@app/common/features/page-interactions/types";
import { createOutbox } from "@/features/page-interactions/logic/test-save-outbox";
import {
  buildPageEntity,
  setupGlobalUILogicTest,
} from "./test-fixtures/global-ui-harness";
import { watchCloudCalls } from "./test-fixtures/cloud-call-watch";
import {
  buildSavedPage,
  runOnTestServer,
  seedOwnNote,
  setupSharedReadApp,
} from "./test-fixtures/shared-read-app";

runOnTestServer();

const buildNote = (text: string, refId?: string) => ({
  type: "doc",
  content: [
    ...(refId
      ? [{ type: "memex-reference", attrs: { contentId: refId } }]
      : []),
    { type: "paragraph", content: [{ type: "text", text }] },
  ],
});

it("blocks editing a restored unsaved create over a remote revision on the server", async () => {
  const { localArea } = createOutbox();
  const app = await setupSharedReadApp({ localArea });
  const { firstUser, globalLogic } = app;
  const server = watchCloudCalls(app);
  const { note, page, externalId } = await seedOwnNote(app);

  // Device 2 already saved revision B on the server for this note id.
  globalLogic.addContentEntitiesToCache([buildSavedPage(page, externalId)]);
  await globalLogic.loadNotesForContentId(page, true);
  await globalLogic.saveNoteToPage(buildNote("Remote B"), page, note, true);

  // Browser 1 reopens with an unsaved create draft (no baseUpdatedAt) restored
  // into the cache, then the user edits that card directly.
  const browser1 = await setupGlobalUILogicTest({
    initialUser: firstUser,
    modules: app.modules,
  });
  browser1.globalLogic.addContentEntitiesToCache([
    buildSavedPage(page, externalId),
    {
      id: note,
      type: "annotation",
      user_id: firstUser.id,
      text: "Draft A",
      content: buildNote("Draft A"),
      created_at: 1000,
      updated_at: 1000,
      tag_ids: [],
      unsaved: true,
      localSaveFailed: true,
    } as ContentEntity,
  ]);

  await browser1.globalLogic.saveNoteToPage(
    buildNote("Edited Draft A2"),
    page,
    note,
    true,
  );

  expect(
    (await server.saved(firstUser.id)).find(({ id }) => id === note)?.metadata
      ?.text,
  ).toBe("Remote B");
  expect(
    browser1.globalLogic.state.preservedLocalNoteDraftsById[note]?.text,
  ).toBe("Edited Draft A2");
  expect(
    JSON.stringify(browser1.globalLogic.state.contentEntities[note]),
  ).toContain("Remote B");
}, 30_000);

it("does not advance cached revision on privacy toggle when another device changed tags or references", async () => {
  const { localArea } = createOutbox();
  const app = await setupSharedReadApp({ localArea });
  const { firstUser, globalLogic, sql } = app;
  const server = watchCloudCalls(app);
  const { note, page, externalId } = await seedOwnNote(app);
  globalLogic.addContentEntitiesToCache([buildSavedPage(page, externalId)]);

  await globalLogic.loadNotesForContentId(page, true);
  const initialRevision =
    globalLogic.state.contentEntities[note]?.updated_at_iso;
  expect(initialRevision).toBeTruthy();

  // Another device attaches a tag on the server (leaving content identical).
  const tagId = crypto.randomUUID();
  const extraPageId = crypto.randomUUID();
  await sql.exec(
    `insert into public.user_tags (id, user_id, name, type) values ('${tagId}', '${firstUser.id}', 'remote-tag', 'tag');`,
  );
  await sql.exec(
    `insert into public.user_content_entity_tags (user_id, content_entity_id, tag_id, confidence) values ('${firstUser.id}', '${note}', '${tagId}', 3);`,
  );
  await sql.exec(
    `insert into public.content_entities (id, user_id, type, external_id, metadata) values ('${extraPageId}', '${firstUser.id}', 'web', 'https://example.com/${extraPageId}', '{}'::jsonb);`,
  );
  await sql.exec(
    `insert into public.content_entities_relationships (source_id, target_id, relationship_type) values ('${note}', '${extraPageId}', 'reference');`,
  );

  // Toggling privacy sees the extra tag and reference, so it must NOT adopt
  // the post-toggle revision into the stale client cache.
  await globalLogic.setNotePrivate(note, true);
  expect(globalLogic.state.contentEntities[note]?.updated_at_iso).toBe(
    initialRevision,
  );

  // Editing now uses the pre-toggle revision, conflicts cleanly against the
  // server's newer revision, and preserves the local edit.
  await globalLogic.saveNoteToPage(
    buildNote("Stale edit after remote tag change"),
    page,
    note,
    true,
  );
  expect(globalLogic.state.preservedLocalNoteDraftsById[note]?.text).toBe(
    "Stale edit after remote tag change",
  );
  expect(
    (await server.saved(firstUser.id)).find(({ id }) => id === note)?.metadata
      ?.text,
  ).not.toBe("Stale edit after remote tag change");
}, 30_000);

it("adopts the post-toggle revision on a freshly saved highlight note whose server links include its page", async () => {
  const { localArea } = createOutbox();
  const app = await setupSharedReadApp({ localArea });
  const { firstUser, globalLogic } = app;
  const server = watchCloudCalls(app);
  const { page, externalId } = await seedOwnNote(app);

  const highlightId = crypto.randomUUID();
  const highlight = {
    id: highlightId,
    type: "selector",
    selector_type: "text_selector",
    target_id: page,
    quote: "highlighted phrase",
    unsaved: true,
  } as unknown as ContentEntity;
  globalLogic.addContentEntitiesToCache([
    {
      ...buildPageEntity(page, { external_id: externalId }),
      unsaved: false,
    } as ContentEntity,
    highlight,
  ]);

  const noteId = crypto.randomUUID();
  await globalLogic.saveNoteToPage(
    buildNote("Initial highlight note", highlightId),
    highlightId,
    noteId,
    false,
  );
  const savedRevision =
    globalLogic.state.contentEntities[noteId]?.updated_at_iso;
  expect(savedRevision).toBeTruthy();

  // Toggle privacy before reloading notes (client cache has [highlightId],
  // server returns [highlightId, page]).
  await globalLogic.setNotePrivate(noteId, true);
  const afterPrivacy =
    globalLogic.state.contentEntities[noteId]?.updated_at_iso;
  expect(afterPrivacy).toBeTruthy();
  expect(afterPrivacy).not.toBe(savedRevision);

  // Follow-up edit on the same device must succeed with no false conflict.
  await globalLogic.saveNoteToPage(
    buildNote("Updated highlight note", highlightId),
    highlightId,
    noteId,
    true,
  );
  expect(globalLogic.state.preservedLocalNoteDraftsById).toEqual({});
  expect(globalLogic.state.contentEntities[noteId]).not.toHaveProperty(
    "localSaveFailed",
  );
  expect(
    (await server.saved(firstUser.id)).find(({ id }) => id === noteId)?.metadata
      ?.text,
  ).toBe("Updated highlight note");
}, 30_000);

it("passes the committed revision from a retried create to an edit queued while the retry is running", async () => {
  const { localArea } = createOutbox();
  const app = await setupSharedReadApp({ localArea });
  const { firstUser, globalLogic } = app;
  const server = watchCloudCalls(app);
  const { page, externalId } = await seedOwnNote(app);
  globalLogic.addContentEntitiesToCache([buildSavedPage(page, externalId)]);

  // Simulate an initial failed create backup.
  const noteId = crypto.randomUUID();
  const failedCreateEntry = {
    annotationId: noteId,
    targetContentId: page,
    referenceCacheKey: page,
    noteEntity: {
      id: noteId,
      type: "annotation" as const,
      user_id: firstUser.id,
      content: buildNote("Initial failed create"),
      created_at: 1000,
      updated_at: 1000,
      tag_ids: [],
      unsaved: true,
      localSaveFailed: true,
    },
    relatedContentIds: [page],
    unsavedReferences: [],
    tag_ids: [],
    isUpdate: false,
    savedAt: 1,
  };
  await localArea.set({
    "memex-unsaved-annotation-saves-v1": { entries: [failedCreateEntry] },
  });
  await globalLogic.loadUnsavedAnnotationSavesFromLocalStorage();

  // Hold the retry's server save so we can queue an edit while it is running.
  const saves = server.holdEach("save-content-entity");
  const retryPromise = globalLogic.retryUnsavedAnnotationSaves([noteId]);
  const retryCall = await saves.next();

  const queuedEditPromise = globalLogic.saveNoteToPage(
    buildNote("Edit queued during retry"),
    page,
    noteId,
    true,
  );

  // Let the retry commit on the server, then let the queued edit run.
  retryCall.release();
  const editCall = await saves.next(1);
  editCall.release();

  const [retryResult] = await Promise.all([retryPromise, queuedEditPromise]);
  expect(retryResult).toEqual({ succeeded: [noteId], failed: [] });
  expect(globalLogic.state.preservedLocalNoteDraftsById).toEqual({});
  expect(globalLogic.state.contentEntities[noteId]).not.toHaveProperty(
    "localSaveFailed",
  );
  expect(
    (await server.saved(firstUser.id)).find(({ id }) => id === noteId)?.metadata
      ?.text,
  ).toBe("Edit queued during retry");
}, 30_000);
