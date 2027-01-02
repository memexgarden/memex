import { expect, it } from "vitest";
import type { ContentEntity } from "@app/common/features/page-interactions/types";
import { mapPublicWebContentIdDeterministicSync } from "@app/common/features/core/utils/content/content-id-policy";
import type { UnsavedAnnotationSavesStorage } from "./annotation-save-types";
import { buildPageEntity } from "./test-fixtures/global-ui-harness";
import {
  answerOutside,
  runOnTestServer,
  setupSharedReadApp,
} from "./test-fixtures/shared-read-app";

runOnTestServer();

const buildNote = (text: string) => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});

/** A page that looks public in the browser, but that the server cannot read. */
async function setup() {
  const app = await setupSharedReadApp();
  const { globalLogic, sql } = app;
  const messages: string[] = [];
  globalLogic.events.listen((event) => {
    if (event.type === "showError") messages.push(event.message);
  });
  const url = `https://example.com/${crypto.randomUUID()}`;
  await answerOutside({ address: url, status: 403, body: "Forbidden" });
  const sharedId = mapPublicWebContentIdDeterministicSync({ externalId: url });
  const page = {
    ...buildPageEntity(sharedId, { external_id: url }),
    url,
    html: "<html><body><p>A page about slow thinking</p></body></html>",
    public_web_scope: "shared-public-web",
  } as ContentEntity;
  globalLogic.addContentEntitiesToCache([
    { ...page, unsaved: true } as ContentEntity,
  ]);
  globalLogic["setState"]({ currentContentEntity: sharedId });
  const entries = async () =>
    (
      (await app.bgModules.globalUI.getUnsavedAnnotationSaves()) as UnsavedAnnotationSavesStorage | null
    )?.entries ?? [];
  return {
    cloud: app.cloud,
    answerOnServer: app.answerOnServer,
    globalLogic,
    messages,
    sharedId,
    page,
    entries,
    bgModules: app.bgModules,
    save: (text: string, target = globalLogic.state.currentContentEntity!) =>
      globalLogic.saveNoteToPage(buildNote(text), target, crypto.randomUUID()),
    /** The server stored the first note, and with it the page. */
    pageIsSaved: () =>
      expect
        .poll(() => globalLogic["hasInFlightSourceContentSave"](sharedId), {
          timeout: 20_000,
        })
        .toBe(false),
    /** The texts of the stored notes, by the page that they belong to. */
    storedNotes: async () => {
      const { rows } = await sql.query<{ page: string; note: string }>(
        `select page.id as page, note.metadata->>'content' as note
           from public.content_entities page
           join public.content_entities_relationships link on link.target_id = page.id
           join public.content_entities note on note.id = link.source_id
          where page.external_id = $1 and note.type = 'annotation'`,
        [url],
      );
      return rows;
    },
  };
}

it("stores each note of a page that the server kept as a private copy", async () => {
  const app = await setup();

  await app.save("First note");
  await app.pageIsSaved();
  await app.save("Second note");
  await expect.poll(app.entries, { timeout: 20_000 }).toEqual([]);

  expect(app.messages).toEqual([]);
  const stored = await app.storedNotes();
  expect(stored.map(({ note }) => note)).toEqual(
    expect.arrayContaining([
      expect.stringContaining("First note"),
      expect.stringContaining("Second note"),
    ]),
  );
  expect(new Set(stored.map(({ page }) => page))).toEqual(
    new Set([app.globalLogic.state.currentContentEntity]),
  );
  expect(app.globalLogic.state.currentContentEntity).not.toBe(app.sharedId);
}, 60_000);

it("stores a note on Retry when it was sent with the ID of the shared page", async () => {
  const app = await setup();
  const { globalLogic, sharedId, page } = app;
  // Another tab saves the page, so this one does not learn its stored ID.
  await app.bgModules.pageInteractions.saveAnnotationWithRelationships({
    annotationId: crypto.randomUUID(),
    annotationMetadata: { content: buildNote("Note of another tab") },
    unsavedReferences: [{ clientReferenceId: sharedId, entity: page }],
    relatedContentIds: [sharedId],
    tag_ids: [],
    isUpdate: false,
  });
  await expect
    .poll(async () => (await app.storedNotes()).length, { timeout: 20_000 })
    .toBe(1);
  globalLogic.addContentEntitiesToCache([
    { ...page, unsaved: false } as ContentEntity,
  ]);
  const noteId = crypto.randomUUID();
  // A stale page ID alone no longer breaks a save. Disconnect the tab.
  app.cloud.setMockResponse("save-content-entity", async () => {
    throw new Error("Offline");
  });
  await globalLogic.saveNoteToPage(buildNote("Stuck note"), sharedId, noteId);
  expect(await app.entries()).toHaveLength(1);

  app.answerOnServer("save-content-entity");
  const result = await globalLogic.retryUnsavedAnnotationSaves([noteId]);

  expect(result).toEqual({ succeeded: [noteId], failed: [] });
  expect(await app.entries()).toEqual([]);
  const stored = await app.storedNotes();
  expect(stored.map(({ note }) => note)).toContainEqual(
    expect.stringContaining("Stuck note"),
  );
  expect(new Set(stored.map(({ page }) => page)).size).toBe(1);
}, 60_000);
