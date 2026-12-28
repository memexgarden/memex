/** A V1 import from its start to the saved library, on the real database. */
import { readFileSync } from "node:fs";
import { Effect, Fiber } from "effect";
import { afterEach, expect, it, vi } from "vitest";
import { createTestBackend } from "../../core/tests/api";
import { PNG, stopTestMigrationWorker } from "../utils/test-migration-worker";
import {
  capturedHtml,
  CREATED_AT,
  setUpV1Import,
  V1_IMAGES_URL,
} from "../utils/test-v1-import";
import { addLibrary } from "../utils/test-v1-library";

afterEach(async () => {
  await stopTestMigrationWorker();
  vi.unstubAllGlobals();
});

async function setUp() {
  const app = await setUpV1Import(await createTestBackend());
  return {
    ...app,
    start: (...account: Parameters<typeof app.start>) =>
      Effect.runPromise(app.start(...account)),
    status: () => Effect.runPromise(app.status()),
    collectEffect: app.collect,
    collect: (importId: string) => Effect.runPromise(app.collect(importId)),
    save: (importId: string) => Effect.runPromise(app.save(importId)),
  };
}

it("saves a V1 library with the regular bulk import", async () => {
  const app = await setUp();
  const urls = addLibrary(app);

  const started = await app.start();
  const importId = started.status!.runId;
  expect(started.status).toMatchObject({
    status: "running",
    supportReference: expect.stringMatching(/^MIG-[0-9A-F]{10}$/),
  });
  expect(app.requested).toEqual([importId]);

  // No item may run before all of them are queued.
  expect(await app.save(importId)).toEqual({
    completed: 0,
    failed: 0,
    skipped: 0,
  });
  expect(await app.collect(importId)).toBe("collected");
  expect(app.handedOver).toEqual([{ parentRequestId: importId }]);
  expect((await app.importRow(importId)).result_payload).toMatchObject({
    hold: null,
    totalItems: 4,
    queuedItems: 4,
    collected: { pages: 2, notes: 2, pagesWithoutV1Copy: 0, missingImages: 1 },
  });
  const queued = await app.items();
  expect(queued.get("moloch")!.original_payload.data.html).toBe(
    capturedHtml("moloch"),
  );
  expect(queued.get("note")!.original_payload.afterRequest?.requestId).toBe(
    queued.get("moloch")!.id,
  );

  expect(await app.save(importId)).toEqual({
    completed: 4,
    failed: 0,
    skipped: 0,
  });

  const library = await app.library();
  const pages = library.filter(({ type }) => type === "web");
  expect(pages.map(({ metadata }) => metadata.url).toSorted()).toEqual(
    urls.toSorted(),
  );
  expect(pages.map(({ tags }) => tags)).toEqual([["culture"], ["culture"]]);
  const moloch = pages.find(({ metadata }) => metadata.url === urls[0])!;
  expect(moloch.created_at.getTime()).toBe(CREATED_AT);
  const noteOf = (id: string) =>
    library.find((row) => row.id === queued.get(id)!.original_payload.data.id)!;
  expect(noteOf("note")).toMatchObject({
    type: "annotation",
    tags: ["culture"],
    related: expect.arrayContaining([moloch.id]),
  });
  expect(noteOf("note").created_at.getTime()).toBe(CREATED_AT);
  const photoNote = noteOf("photo-note");
  expect(photoNote.related).toContain(moloch.id);
  // The photo is in the note, and the image that V1 lost leaves no gap.
  const content = JSON.stringify(photoNote.metadata.content);
  expect(content.match(/memex-reference/g)).toHaveLength(1);
  const { rows: images } = await app.db.query(
    "select type from public.content_entities where id = any($1) and type = 'image'",
    [photoNote.related],
  );
  expect(images).toHaveLength(1);

  const tagNames = (await app.tags()).map(({ name }) => name);
  expect(tagNames.filter((name) => /culture|marketing/i.test(name))).toEqual([
    "culture",
    "marketing",
  ]);
  expect(await app.status()).toMatchObject({
    status: "completed",
    completedAt: expect.any(String),
  });
}, 60_000);

it("tries a failed page and its notes again together", async () => {
  const app = await setUp();
  const [moloch] = addLibrary(app);
  app.offline.add(moloch!);
  app.lostCopies.add("moloch");
  const importId = (await app.start()).status!.runId;
  await app.collect(importId);
  expect((await app.importRow(importId)).result_payload).toMatchObject({
    collected: { pagesWithoutV1Copy: 1 },
  });

  expect(await app.save(importId)).toMatchObject({ failed: 3 });
  const failed = await app.items();
  expect(failed.get("note")).toMatchObject({
    overall_status: "failed",
    last_error_message: expect.stringContaining(
      "The page of this item could not be saved",
    ),
  });
  expect(await app.status()).toMatchObject({ status: "completed" });

  app.offline.clear();
  const requeued = await Effect.runPromise(
    app.bulkImport.requeueFailedItems(importId),
  );
  expect(requeued).toBe(3);
  expect(await app.status()).toMatchObject({ status: "running" });
  expect(await app.save(importId)).toMatchObject({ completed: 3, failed: 0 });
  expect(await app.status()).toMatchObject({ status: "completed" });
  const saved = await app.items();
  for (const [id, { id: requestId }] of failed) {
    expect(saved.get(id)).toMatchObject({
      id: requestId,
      content_entity_id: expect.any(String),
    });
  }
  expect(
    (await app.library()).filter(({ type }) => type === "annotation"),
  ).toHaveLength(2);
}, 60_000);

it("lets a user try a note again whose page saves slowly", async () => {
  const app = await setUp();
  const [moloch] = addLibrary(app);
  app.offline.add(moloch!);
  app.lostCopies.add("moloch");
  const importId = (await app.start()).status!.runId;
  await app.collect(importId);
  expect(await app.save(importId)).toMatchObject({ failed: 3 });
  const failed = await app.items();

  app.offline.clear();
  const isOpen = Promise.withResolvers<void>();
  app.web.beforePage = () => isOpen.promise;
  const page = app.retryItem(failed.get("moloch")!.id);
  let note: typeof page | undefined;
  try {
    await vi.waitFor(async () =>
      expect((await app.items()).get("moloch")).toMatchObject({
        fetch_status: "running",
      }),
    );
    note = app.retryItem(failed.get("note")!.id);
    // Longer than one try of the bulk import waits.
    await new Promise((resolve) => setTimeout(resolve, 12_000));
  } finally {
    isOpen.resolve();
    await Promise.allSettled([page, note]);
  }

  expect(await page).toMatchObject({ status: 200 });
  expect(await note).toMatchObject({ status: 200 });
  expect((await app.items()).get("note")).toMatchObject({
    fetch_status: "completed",
    content_entity_id: expect.any(String),
  });
}, 60_000);

/** The title in the recording beside the PDF. */
const PAPER_TITLE =
  "Strangeness Enhancement in Proton-Proton Collisions at the RHIC Energy";

it("stores the PDFs of V1 before it queues them", async () => {
  const app = await setUp();
  app.addPage("moloch");
  app.backend.addDocument("personalContentMetadata", "paper", {
    title: PAPER_TITLE,
    createdWhen: CREATED_AT,
  });
  app.backend.addDocument("personalContentLocator", "paper-file", {
    personalContentMetadata: "paper",
    format: "pdf",
    fingerprint: "b".repeat(32),
    location: "upload-1",
    locationScheme: "upload-storage-v1",
    originalLocation: "file:///paper.pdf",
  });
  app.backend.routes.set("https://pdf.test/retrieve-pdf", () => ({
    body: readFileSync(
      new URL(
        "../../page-interactions/testing/pdf-fixtures/2406.00693v2/source.pdf",
        import.meta.url,
      ),
    ),
  }));
  const importId = (await app.start()).status!.runId;

  expect(await app.collect(importId)).toBe("collected");

  const paper = (await app.items()).get("paper")!;
  expect(paper.result_payload).not.toHaveProperty("v1CopyError");
  expect(paper.original_payload).toMatchObject({
    data: { type: "pdf", title: PAPER_TITLE },
    pdfSourceStorage: { storagePath: expect.any(String) },
    skipBilling: true,
  });
}, 60_000);

it("converts drawings, and goes on without the images that are broken", async () => {
  const app = await setUp();
  app.addPage("moloch");
  const files = {
    drawing: {
      body: readFileSync(
        new URL(
          "../../../../../client/src/files/images/wikipedia.svg",
          import.meta.url,
        ),
      ),
      type: "image/png",
    },
    wrongType: { body: PNG, type: "image/jpeg" },
    cutOff: { body: PNG.subarray(0, 40), type: "image/png" },
    noImage: { body: "No image", type: "image/png" },
  };
  for (const [id, file] of Object.entries(files)) {
    app.backend.routes.set(`${V1_IMAGES_URL}?id=${id}`, () => file);
  }
  app.backend.addDocument("personalAnnotation", "images", {
    personalContentMetadata: "moloch",
    comment: Object.keys(files)
      .map((id) => `<img src="${id}">`)
      .join(""),
    createdWhen: CREATED_AT,
  });
  const importId = (await app.start()).status!.runId;

  expect(await app.collect(importId)).toBe("collected");
  expect((await app.importRow(importId)).result_payload).toMatchObject({
    collected: { pages: 1, notes: 1, missingImages: 2 },
  });
  expect(await app.save(importId)).toMatchObject({ completed: 2, failed: 0 });
  const note = (await app.library()).find(({ type }) => type === "annotation")!;
  const { rows: images } = await app.db.query(
    "select id from public.content_entities where id = any($1) and type = 'image'",
    [note.related],
  );
  expect(images).toHaveLength(2);
}, 60_000);

it("ends when the storage has no upload route, instead of losing the images", async () => {
  const app = await setUp();
  addLibrary(app);
  const { transport } = app.backend;
  // The storage gateway of the test stack answers for a route it lacks.
  app.backend.transport = (input, init) =>
    transport(
      typeof input === "string"
        ? input.replace("/storage/object/images/", "/storage/unknown/images/")
        : input,
      init,
    );
  const importId = (await app.start()).status!.runId;

  expect(await app.collect(importId)).toBe("failed");
  expect(await app.importRow(importId)).toMatchObject({
    overall_status: "failed",
    last_error_message: expect.stringMatching(/^Route .+ not found$/),
  });

  app.backend.transport = transport;
  await app.start();
  expect(await app.collect(importId)).toBe("collected");
}, 60_000);

it("pauses and resumes, and a held import does not end", async () => {
  const app = await setUp();
  addLibrary(app);
  const importId = (await app.start()).status!.runId;
  await expect(
    Effect.runPromise(app.bulkImport.pauseImport(importId)),
  ).rejects.toThrow("cannot pause while it is collecting");
  await app.collect(importId);
  await Effect.runPromise(app.bulkImport.pauseImport(importId));

  expect(await app.save(importId)).toMatchObject({ completed: 0 });
  expect(await app.status()).toMatchObject({
    status: "running",
    stage: "paused",
  });
  expect(
    await Effect.runPromise(app.bulkImport.listUnfinishedImports()),
  ).not.toContain(importId);

  await Effect.runPromise(app.bulkImport.resumeImport(importId));
  expect(
    await Effect.runPromise(app.bulkImport.listUnfinishedImports()),
  ).toContain(importId);
  expect(await app.save(importId)).toMatchObject({ completed: 4 });
  expect(await app.status()).toMatchObject({ status: "completed" });
}, 60_000);

it("goes on when the service stops while it hands the import over", async () => {
  const app = await setUp();
  addLibrary(app);
  const importId = (await app.start()).status!.runId;
  app.workers.hang = true;
  const collection = Effect.runFork(app.collectEffect(importId));
  await vi.waitFor(async () =>
    expect((await app.importRow(importId)).result_payload.hold).toBeNull(),
  );
  await Effect.runPromise(Fiber.interrupt(collection));
  expect(await app.status()).toMatchObject({
    status: "running",
    stage: "collecting",
  });

  app.workers.hang = false;
  expect(await app.collect(importId)).toBe("collected");
  expect(await app.items()).toHaveProperty("size", 4);
}, 60_000);

it("goes on after a stop and queues nothing twice", async () => {
  const app = await setUp();
  addLibrary(app);
  const importId = (await app.start()).status!.runId;
  let inserts = 0;
  app.onRequest(async (request) => {
    if (!/POST \S+\/content_processing_requests/.test(request)) return;
    inserts += 1;
    if (inserts === 3) throw new Error("The connection is gone");
  });
  expect(await app.collect(importId)).toBe("failed");
  expect(await app.status()).toMatchObject({ status: "failed" });
  const before = await app.items();
  expect(before.size).toBeGreaterThan(0);
  expect(before.size).toBeLessThan(4);

  // The user starts it again.
  app.onRequest(async () => {});
  expect((await app.start()).status).toMatchObject({
    runId: importId,
    status: "running",
  });
  expect(await app.collect(importId)).toBe("collected");
  const after = await app.items();
  expect(after.size).toBe(4);
  for (const [id, row] of before) expect(after.get(id)!.id).toBe(row.id);
  // The list with the name of an existing tag still finds that tag.
  expect(after.get("romanesque")!.original_payload.tag_ids).toEqual(
    after.get("moloch")!.original_payload.tag_ids,
  );
  expect((await app.importRow(importId)).result_payload).toMatchObject({
    totalItems: 4,
  });
  expect(await app.collect(importId)).toBe("skipped");
}, 60_000);

it("keeps the queue when the workers cannot take the import", async () => {
  const app = await setUp();
  addLibrary(app);
  const importId = (await app.start()).status!.runId;
  app.workers.accept = false;

  expect(await app.collect(importId)).toBe("failed");
  expect(await app.status()).toMatchObject({ status: "failed" });
  for (const { overall_status: status } of (await app.items()).values()) {
    expect(status).toBe("queued");
  }

  app.workers.accept = true;
  await app.start();
  expect(await app.collect(importId)).toBe("collected");
  expect(await app.save(importId)).toMatchObject({ completed: 4, failed: 0 });
}, 60_000);

it("links one V1 account to one account", async () => {
  const app = await setUp();
  addLibrary(app);
  const [first, second] = await Promise.all([app.start(), app.start()]);
  expect(second.status!.runId).toBe(first.status!.runId);

  expect(await app.start("another-v1-account")).toEqual({
    status: null,
    conflict: "destination_already_linked",
  });
  expect(await app.start(app.legacyFirebaseUid, app.otherUser.id)).toEqual({
    status: null,
    conflict: "legacy_already_linked",
  });
  expect(
    await Effect.runPromise(app.selfServe.preflight(app.legacyFirebaseUid)),
  ).toEqual({ preflight: "already_linked" });
  await expect(
    Effect.runPromise(app.selfServe.dismiss(app.user.id)),
  ).rejects.toThrow("Only completed migrations can be dismissed");
}, 60_000);

it("lets the user start again when the worker was not reachable", async () => {
  const app = await setUp();
  addLibrary(app);
  app.migrationWorker.isReachable = false;
  await expect(app.start()).rejects.toThrow("could not be started");
  expect(await app.status()).toMatchObject({ status: "failed" });

  app.migrationWorker.isReachable = true;
  expect((await app.start()).status).toMatchObject({ status: "running" });
}, 60_000);
