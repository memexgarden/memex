/** Imports that are older than the recovery window, on the real database. */
import { Effect } from "effect";
import { expect, onTestFinished, test } from "vitest";
import { PageInteractionsStorage } from "@app/common/features/page-interactions/storage/page-interactions-storage";
import { createSaveContentBulkImportRunner } from "../../background-workers/workers/runners/save-content-bulk-import";
import { createTestBackend } from "../../core/tests/api";
import { hoursAgo, setUpOldRequests } from "../../core/tests/test-old-requests";
import { OLD_ITEM_LIMIT } from "../../core/utils/end-old-items";
import {
  SAVE_CONTENT_BULK_IMPORT_ITEM_SOURCE,
  SAVE_CONTENT_BULK_IMPORT_SOURCE,
} from "../../page-interactions/types";
import { SaveContentBulkImportStorage } from "../storage/save-content-bulk-import-storage";
import { SaveContentBulkImportWorkerLogic } from "./save-content-bulk-import-worker-logic";

const itemMessage =
  "The import stopped before it saved this item. Import the item again to retry.";
const importMessage =
  "This import stopped before it finished. Import the missing items again.";

async function setUp() {
  const backend = await createTestBackend();
  onTestFinished(() => backend.close());
  const requests = await setUpOldRequests(backend);
  const { addRequest, deps, own } = requests;

  class OwnImportsStorage extends SaveContentBulkImportStorage {
    override listUnfinishedImports(updatedSince: string) {
      return super
        .listUnfinishedImports(updatedSince)
        .pipe(Effect.map((ids) => own(ids, (id) => id)));
    }
    override listOldItems(
      params: Parameters<SaveContentBulkImportStorage["listOldItems"]>[0],
    ) {
      return super
        .listOldItems(params)
        .pipe(Effect.map((rows) => own(rows, ({ id }) => id)));
    }
    override listOldImports(
      params: Parameters<SaveContentBulkImportStorage["listOldImports"]>[0],
    ) {
      return super
        .listOldImports(params)
        .pipe(Effect.map((ids) => own(ids, (id) => id)));
    }
  }
  const resumed: string[] = [];
  const runner = createSaveContentBulkImportRunner({
    consoleLike: { log() {}, warn() {}, error() {} },
    createLogic: (concurrency) =>
      new SaveContentBulkImportWorkerLogic({
        concurrency,
        functionDeps: deps,
        storage: new OwnImportsStorage({ db: deps.db }),
        service: {
          saveItem: ({ itemRequestId }) =>
            Effect.sync(() => {
              resumed.push(itemRequestId);
              return { started: true, failed: false };
            }),
        },
      }),
  });
  onTestFinished(() => runner.stop());
  return {
    ...requests,
    backend,
    resumed,
    start: () => runner.start(),
    listFailedLinks: () =>
      new PageInteractionsStorage({
        storage: backend.serviceClient,
      }).listFailedUrlInboxEntries(requests.user.id),
    addImport: (hours: number, hold: string | null = null) =>
      addRequest({
        source: SAVE_CONTENT_BULK_IMPORT_SOURCE,
        result_payload: { totalItems: 1, hold },
        updated_at: hoursAgo(hours),
      }),
    addItem: (
      parentRequestId: string | null,
      hours: number,
      values: Parameters<typeof addRequest>[0] = {},
    ) =>
      addRequest({
        source: SAVE_CONTENT_BULK_IMPORT_ITEM_SOURCE,
        parent_request_id: parentRequestId,
        updated_at: hoursAgo(hours),
        overall_status: "queued",
        fetch_status: "pending",
        ...values,
      }),
  };
}

const saved = { overall_status: "completed", fetch_status: "completed" };

test("an old import ends as failed with its unfinished items", async () => {
  const { addImport, addItem, listFailedLinks, read, resumed, start } =
    await setUp();
  const parent = await addImport(25);
  const queued = await addItem(parent, 26);
  const running = await addItem(parent, 25, {
    overall_status: "running",
    fetch_status: "running",
  });
  const done = await addItem(parent, 25, saved);

  await start();

  for (const id of [queued, running]) {
    expect(await read(id)).toMatchObject({
      overall_status: "failed",
      fetch_status: "failed",
      last_error_message: itemMessage,
    });
  }
  expect(await read(done)).toMatchObject(saved);
  expect(await read(parent)).toMatchObject({
    overall_status: "failed",
    last_error_message: importMessage,
  });
  expect(resumed).toEqual([]);
  expect((await listFailedLinks()).map(({ id }) => id).toSorted()).toEqual(
    [queued, running].toSorted(),
  );
});

test("a paused import stays as it is, whatever its age", async () => {
  const { addImport, addItem, read, resumed, start } = await setUp();
  const paused = await addImport(25, "paused");
  const items = [await addItem(paused, 25), await addItem(paused, 1)];
  const withoutImport = await addItem(null, 25);

  await start();

  for (const id of items) {
    expect(await read(id)).toMatchObject({ overall_status: "queued" });
  }
  expect(await read(paused)).toMatchObject({ overall_status: "running" });
  expect(resumed).toEqual([]);
  expect(await read(withoutImport)).toMatchObject({ overall_status: "failed" });
});

test("many paused imports hide no other import and no old item", async () => {
  const { addImport, addItem, backend, deps, user } = await setUp();
  // More imports than one answer of the database can hold.
  const { rows: paused } = await backend.db.query<{ id: string }>(
    `with paused as (
       insert into public.content_processing_requests
         (id, user_id, source, overall_status, original_payload, result_payload)
       select gen_random_uuid(), $1, $2, 'running', '{}', '{"hold":"paused"}'
         from generate_series(1, 1001)
       returning id),
     items as (
       insert into public.content_processing_requests
         (user_id, source, parent_request_id, overall_status, fetch_status, original_payload, updated_at)
       select $1, $3, id, 'queued', 'pending', '{}', updated_at
         from paused, unnest($4::timestamptz[]) updated_at)
     select id from paused`,
    [
      user.id,
      SAVE_CONTENT_BULK_IMPORT_SOURCE,
      SAVE_CONTENT_BULK_IMPORT_ITEM_SOURCE,
      [hoursAgo(1000), hoursAgo(1)],
    ],
  );
  onTestFinished(async () => {
    await backend.db.query(
      "delete from public.content_processing_requests where user_id = $1",
      [user.id],
    );
  });
  const isPaused = new Set(paused.map(({ id }) => id));
  const active = await addImport(1);
  await addItem(active, 1);
  const old = await addItem(null, 25);
  const storage = new SaveContentBulkImportStorage({ db: deps.db });

  const imports = await Effect.runPromise(
    storage.listUnfinishedImports(hoursAgo(24)),
  );
  expect(imports).toContain(active);
  expect(imports.filter((id) => isPaused.has(id))).toEqual([]);
  const items = await Effect.runPromise(
    storage.listOldItems({
      updatedBefore: hoursAgo(24),
      limit: OLD_ITEM_LIMIT,
    }),
  );
  expect(items.map(({ id }) => id)).toContain(old);
  expect(
    items.filter((item) => isPaused.has(item.parent_request_id ?? "")),
  ).toEqual([]);
});

test("an old item does not touch a newer save of its page", async () => {
  const { addImport, addItem, addRequest, listFailedLinks, read, start } =
    await setUp();
  const page = {
    original_payload: {
      data: { type: "web", url: "https://en.wikipedia.org/wiki/Sourdough" },
    },
  };
  const item = await addItem(await addImport(25), 25, page);
  const newer = await addRequest({ ...page, ...saved });
  const before = await read(newer);

  await start();

  expect(await read(item)).toMatchObject({ overall_status: "failed" });
  expect(await read(newer)).toEqual(before);
  expect(await listFailedLinks()).toEqual([]);
});

test("an import with a recent item resumes, also its old items", async () => {
  const { addImport, addItem, read, resumed, start } = await setUp();
  const parent = await addImport(25);
  const old = await addItem(parent, 25);
  const recent = await addItem(parent, 1);
  const before = await Promise.all([parent, old].map(read));

  await start();

  await expect.poll(() => resumed.toSorted()).toEqual([old, recent].toSorted());
  expect(await Promise.all([parent, old].map(read))).toEqual(before);
});

test("an old item that the save service works on keeps its import open", async () => {
  const { addImport, addItem, otherProcess, read, start } = await setUp();
  const parent = await addImport(25);
  const live = await addItem(parent, 25);
  const free = await addItem(parent, 25);
  const before = await Promise.all([parent, live].map(read));

  await Effect.runPromise(
    otherProcess.hold(`content-processing:${live}`, Effect.promise(start)),
  );

  expect(await Promise.all([parent, live].map(read))).toEqual(before);
  expect(await read(free)).toMatchObject({ overall_status: "failed" });
});

test("an old import without an unfinished item also ends", async () => {
  const { addImport, addItem, read, start } = await setUp();
  const empty = await addImport(25);
  const finished = await addImport(25);
  await addItem(finished, 25, saved);

  await start();

  expect(await read(empty)).toMatchObject({
    overall_status: "failed",
    last_error_message: importMessage,
  });
  expect(await read(finished)).toMatchObject({
    overall_status: "completed",
    result_payload: { totalItems: 1, processedItems: 1, failedItems: 0 },
  });
});

test("an item that cannot be ended does not stop the others", async () => {
  const { addImport, addItem, onRequest, read, reported, start } =
    await setUp();
  const parents = [await addImport(25), await addImport(25)];
  const broken = await addItem(parents[0]!, 26);
  const next = await addItem(parents[1]!, 25);
  onRequest(async (request) => {
    if (request.startsWith("PATCH") && request.includes(broken))
      throw new TypeError("fetch failed");
  });

  await start();

  const statuses = await Promise.all([broken, next, ...parents].map(read));
  expect(statuses.map((row) => row.overall_status)).toEqual([
    "queued",
    "failed",
    "running",
    "failed",
  ]);
  expect(reported).toEqual([expect.stringContaining("fetch failed")]);
});

test("a start ends a limited number of imports, those with an old item first", async () => {
  const { addImport, addItem, read, start } = await setUp();
  const others = await Promise.all(
    Array.from({ length: OLD_ITEM_LIMIT }, () => addImport(26)),
  );
  const stopped = await addImport(25);
  await addItem(stopped, 25);

  await start();

  expect(await read(stopped)).toMatchObject({ overall_status: "failed" });
  const rows = await Promise.all(others.map(read));
  const open = rows.filter((row) => row.overall_status === "running");
  expect(open).toHaveLength(1);
});
