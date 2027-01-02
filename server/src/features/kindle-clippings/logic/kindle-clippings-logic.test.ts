import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { installExpectedConsoleCallTracker } from "@app/common/features/core/utils/expected-console";
import { Effect } from "effect";
import { expect, it, onTestFinished, vi } from "vitest";
import { pointBackendCodeAtNamespace } from "../../auto-tagging/testing/test-ai-prompt-rules";
import type { FunctionHandlerDeps } from "../../core/handlers/types";
import { setupDatabaseDeps } from "../../core/live/setup-deps";
import { createTestBackend, type TestBackend } from "../../core/tests/api";
import { createTestBackendServices } from "../../core/tests/test-services";
import { KindleClippingsService } from "../services/kindle-clippings-service";
import { KindleClippingsLogic } from "./kindle-clippings-logic";

const COVER = "https://m.media-amazon.com/images/I/cover.jpg";
const ISBN = "9781718501188";
const BOOK = { title: "Kill It with Fire", authors: ["Marianne Bellotti"] };
const { docs } = JSON.parse(
  readFileSync(
    new URL(
      "../../books/services/testing/fixtures/openlibrary-title-author-kill-it-with-fire.json",
      import.meta.url,
    ),
    "utf8",
  ),
);
const image = (status = 200) =>
  new Response(null, { status, headers: { "content-type": "image/jpeg" } });

it("looks each book up one time and adds the found books to no library", async () => {
  const backend = await createTestBackend();
  onTestFinished(() => backend.close());
  pointBackendCodeAtNamespace(backend);
  process.env.MEMEX_DIRECT_DATABASE_URL = backend.stack.databaseUrl;
  const user = await backend.createUser();
  const warnings = installExpectedConsoleCallTracker([
    {
      id: "broken-record",
      method: "warn",
      messageIncludes: "Failed to enrich Kindle clipping book metadata",
      maxCalls: 1,
    },
  ]);
  const searches: unknown[] = [];
  const saves: Promise<unknown>[] = [];
  const services = createTestBackendServices();
  services.books.searchOpenLibrary = (search) =>
    Effect.sync(() => {
      if (JSON.stringify(search).includes("Ada")) return [null as never];
      searches.push(search);
      return docs;
    });
  const context = setupDatabaseDeps({ services });
  const deps = {
    ...context,
    userId: user.id,
    request: new Request("https://memex.test/enrich-kindle-clippings-books"),
    invokeRegisteredFunction: async () => ({ success: true, updated: false }),
    backgroundTaskTracker: {
      track: ({ promise }: { promise: Promise<unknown> }) =>
        void saves.push(promise),
    },
  } as unknown as FunctionHandlerDeps;

  const { books } = await deps.kindleClippingsWorkflow.enrichBooks(
    {
      books: [
        { clientBookKey: "1", ...BOOK },
        { clientBookKey: "2", ...BOOK },
        { clientBookKey: "3", title: "Ada", authors: ["Ann Author"] },
      ],
    },
    deps,
  );
  await Promise.all(saves);

  const isbn = books[0]?.isbn_13?.[0];
  expect(isbn).toEqual(expect.any(String));
  expect(books[1]?.isbn_13).toEqual(books[0]?.isbn_13);
  expect(books[2]).toMatchObject({ title: "Ada" });
  warnings.assertExpectedCalls();
  expect(searches).toHaveLength(1);
  const { rows } = await backend.db.query(
    `select e.type, l.user_id
       from public.content_entities e
       left join public.user_content_entities l
         on l.content_id = e.id and l.user_id = $2
      where e.external_id = $1`,
    [`isbn:${isbn}`, user.id],
  );
  expect(rows).toEqual([{ type: "book", user_id: null }]);
}, 60_000);

/** The import of a book that already has an ISBN, so nothing looks it up. */
async function importBook(userId: string | null, backend: TestBackend) {
  pointBackendCodeAtNamespace(backend);
  process.env.MEMEX_DIRECT_DATABASE_URL = backend.stack.databaseUrl;
  const saves: Promise<unknown>[] = [];
  const deps = {
    ...setupDatabaseDeps({ services: createTestBackendServices() }),
    userId,
    request: new Request("https://memex.test/enrich-kindle-clippings-books"),
    invokeRegisteredFunction: async () => ({ success: true, updated: false }),
    backgroundTaskTracker: {
      track: ({ promise }: { promise: Promise<unknown> }) =>
        void saves.push(promise),
    },
  } as unknown as FunctionHandlerDeps;

  const { books } = await deps.kindleClippingsWorkflow.enrichBooks(
    { books: [{ clientBookKey: "1", ...BOOK, isbn_13: [ISBN] }] },
    deps,
  );
  await Promise.all(saves);

  expect(books).toEqual([expect.objectContaining({ isbn_13: [ISBN] })]);
  return saves;
}

it("saves the found book for the user", async () => {
  const backend = await createTestBackend();
  onTestFinished(() => backend.close());
  const user = await backend.createUser();

  await importBook(user.id, backend);

  // Accounts share a book, so only the request shows who saved it.
  const { rows } = await backend.db.query(
    `select e.type, e.external_id
       from public.content_processing_requests r
       join public.content_entities e on e.id = r.content_entity_id
      where r.user_id = $1`,
    [user.id],
  );
  expect(rows).toEqual([{ type: "book", external_id: `isbn:${ISBN}` }]);
}, 60_000);

it("saves nothing for a visitor without an account", async () => {
  const backend = await createTestBackend();
  onTestFinished(() => backend.close());

  // Another account can have stored this book, so compare it with itself.
  const readBook = async () =>
    (
      await backend.db.query(
        `select e.id, e.updated_at, r.id as request_id
           from public.content_entities e
           left join public.content_processing_requests r
             on r.content_entity_id = e.id
          where e.external_id = $1
          order by r.id`,
        [`isbn:${ISBN}`],
      )
    ).rows;
  const before = await readBook();

  expect(await importBook(null, backend)).toEqual([]);
  expect(await readBook()).toEqual(before);
}, 60_000);

it("reports a background save that the database refuses", async () => {
  const backend = await createTestBackend();
  onTestFinished(() => backend.close());
  pointBackendCodeAtNamespace(backend);
  process.env.MEMEX_DIRECT_DATABASE_URL = backend.stack.databaseUrl;
  const deps = {
    ...setupDatabaseDeps({ services: createTestBackendServices() }),
    // No row can belong to an account that does not exist.
    userId: randomUUID(),
    request: new Request("https://memex.test/enrich-kindle-clippings-books"),
  } as FunctionHandlerDeps;
  const reports: unknown[] = [];
  const saves: Promise<unknown>[] = [];
  const logic = new KindleClippingsLogic({
    services: { kindleClippings: deps.services.kindleClippings },
    enrichBook: () => Effect.die("The book already has an ISBN"),
    edgeBackgroundTask: { waitUntil: (save) => void saves.push(save) },
    captureException: async (_error, options) => {
      reports.push(options);
      return true;
    },
  });

  const { books } = await Effect.runPromise(
    logic.enrichBooks({
      payload: { books: [{ clientBookKey: "1", ...BOOK, isbn_13: [ISBN] }] },
      saveBatch: (payload) =>
        deps.pageInteractionsRuntimeWorkflow.saveContentBatch({
          payload,
          deps,
        }),
      logger: deps.services.logger,
    }),
  );
  await Promise.all(saves);

  expect(books).toHaveLength(1);
  expect(reports).toEqual([
    {
      context: "kindle-clippings:save-fetched-books",
      extras: { failedCount: 1 },
    },
  ]);
}, 60_000);

it("checks a cover again when the server refuses HEAD", async () => {
  const methods: unknown[] = [];
  const service = new KindleClippingsService({
    fetch: async (_url, init) => {
      methods.push(init?.method ?? "GET");
      return image(init?.method === "HEAD" ? 405 : 206);
    },
  });

  await expect(
    Effect.runPromise(service.isReachableImageUrl(COVER)),
  ).resolves.toBe(true);
  expect(methods).toEqual(["HEAD", "GET"]);
});

it("stops the check of a cover that does not answer", async () => {
  vi.useFakeTimers();
  onTestFinished(() => void vi.useRealTimers());
  let request: AbortSignal | null | undefined;
  const service = new KindleClippingsService({
    fetch: (_url, init) => {
      request = init?.signal;
      return new Promise(() => {});
    },
  });

  const result = Effect.runPromise(service.isReachableImageUrl(COVER));
  await vi.advanceTimersByTimeAsync(4_000);

  await expect(result).resolves.toBe(false);
  expect(request?.aborted).toBe(true);
});
