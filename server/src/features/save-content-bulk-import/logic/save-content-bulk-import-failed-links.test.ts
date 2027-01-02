/** What stays of a link that an import could not save, on the real database. */
import { randomUUID } from "node:crypto";
import { Effect } from "effect";
import { expect, onTestFinished, test } from "vitest";
import { PageInteractionsStorage } from "@app/common/features/page-interactions/storage/page-interactions-storage";
import { pointBackendCodeAtNamespace } from "../../auto-tagging/testing/test-ai-prompt-rules";
import { createTestBackend } from "../../core/tests/api";
import { isRegisteredUnaryFunctionName } from "../../cloud-functions/utils/registry";
import type { FunctionHandlerDeps } from "../../core/handlers/types";
import { invokeDirectFunction } from "../../core/live/direct-invoke";
import { setUpOldRequests } from "../../core/tests/test-old-requests";
import { createTestBackendServices } from "../../core/tests/test-services";
import {
  saveContentBatch,
  saveContentEntityFunction,
} from "../../page-interactions/logic/save-content-entity-logic";
import {
  SAVE_CONTENT_BULK_IMPORT_SOURCE,
  WebFetchFailedError,
} from "../../page-interactions/types";
import { SaveContentBulkImportStorage } from "../storage/save-content-bulk-import-storage";
import { SaveContentBulkImportWorkerLogic } from "./save-content-bulk-import-worker-logic";

const PAGE = `<html><head><title>Sourdough</title></head><body><article><h1>Sourdough</h1><p>${"Feed the starter twice a day. ".repeat(20)}</p></article></body></html>`;

const linkOf = (url: string, tag?: string) => ({
  data: { url },
  ...(tag ? { tags: [tag] } : {}),
});

async function setUp() {
  const backend = await createTestBackend();
  onTestFinished(() => backend.close());
  pointBackendCodeAtNamespace(backend);
  /** Links whose page check does not answer, which is a fault of the server. */
  const unchecked = new Set<string>();
  const duringFetch = new Map<string, () => Promise<void>>();
  const { pageInteractions, typeSafe } = createTestBackendServices();
  const {
    adopt,
    deps: baseDeps,
    user,
    onRequest,
  } = await setUpOldRequests(backend, {
    pageInteractions: Object.assign(
      Object.create(pageInteractions) as typeof pageInteractions,
      {
        fetchPublicUrlResponse: ({ url }: { url: string }) =>
          Effect.gen(function* () {
            const hook = duringFetch.get(url);
            duringFetch.delete(url);
            if (hook) yield* Effect.promise(hook);
            const response = new Response(PAGE, {
              headers: { "content-type": "text/html; charset=utf-8" },
            });
            Object.defineProperty(response, "url", { value: url });
            return { response, bytes: new TextEncoder().encode(PAGE) };
          }),
        fetchFirecrawlWebContentEffect: () =>
          Effect.fail(new WebFetchFailedError("No answer")),
        fetchFeedCandidate: () => Effect.fail(new Error("No feed")),
      },
    ),
    typeSafe: {
      hasApiKey: () => true,
      evaluate: ({ state }: { state: string }) =>
        unchecked.has(
          (JSON.parse(state) as { requestedUrl: string }).requestedUrl,
        )
          ? Effect.fail(new Error("No answer"))
          : Effect.succeed({
              model: "test",
              answers: { content: { type: "choice", choice: "usable" } },
              usage: { input_tokens: 0, output_tokens: 0 },
            }),
    } as unknown as typeof typeSafe,
  });
  // The work after a save, such as the enrichment of its page.
  const background = new Set<Promise<unknown>>();
  const finishBackground = async () => {
    while (background.size > 0) {
      const tasks = [...background];
      await Promise.allSettled(tasks);
      for (const task of tasks) background.delete(task);
    }
  };
  onTestFinished(finishBackground);
  const deps: FunctionHandlerDeps = {
    ...baseDeps,
    userId: user.id,
    backgroundTaskTracker: {
      track: ({ promise }) => {
        background.add(promise);
      },
    },
    // As in the workers, which run the import.
    invokeRegisteredFunction: async (name, payload, options) => {
      if (!isRegisteredUnaryFunctionName(name)) throw new Error(name);
      return invokeDirectFunction(name, payload, {
        ...deps,
        isServiceRequest: true,
        userId: options?.userId ?? user.id,
      });
    },
  };
  onTestFinished(async () => {
    await backend.db.query(
      "delete from public.content_processing_requests where user_id = $1",
      [user.id],
    );
  });
  const granted = await backend.serviceClient.rpc(
    "memex_patch_user_entitlements",
    {
      p_user_id: user.id,
      p_set_usage_balance_payg_micros: 10_000_000,
      p_set_usage_balance_subscription_micros: 0,
    },
  );
  expect(granted.error).toBeNull();
  const site = `https://example.com/${randomUUID()}`;
  const links = Array.from({ length: 6 }, (_, index) => `${site}/${index}`);
  const storage = new PageInteractionsStorage({ storage: user.client });

  const queue = async (urls = links, tag?: string) => {
    const { bulkImport } = await saveContentBatch({
      payload: { items: urls.map((url) => linkOf(url, tag)) },
      deps,
    });
    return bulkImport!.processingRequestIds;
  };
  const runItem = (processingRequestId: string, resume: boolean) =>
    saveContentEntityFunction(
      {
        action: "processQueuedSaveContentBulkImportItem",
        processingRequestId,
        resume,
      },
      { ...deps, isServiceRequest: true },
    );
  const run = async (itemIds: string[], resume = false) => {
    for (const itemId of itemIds) await runItem(itemId, resume);
    await finishBackground();
  };
  return {
    links,
    /** Runs the action before the next database request that matches. */
    beforeRequest: (request: RegExp, action: () => Promise<void>) =>
      onRequest(async (next) => {
        if (!request.test(decodeURIComponent(next))) return;
        onRequest(async () => {});
        await action();
      }),
    unchecked,
    duringFetch,
    queue,
    run,
    save: (url: string, tag?: string) =>
      saveContentEntityFunction(linkOf(url, tag), deps),
    retry: (processingRequestId: string) =>
      saveContentEntityFunction(
        {
          action: "retryFailedSaveContentProcessingRequest",
          processingRequestId,
        },
        deps,
      ),
    /** The list and the delete run with the rights of the user. */
    storage,
    userId: user.id,
    failedLinks: async () =>
      (await storage.listFailedUrlInboxEntries(user.id)).map(({ id, url }) => ({
        id,
        url,
      })),
    importStates: async () =>
      (
        await backend.db.query<{ status: string }>(
          `select overall_status as status from public.content_processing_requests
            where user_id = $1 and source = $2`,
          [user.id, SAVE_CONTENT_BULK_IMPORT_SOURCE],
        )
      ).rows.map(({ status }) => status),
    /** The worker took the item and stopped before the save ended. */
    stopWorkerOf: (id: string) =>
      backend.db.query(
        `update public.content_processing_requests
            set overall_status = 'running', fetch_status = 'running',
                fetch_attempts = fetch_attempts + 1, fetch_started_at = now()
          where id = $1`,
        [id],
      ),
    /** Runs the only import of the user as its worker does. */
    work: async (beforeItem: (itemId: string) => Promise<void>) => {
      const { rows } = await backend.db.query<{ id: string }>(
        `select id from public.content_processing_requests
          where user_id = $1 and source = $2`,
        [user.id, SAVE_CONTENT_BULK_IMPORT_SOURCE],
      );
      const worker = new SaveContentBulkImportWorkerLogic({
        concurrency: 5,
        functionDeps: deps,
        storage: new SaveContentBulkImportStorage({ db: deps.db }),
        service: {
          saveItem: ({ itemRequestId, resume }) =>
            Effect.promise(async () => {
              await beforeItem(itemRequestId);
              return runItem(itemRequestId, resume);
            }),
        },
      });
      await Effect.runPromise(
        worker.processImport({ parentRequestId: rows[0]!.id, recovery: false }),
      );
      await finishBackground();
    },
    tagsOf: async (url: string) =>
      (
        await backend.db.query<{ name: string }>(
          `select distinct tag.name
             from public.content_processing_requests request
             join public.user_content_entity_tags link
               on link.content_entity_id = request.content_entity_id
             join public.user_tags tag on tag.id = link.tag_id
            where request.user_id = $1 and tag.user_id = $1
              and request.original_payload->'data'->>'url' = $2
            order by tag.name`,
          [user.id, url],
        )
      ).rows.map(({ name }) => name),
    records: async (url: string) =>
      (
        await backend.db.query<{
          id: string;
          status: string;
          tries: number;
        }>(
          `select id, overall_status as status, fetch_attempts as tries
             from public.content_processing_requests
            where user_id = $1 and original_payload->'data'->>'url' = $2`,
          [user.id, url],
        )
      ).rows,
  };
}

test("a link that a large import could not save is a failed save, which works later", async () => {
  const app = await setUp();
  const [dead, gone] = app.links as [string, string];
  app.unchecked.add(dead).add(gone);

  const items = await app.queue();
  await app.run(items);

  const failed = await app.failedLinks();
  expect(failed.toSorted((a, b) => a.url.localeCompare(b.url))).toEqual([
    { id: items[0], url: dead },
    { id: items[1], url: gone },
  ]);
  // A page that is still open reads the outcome of its items.
  const progress = await app.storage.getSaveContentBulkImportProgress({
    processingRequestIds: items,
    userId: app.userId,
  });
  expect(progress.map(({ status }) => status)).toEqual([
    "failed",
    "failed",
    ...Array.from({ length: 4 }, () => "succeeded"),
  ]);

  app.unchecked.clear();
  await app.retry(items[0]!);
  await app.storage.deleteFailedUrlInboxEntry({
    id: items[1]!,
    userId: app.userId,
  });

  expect(await app.failedLinks()).toEqual([]);
  expect(await app.records(dead)).toEqual([
    { id: items[0], status: expect.not.stringMatching("failed"), tries: 2 },
  ]);
  expect(await app.records(gone)).toEqual([]);
}, 60_000);

test("a link that fails alone and in large imports keeps one record", async () => {
  const app = await setUp();
  const [dead] = app.links as [string];
  app.unchecked.add(dead);
  await expect(app.save(dead)).rejects.toThrow();
  const [first] = await app.failedLinks();

  await app.run(await app.queue());
  await app.run(await app.queue());
  // Started by a worker that looks for unfinished items.
  await app.run(await app.queue(), true);
  await expect(app.save(dead)).rejects.toThrow();

  expect(await app.records(dead)).toEqual([
    { id: first!.id, status: "failed", tries: 5 },
  ]);
  expect(await app.failedLinks()).toEqual([first]);
}, 60_000);

test("two imports of one link share its record", async () => {
  const app = await setUp();
  const [dead] = app.links as [string];
  app.unchecked.add(dead);

  const [first, second] = await Promise.all([
    app.queue([...app.links, dead]),
    app.queue(),
  ]);
  expect(first.slice(0, 6)).toEqual(second);
  expect(first[6]).toBe(first[0]);
  await Promise.all([app.run(first), app.run(second)]);

  expect(await app.records(dead)).toEqual([
    { id: first[0], status: "failed", tries: 1 },
  ]);
  expect(await app.failedLinks()).toEqual([{ id: first[0], url: dead }]);
  expect(await app.importStates()).toEqual(["completed", "completed"]);
}, 60_000);

test("a save of a link that failed in a running import uses its record", async () => {
  const app = await setUp();
  const [dead] = app.links as [string];
  app.unchecked.add(dead);
  const items = await app.queue();
  await app.run(items.slice(0, 1));
  app.unchecked.clear();
  await app.save(dead);

  await app.run(items.slice(1));

  expect(await app.failedLinks()).toEqual([]);
  expect(await app.records(dead)).toEqual([
    { id: items[0], status: expect.not.stringMatching("failed"), tries: 2 },
  ]);
  expect(await app.importStates()).toEqual(["completed"]);
}, 60_000);

test("a save of a link that waits in an import does not wait and uses its record", async () => {
  const app = await setUp();
  const items = await app.queue();
  const last = app.links[5]!;
  const saveLast = async (itemId: string) => {
    if (itemId === items[5]) await app.save(last);
  };

  // The worker has listed the link before the user saves it.
  await app.work(saveLast);

  expect(await app.records(last)).toEqual([
    { id: items[5], status: expect.not.stringMatching("failed"), tries: 1 },
  ]);
  expect(await app.importStates()).toEqual(["completed"]);
}, 60_000);

test("a link with earlier tries continues after its worker stopped", async () => {
  const app = await setUp();
  const [link] = app.links as [string];
  app.unchecked.add(link);
  await expect(app.save(link)).rejects.toThrow();
  await expect(app.save(link)).rejects.toThrow();
  app.unchecked.clear();
  const [item] = await app.queue();
  await app.stopWorkerOf(item!);

  await app.run([item!], true);

  expect(await app.records(link)).toEqual([
    { id: item, status: expect.not.stringMatching("failed"), tries: 4 },
  ]);
}, 60_000);

test("a link keeps the tags of each import and save that adds it", async () => {
  const app = await setUp();
  const [shared, alone] = app.links as [string, string];

  const first = await app.queue(app.links, "bread");
  const second = await app.queue(app.links, "baking");
  expect(second).toEqual(first);
  await app.save(alone, "yeast");
  await app.run(first);

  expect(await app.tagsOf(shared)).toEqual(["baking", "bread"]);
  expect(await app.tagsOf(alone)).toEqual(["baking", "bread", "yeast"]);
  expect(await app.records(shared)).toHaveLength(1);
  expect(await app.records(alone)).toHaveLength(1);
}, 60_000);

test("a link that an import saves now keeps the tags of the next import", async () => {
  const app = await setUp();
  const [link, dead] = app.links as [string, string];
  const queueAgain = () => app.queue(app.links, "baking");
  const first = await app.queue(app.links, "bread");
  let second: string[] = [];
  app.duringFetch.set(link, async () => {
    second = await queueAgain();
  });
  app.unchecked.add(dead);

  await app.run(first);

  expect(second).toEqual(first);
  expect(await app.tagsOf(link)).toEqual(["baking", "bread"]);
  expect(await app.records(link)).toHaveLength(1);
  app.unchecked.clear();
  await app.retry(first[1]!);
  expect(await app.tagsOf(dead)).toEqual(["baking", "bread"]);
  expect(await app.records(dead)).toHaveLength(1);
  expect(await app.importStates()).toEqual(["completed", "completed"]);
}, 60_000);

test("a link whose shared tags could not be read is a failed save", async () => {
  const app = await setUp();
  const [link] = app.links as [string];
  const first = await app.queue(app.links, "bread");
  app.duringFetch.set(link, async () => {
    await app.queue(app.links, "baking");
    app.beforeRequest(/^GET .*tags:original_payload/, async () => {
      throw new TypeError("The database did not answer");
    });
  });

  await app.run(first.slice(0, 1));

  expect(await app.failedLinks()).toEqual([{ id: first[0], url: link }]);
  await app.retry(first[0]!);
  expect(await app.tagsOf(link)).toEqual(["baking", "bread"]);
  expect(await app.failedLinks()).toEqual([]);
}, 60_000);

test("an import saves a link again that failed while the import was added", async () => {
  const app = await setUp();
  const [link] = app.links as [string];
  const [item] = await app.queue();
  app.unchecked.add(link);
  const failed = Promise.withResolvers<void>();
  let secondImport: Promise<string[]> | undefined;
  onTestFinished(async () => {
    failed.resolve();
    await secondImport;
  });
  app.duringFetch.set(link, () => {
    // The second import has found the unfinished save and reads its tags now.
    const found = Promise.withResolvers<void>();
    app.beforeRequest(new RegExp(`^GET .*id=eq.${item}`), async () => {
      found.resolve();
      await failed.promise;
    });
    secondImport = app.queue();
    return found.promise;
  });
  await app.run([item!]);
  expect(await app.failedLinks()).toEqual([{ id: item, url: link }]);
  failed.resolve();

  const [again] = await secondImport!;
  app.unchecked.clear();
  await app.run([again!]);

  expect(await app.failedLinks()).toEqual([]);
  expect(await app.records(link)).toEqual([
    { id: item, status: expect.not.stringMatching("failed"), tries: 2 },
  ]);
}, 60_000);

test.each([
  ["a queued link", false],
  ["a link of a stopped worker", true],
])(
  "%s starts when an import adds tags at this moment",
  async (_, isStopped) => {
    const app = await setUp();
    const [link] = app.links as [string];
    const [item] = await app.queue(app.links, "bread");
    if (isStopped) await app.stopWorkerOf(item!);
    app.beforeRequest(new RegExp(`^PATCH .*id=eq.${item}`), async () => {
      await app.queue(app.links, "baking");
    });

    await app.run([item!], isStopped);

    expect(await app.tagsOf(link)).toEqual(["baking", "bread"]);
    expect(await app.records(link)).toMatchObject([
      { id: item, tries: isStopped ? 2 : 1 },
    ]);
  },
  60_000,
);

test("an import ends when single saves took over all its links", async () => {
  const app = await setUp();
  await app.queue();
  for (const link of app.links) await app.save(link);

  await app.work(async () => {});

  expect(await app.importStates()).toEqual(["completed"]);
}, 60_000);
