/** A V1 import through the runners of both workers, on the real database. */
import { Effect, Fiber } from "effect";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { createSaveContentBulkImportRunner } from "../../background-workers/workers/runners/save-content-bulk-import";
import { createUserDataMigrationRunner } from "../../background-workers/workers/runners/user-data-migration";
import { MemexV1ImportRecoveryLogic } from "../../memex-v1-migration/logic/memex-v1-import-recovery-logic";
import { MemexV1MigrationStorage } from "../../memex-v1-migration/storage/memex-v1-migration-storage";
import { stopTestMigrationWorker } from "../../memex-v1-migration/utils/test-migration-worker";
import { setUpV1Import } from "../../memex-v1-migration/utils/test-v1-import";
import { addLibrary } from "../../memex-v1-migration/utils/test-v1-library";
import { createTestBackend } from "./api";

const consoleLike = { log() {}, warn() {}, error() {} };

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
    collect: (importId: string) => Effect.runPromise(app.collect(importId)),
    save: (importId: string) => Effect.runPromise(app.save(importId)),
  };
}

function createBulkImportRunner(app: Awaited<ReturnType<typeof setUp>>) {
  const runner = createSaveContentBulkImportRunner({
    consoleLike,
    createLogic: () => app.bulkImport,
  });
  onTestFinished(() => runner.stop());
  return runner;
}

it("collects at the start of the worker what a stop interrupted", async () => {
  const app = await setUp();
  addLibrary(app);
  const importId = (await app.start()).status!.runId;
  const storage = new MemexV1MigrationStorage({ db: app.deps.db });
  const errors: unknown[] = [];
  const runner = createUserDataMigrationRunner({
    consoleLike,
    createCollectionLogic: () => Effect.succeed(app.collection),
    recovery: new MemexV1ImportRecoveryLogic({
      imports: {
        // Other tests collect imports in the same table.
        listCollectingImports: () =>
          storage
            .listCollectingImports()
            .pipe(
              Effect.map((rows) => rows.filter(({ id }) => id === importId)),
            ),
        failUnchangedCollection: (...collection) =>
          storage.failUnchangedCollection(...collection),
      },
      storage: {},
      services: app.deps.services,
    }),
    reportError: (error) => errors.push(error),
    workOwnership: app.deps.services.workOwnership,
  });
  onTestFinished(() => runner.stop());

  await Effect.runPromise(runner.start());
  await vi.waitFor(
    async () => expect(await app.status()).toMatchObject({ stage: "saving" }),
    { timeout: 20_000 },
  );
  expect(await app.items()).toHaveProperty("size", 4);
  expect(errors).toEqual([]);
}, 60_000);

it("keeps a pause that comes during the handover", async () => {
  const app = await setUp();
  addLibrary(app);
  const importId = (await app.start()).status!.runId;
  app.workers.hang = true;
  const collection = Effect.runFork(app.collection.collect(importId));
  await vi.waitFor(
    async () =>
      expect((await app.importRow(importId)).result_payload.hold).toBeNull(),
    { timeout: 20_000 },
  );
  await Effect.runPromise(app.bulkImport.pauseImport(importId));
  await Effect.runPromise(Fiber.interrupt(collection));
  expect(await app.status()).toMatchObject({ stage: "paused" });
}, 60_000);

it("keeps a note in the queue while its page is saving", async () => {
  const app = await setUp();
  addLibrary(app);
  const importId = (await app.start()).status!.runId;
  await app.collect(importId);
  const pageId = (await app.items()).get("moloch")!.id;
  const setPage = (overall: string, fetchStatus: string) =>
    app.db.query(
      `update public.content_processing_requests
          set overall_status = $2, fetch_status = $3 where id = $1`,
      [pageId, overall, fetchStatus],
    );
  // Another process saves the page.
  await setPage("running", "running");
  const saves: string[] = [];
  app.saving.before = async (itemId) => void saves.push(itemId);

  const first = app.save(importId);
  const noteId = (await app.items()).get("note")!.id;
  await vi.waitFor(
    () => expect(saves.filter((id) => id === noteId)).toHaveLength(2),
    { timeout: 30_000 },
  );
  await setPage("queued", "pending");
  await app.save(importId);

  expect(await first).toMatchObject({ failed: 0 });
  for (const item of (await app.items()).values()) {
    expect(item).toMatchObject({
      fetch_status: "completed",
      fetch_attempts: 1,
      last_error_message: null,
    });
  }
  expect(await app.status()).toMatchObject({ status: "completed" });
}, 90_000);

it("saves a waiting note that a second start sees while its try ends", async () => {
  const app = await setUp();
  addLibrary(app);
  const importId = (await app.start()).status!.runId;
  await app.collect(importId);
  const queued = await app.items();
  const noteId = queued.get("note")!.id;
  const setPage = (overall: string, fetchStatus: string) =>
    app.db.query(
      `update public.content_processing_requests
          set overall_status = $2, fetch_status = $3 where id = $1`,
      [queued.get("moloch")!.id, overall, fetchStatus],
    );
  const readNoteStatus = async () =>
    (await app.items()).get("note")!.fetch_status;
  // Another process saves the page, so the note waits.
  await setPage("running", "running");
  let noteCalls = 0;
  app.saving.before = async (itemId) => {
    if (itemId === noteId) noteCalls += 1;
  };
  const first = app.save(importId);
  await vi.waitFor(async () => expect(await readNoteStatus()).toBe("running"), {
    timeout: 20_000,
  });

  // The second start reads the note during its try, and gets the answer only
  // after the first start has begun the next try.
  const nextTry = Promise.withResolvers<void>();
  let isReadHeld = false;
  app.onAnswer(async (request) => {
    if (isReadHeld || noteCalls < 2 || !request.includes(`id=eq.${noteId}`)) {
      return;
    }
    isReadHeld = true;
    await nextTry.promise;
  });
  const second = app.save(importId);
  try {
    await vi.waitFor(() => expect(noteCalls).toBe(3), { timeout: 30_000 });
    await new Promise((resolve) => setTimeout(resolve, 500));
  } finally {
    nextTry.resolve();
  }
  await second;
  expect(isReadHeld).toBe(true);
  expect(await readNoteStatus()).toBe("running");

  await setPage("queued", "pending");
  await app.save(importId);
  expect(await first).toMatchObject({ failed: 0 });
  expect(await app.status()).toMatchObject({ status: "completed" });
}, 90_000);

it("keeps to the limit of an import, and starts no item after a pause", async () => {
  const app = await setUp();
  addLibrary(app);
  const importId = (await app.start()).status!.runId;
  await app.collect(importId);
  await app.db.query(
    `update public.content_processing_requests
        set result_payload = result_payload || '{"itemConcurrency":1}'
      where id = $1`,
    [importId],
  );
  app.saving.before = () =>
    Effect.runPromise(app.bulkImport.pauseImport(importId));

  expect(await app.save(importId)).toEqual({
    completed: 1,
    failed: 0,
    skipped: 3,
  });
  expect(app.saving.most).toBe(1);
  expect(await app.status()).toMatchObject({ stage: "paused" });

  // A stop of the save service during the pause left an item in progress.
  app.saving.before = async () => {};
  await app.db.query(
    `update public.content_processing_requests
        set overall_status = 'running', fetch_status = 'running', fetch_attempts = 1
      where id = (select id from public.content_processing_requests
                   where parent_request_id = $1 and overall_status = 'queued' limit 1)`,
    [importId],
  );
  await createBulkImportRunner(app).run({
    parentRequestId: importId,
    action: "resume",
  });
  expect(await app.status()).toMatchObject({ status: "completed" });
  expect(
    (await app.library()).filter(({ type }) =>
      ["web", "annotation"].includes(type),
    ),
  ).toHaveLength(4);
}, 60_000);
