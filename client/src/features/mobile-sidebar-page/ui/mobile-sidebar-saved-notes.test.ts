import { expect, it, vi } from "vitest";
import { getContentIdForUrl } from "@app/common/features/core/utils/content/content-entity-utils";
import { buildTestEntitlements } from "@/features/global-ui-state/ui/test-fixtures/content-script-harness";
import { watchCloudCalls } from "@/features/global-ui-state/ui/test-fixtures/cloud-call-watch";
import {
  runOnTestServer,
  setupSharedReadApp,
} from "@/features/global-ui-state/ui/test-fixtures/shared-read-app";
import {
  openSidebarView,
  settle,
} from "./test-fixtures/mobile-sidebar-page-harness";

runOnTestServer();

/**
 * A page that another device saved with a note after it opened here. The website
 * view tells the sidebar about the save, and the read of the notes waits.
 */
async function openJustSavedPage() {
  const shared = await setupSharedReadApp({
    entitlements: buildTestEntitlements(),
  });
  const { saved } = watchCloudCalls(shared);
  const sidebar = await openSidebarView(shared);
  const { app, globalLogic, firstUser, sql } = sidebar;
  const url = `https://news.example.com/${crypto.randomUUID()}`;
  app.openPage({ url, documentKey: "document-1" });
  await vi.waitFor(
    () => expect(globalLogic.state.pageReadyForStorageOps).toBe(true),
    { timeout: 10_000 },
  );
  const { rows } = await sql.query<{ id: string }>(
    "insert into public.content_entities(user_id,type,metadata,external_id) values ($1,'annotation',$2,null),($1,'web',$3,$4) returning id",
    [
      firstUser.id,
      JSON.stringify({ content: { type: "doc", content: [] } }),
      JSON.stringify({
        url,
        normalized_url: url.replace("https://", ""),
        title: "A story",
      }),
      getContentIdForUrl(url),
    ],
  );
  const [noteId, pageId] = rows.map(({ id }) => id);
  await sql.query(
    "insert into public.user_content_entities(user_id,content_id) values ($1,$2),($1,$3)",
    [firstUser.id, noteId, pageId],
  );
  await sql.query(
    "insert into public.content_entities_relationships(source_id,target_id) values ($1,$2)",
    [noteId, pageId],
  );
  const reads = shared.holdRequests("POST", [
    "get_current_user_page_annotations_grouped",
  ]);
  const shownId = globalLogic.state.currentContentEntity!;
  app.emitFromPage("viewer-content-bridge-sync", "frameStateUpdate", {
    contentEntities: {
      [shownId]: { id: shownId, type: "web", unsaved: false },
    },
  });
  await vi.waitFor(() => expect(reads.length).toBeGreaterThan(0), {
    timeout: 10_000,
  });
  expect(globalLogic.state.currentContentEntity).toBe(pageId);
  return {
    ...sidebar,
    pageId,
    reads,
    hasNote: async () =>
      (await saved(firstUser.id)).some(({ id }) => id === noteId),
    deleteNote: () =>
      app.callFromPage("pageInteractions", "deleteAnnotation", {
        annotationContentId: noteId,
      }),
  };
}

it("holds a note action until the notes of the just saved page are there", async () => {
  const { globalLogic, reads, hasNote, deleteNote } = await openJustSavedPage();
  // The page can still take highlights during the read.
  expect(globalLogic.state.pageReadyForStorageOps).toBe(true);

  const answer = vi.fn();
  const call = deleteNote().then(answer);
  await settle();
  expect(answer).not.toHaveBeenCalled();
  expect(await hasNote()).toBe(true);

  for (const read of reads) read.release();
  await call;
  expect(await hasNote()).toBe(false);
}, 30_000);

it("answers a waiting note action when the notes could not be read", async () => {
  const { reads, reports, hasNote, deleteNote } = await openJustSavedPage();

  const refused = expect(deleteNote()).rejects.toThrow("this note");
  await settle();
  for (const read of reads) read.fail();
  await refused;

  await vi.waitFor(() =>
    expect(reports()).toContainEqual(
      expect.stringContaining("mobile-sidebar:load-saved-notes"),
    ),
  );
  expect(await hasNote()).toBe(true);
}, 30_000);

it("reads the notes again when the view closed during the read", async () => {
  const { globalLogic, logic, pageId, reads, hasNote, deleteNote } =
    await openJustSavedPage();

  await logic.cleanup();
  for (const read of reads) read.release();
  await vi.waitFor(() =>
    expect(globalLogic.state.notesLoadStateByContentEntityId[pageId]).toBe(
      "success",
    ),
  );
  const readsBefore = reads.length;
  await logic.initialize();
  await vi.waitFor(() => expect(reads.length).toBeGreaterThan(readsBefore), {
    timeout: 10_000,
  });
  const call = deleteNote();
  for (const read of reads) read.release();
  await call;
  expect(await hasNote()).toBe(false);
}, 30_000);
