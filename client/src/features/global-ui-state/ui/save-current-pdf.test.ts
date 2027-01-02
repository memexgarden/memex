import { Effect } from "effect";
import { expect, it, vi } from "vitest";
import type { PdfContentEntity } from "@app/common/features/page-interactions/types";
import { buildTestEntitlements } from "./test-fixtures/content-script-harness";
import { watchCloudCalls } from "./test-fixtures/cloud-call-watch";
import {
  runOnTestServer,
  setupSharedContentScriptApp,
  setupSharedReadApp,
} from "./test-fixtures/shared-read-app";
import { publishPdf } from "./test-fixtures/test-pdf";

runOnTestServer();

/**
 * The real app with its background, server and database, and one PDF that is
 * open and not saved. Each save waits for the test before it goes to the server.
 */
async function setup(options?: {
  signedOut?: boolean;
  withEntitlements?: boolean;
}) {
  const app = await setupSharedReadApp({
    signedOut: options?.signedOut,
    ...(options?.withEntitlements
      ? { entitlements: buildTestEntitlements() }
      : {}),
  });
  const { globalLogic } = app;
  const server = watchCloudCalls(app);
  const saves = server.holdEach("save-content-entity");
  const urls = new Map<string, string>();
  const open = async (id: string) => {
    urls.set(id, await publishPdf(id));
    const pdf = {
      id,
      type: "pdf",
      title: "Paper",
      url: urls.get(id),
      created_at: 1,
      updated_at: 1,
      unsaved: true,
    } as PdfContentEntity & { unsaved: true };
    globalLogic.addContentEntitiesToCache([pdf]);
    globalLogic.setCurrentContentEntity(id);
  };
  const id: string = crypto.randomUUID();
  await open(id);
  const save = () =>
    globalLogic.saveCurrentPage().then(
      () => "saved",
      (error: Error) => error.message,
    );
  /** The PDFs that the account has in the database. */
  const storedPdfs = async (userId = app.firstUser.id) =>
    (await server.saved(userId)).map(({ id, metadata }) => ({
      id,
      url: metadata.url,
    }));
  /** The server stores the PDF of the request. Returns its new ID. */
  const finishSave = async (index = 0) => {
    const { input, release } = await saves.next(index);
    const { url } = input.data as { url: string };
    const find = async () =>
      (await storedPdfs()).find((stored) => stored.url === url)?.id;
    expect(await find()).toBeUndefined();
    release();
    await expect.poll(find, { timeout: 10_000 }).toBeDefined();
    return (await find())!;
  };
  return {
    ...app,
    id,
    saves,
    open,
    save,
    finishSave,
    storedPdfs,
    storedUrls: async () => (await storedPdfs()).map(({ url }) => url),
    urlOf: (key: string) => urls.get(key),
    pdf: (key: string) =>
      globalLogic.state.contentEntities[key] as
        (PdfContentEntity & { unsaved?: boolean }) | undefined,
    signInOtherAccount: async () => {
      await app.switchTo(app.second);
      globalLogic.acceptAuthenticatedUser(app.secondUser);
    },
  };
}

it("shows the saved PDF in the place of the unsaved one", async () => {
  const app = await setup();
  const saving = app.save();
  const savedId = await app.finishSave();

  expect(await saving).toBe("saved");
  expect(app.globalLogic.state.currentContentEntity).toBe(savedId);
  expect(await app.storedPdfs(app.secondUser.id)).toEqual([]);
  expect(app.pdf(savedId)?.unsaved).toBe(false);
  expect(app.pdf(app.id)).toBeUndefined();
}, 30_000);

it("keeps a PDF that was saved for the previous account out of the next one", async () => {
  const app = await setup();
  const saving = app.save();
  await app.saves.next();
  await app.signInOtherAccount();

  const savedId = await app.finishSave();

  expect(await saving).toBe(
    "Your account changed. Check which account is signed in, then try again.",
  );
  expect(await app.storedPdfs(app.secondUser.id)).toEqual([]);
  expect(app.pdf(savedId)).toBeUndefined();
  expect(app.globalLogic.state.currentContentEntity).toBe(app.id);
  expect(app.pdf(app.id)?.unsaved).toBe(true);
}, 30_000);

it("does not save a PDF in the account that signed in during its upload", async () => {
  const app = await setup();
  const upload = Promise.withResolvers<undefined>();
  const uploading = vi.fn(() => upload.promise);
  app.globalLogic.setCurrentPdfUnsavedReference(Effect.promise(uploading));
  const saving = app.save();
  await vi.waitFor(() => expect(uploading).toHaveBeenCalled());
  await app.signInOtherAccount();

  upload.resolve(undefined);

  expect(await saving).toBe(
    "Your account changed. Check which account is signed in, then try again.",
  );
  expect(app.saves.requests).toEqual([]);
}, 30_000);

it("shows the saved PDF when the user loads during the save", async () => {
  const app = await setup({ signedOut: true });
  const saving = app.save();
  await app.saves.next();
  app.globalLogic.acceptAuthenticatedUser(app.firstUser);

  const savedId = await app.finishSave();

  expect(await saving).toBe("saved");
  expect(app.pdf(savedId)?.unsaved).toBe(false);
}, 30_000);

it("does not leave another PDF that opened during the save", async () => {
  const app = await setup();
  const saving = app.save();
  await app.saves.next();
  const other: string = crypto.randomUUID();
  await app.open(other);

  const savedId = await app.finishSave();

  expect(await saving).toBe("saved");
  expect(app.globalLogic.state.currentContentEntity).toBe(other);
  expect(app.pdf(savedId)?.unsaved).toBe(false);
}, 30_000);

it("prevents deletion during a PDF save and allows it after retry", async () => {
  const app = await setup();
  app.globalLogic.setViewerStorageReady(true);
  const saving = app.save();
  const upload = await app.saves.next();
  expect(app.globalLogic.stageCurrentPageDelete()).toBe(false);
  upload.fail(new Error("offline"));
  expect(await saving).toBe("offline");
  expect(app.globalLogic.state.savingContentEntityIds[app.id]).toBeUndefined();
  const retry = app.save();
  await app.saves.next(1);
  expect(app.globalLogic.stageCurrentPageDelete()).toBe(false);
  const storedId = await app.finishSave(1);
  expect(await retry).toBe("saved");
  expect(app.globalLogic.stageCurrentPageDelete()).toBe(true);
  expect(app.globalLogic.state.pendingDeleteContentEntityId).toBe(storedId);
}, 30_000);

it("shows the PDF as unsaved again when the save fails", async () => {
  const app = await setup();
  const saving = app.save();
  const { fail } = await app.saves.next();

  fail(new Error("offline"));

  expect(await saving).toBe("offline");
  expect(app.pdf(app.id)?.unsaved).toBe(true);
}, 30_000);

it("finishes the save after the page closes", async () => {
  const app = await setup();
  const saving = app.save();
  await app.saves.next();

  await app.globalLogic.cleanup();
  await app.finishSave();

  expect(await saving).toBe("saved");
  expect(await app.storedUrls()).toEqual([app.urlOf(app.id)]);
}, 30_000);

it("tells both callers when the save of a PDF fails, and sends one request", async () => {
  const app = await setup();
  const first = app.save();
  const { fail } = await app.saves.next();
  const second = app.save();

  fail(new Error("offline"));

  expect(await Promise.all([first, second])).toEqual(["offline", "offline"]);
  expect(app.saves.requests).toHaveLength(1);
  expect(app.pdf(app.id)?.unsaved).toBe(true);
}, 30_000);

it("saves another PDF while the first save runs", async () => {
  const app = await setup();
  const first = app.save();
  await app.saves.next(0);
  const other: string = crypto.randomUUID();
  await app.open(other);
  const second = app.save();
  await app.saves.next(1);

  const firstId = await app.finishSave(0);
  const secondId = await app.finishSave(1);

  expect(await Promise.all([first, second])).toEqual(["saved", "saved"]);
  expect((await app.storedUrls()).toSorted()).toEqual(
    [app.urlOf(app.id), app.urlOf(other)].toSorted(),
  );
  expect(app.pdf(firstId)?.unsaved).toBe(false);
  expect(app.globalLogic.state.currentContentEntity).toBe(secondId);
}, 30_000);

it("does not save a PDF that opens after a second save of the first one", async () => {
  const app = await setup();
  const first = app.save();
  await app.saves.next();
  const second = app.save();
  const other: string = crypto.randomUUID();
  await app.open(other);

  await app.finishSave();

  expect(await Promise.all([first, second])).toEqual(["saved", "saved"]);
  expect(await app.storedUrls()).toEqual([app.urlOf(app.id)]);
  expect(app.pdf(other)?.unsaved).toBe(true);
}, 30_000);

it("saves an unsaved PDF before attaching a tag", async () => {
  const app = await setup({ withEntitlements: true });
  const { rows } = await app.sql.query<{ id: string }>(
    "insert into public.user_tags (user_id, name) values ($1, 'Research') returning id",
    [app.firstUser.id],
  );
  const tagId = rows[0]!.id;
  const errors: string[] = [];
  app.globalLogic.events.listen((event) => {
    if (event.type === "showError") errors.push(event.message);
  });

  const adding = app.globalLogic.plugins.tags.addTagForContentEntity({
    contentId: app.id,
    tagId,
  });
  const savedId = await app.finishSave();
  await adding;

  const stored = await app.sql.query<{ tag_id: string }>(
    "select tag_id from public.user_content_entity_tags where content_entity_id = $1",
    [savedId],
  );
  expect(stored.rows).toEqual([{ tag_id: tagId }]);
  expect(app.pdf(savedId)).toMatchObject({
    unsaved: false,
    tag_ids: [tagId],
  });
  expect(errors).toEqual([]);
}, 30_000);

it("attaches the tag to the PDF that was tagged even if another PDF opens during the save", async () => {
  const app = await setup({ withEntitlements: true });
  const { rows } = await app.sql.query<{ id: string }>(
    "insert into public.user_tags (user_id, name) values ($1, 'Research') returning id",
    [app.firstUser.id],
  );
  const tagId = rows[0]!.id;
  const errors: string[] = [];
  app.globalLogic.events.listen((event) => {
    if (event.type === "showError") errors.push(event.message);
  });

  const adding = app.globalLogic.plugins.tags.addTagForContentEntity({
    contentId: app.id,
    tagId,
  });
  await app.saves.next();
  const other: string = crypto.randomUUID();
  await app.open(other);
  const savedId = await app.finishSave();
  await adding;

  const stored = await app.sql.query<{
    content_entity_id: string;
    tag_id: string;
  }>(
    "select content_entity_id, tag_id from public.user_content_entity_tags where user_id = $1",
    [app.firstUser.id],
  );
  expect(stored.rows).toEqual([{ content_entity_id: savedId, tag_id: tagId }]);
  expect(app.globalLogic.state.currentContentEntity).toBe(other);
  expect(app.pdf(other)?.unsaved).toBe(true);
  expect(app.pdf(other)?.tag_ids ?? []).toEqual([]);
  expect(app.pdf(savedId)).toMatchObject({
    unsaved: false,
    tag_ids: [tagId],
  });
  expect(errors).toEqual([]);
}, 30_000);

it("shows an error and keeps the PDF unsaved when saving the PDF fails while tagging", async () => {
  const app = await setup({ withEntitlements: true });
  const { rows } = await app.sql.query<{ id: string }>(
    "insert into public.user_tags (user_id, name) values ($1, 'Research') returning id",
    [app.firstUser.id],
  );
  const tagId = rows[0]!.id;
  const errors: string[] = [];
  app.globalLogic.events.listen((event) => {
    if (event.type === "showError") errors.push(event.message);
  });

  const adding = app.globalLogic.plugins.tags.addTagForContentEntity({
    contentId: app.id,
    tagId,
  });
  const { fail } = await app.saves.next();
  fail(new Error("offline"));
  await adding;

  expect(errors).toEqual([expect.stringContaining("offline")]);
  expect(app.pdf(app.id)).toMatchObject({
    unsaved: true,
    tag_ids: [],
  });
}, 30_000);

it.each(["current", "cached"])(
  "saves the %s PDF and attaches the tag in the content script",
  async (target) => {
    const pdfId = crypto.randomUUID();
    const pdfUrl = await publishPdf(pdfId);
    const otherUrl = await publishPdf();
    const app = await setupSharedContentScriptApp({
      url: target === "current" ? pdfUrl : otherUrl,
    });
    const pdf = {
      id: pdfId,
      type: "pdf",
      title: "Paper",
      url: pdfUrl,
      created_at: 1,
      updated_at: 1,
      unsaved: true,
    } as PdfContentEntity & { unsaved: true };
    app.logic.addContentEntitiesToCache([pdf]);
    const activeId = target === "current" ? pdfId : crypto.randomUUID();
    if (target === "cached")
      app.logic.addContentEntitiesToCache([
        { ...pdf, id: activeId, url: otherUrl },
      ]);
    app.logic.setCurrentContentEntity(activeId);
    const { rows } = await app.sql.query<{ id: string }>(
      "insert into public.user_tags (user_id, name) values ($1, 'Research') returning id",
      [app.firstUser.id],
    );
    const tagId = rows[0]!.id;
    const errors: string[] = [];
    app.logic.events.listen((event) => {
      if (event.type === "showError") errors.push(event.message);
    });

    await app.logic.plugins.tags.addTagForContentEntity({
      contentId: pdfId,
      tagId,
    });

    const stored = await app.sql.query<{
      content_entity_id: string;
      tag_id: string;
    }>(
      "select content_entity_id, tag_id from public.user_content_entity_tags where user_id = $1",
      [app.firstUser.id],
    );
    expect(stored.rows).toHaveLength(1);
    const savedId = stored.rows[0]!.content_entity_id;
    expect(stored.rows[0]!.tag_id).toBe(tagId);
    expect(errors).toEqual([]);
    expect(app.logic.state.currentContentEntity).toBe(
      target === "current" ? savedId : activeId,
    );
    expect(app.logic.state.contentEntities[savedId]?.url).toBe(pdfUrl);
    expect(app.logic.state.contentEntities[savedId]).toMatchObject({
      tag_ids: [tagId],
    });
    expect(app.logic.state.contentEntities[savedId]?.unsaved).not.toBe(true);
  },
  30_000,
);

it("reports and shows an error when dashboardPageSaveRequested fails at the external service boundary", async () => {
  const app = await setup({ withEntitlements: true });
  await app.globalLogic.refreshGlobalState();
  await app.open(app.id);
  const shownErrors: Array<{ errorCategory?: string; message?: string }> = [];
  app.globalLogic.events.listen((event) => {
    if (event.type === "showError") {
      shownErrors.push({
        errorCategory: event.errorCategory,
        message: event.message,
      });
    }
  });
  app.globalLogic.setViewerStorageReady(true);

  app.globalLogic.events.emitDetached({ type: "dashboardPageSaveRequested" });
  const { fail } = await app.saves.next();
  fail(new Error("PDF save refused"));

  await vi.waitFor(() => {
    expect(shownErrors).toContainEqual(
      expect.objectContaining({
        errorCategory: "red",
        message: expect.stringContaining("PDF save refused"),
      }),
    );
  });
  expect(app.capturedErrors).toContainEqual(
    expect.objectContaining({
      type: "captureError",
      options: expect.objectContaining({
        context: "global-ui-state:save-page",
      }),
    }),
  );
  expect(app.pdf(app.id)?.unsaved).toBe(true);
}, 30_000);
