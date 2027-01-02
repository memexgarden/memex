import { build } from "esbuild";
import { Effect } from "effect";
import { chromium, type Browser } from "playwright";
import { afterAll, beforeAll, expect, onTestFinished, test } from "vitest";
import type { IndexedDbAdapter } from "./indexed-db-adapter";

interface TestStorage {
  open: () => Promise<IDBDatabase>;
  write: (id: string) => Promise<unknown>;
  read: () => Promise<string[]>;
}

declare const database: {
  adapter: IndexedDbAdapter;
  Effect: typeof Effect;
  storages: Record<"adapter" | "saveQueue", TestStorage>;
};

const ORIGIN = "https://database.test";

let browser: Browser;
let script: string;
beforeAll(async () => {
  const bundle = await build({
    stdin: {
      resolveDir: import.meta.dirname,
      contents: `
        import { IndexedDbAdapter } from "./indexed-db-adapter";
        import { SaveOutboxStorage } from "@/features/save-outbox/storage/save-outbox-storage";
        import { Effect } from "effect";
        export { Effect };
        export const adapter = new IndexedDbAdapter({
          dbName: "notes",
          version: 1,
          stores: [{ name: "notes", keyPath: "id" }],
          getIndexedDBFactory: () => indexedDB,
        });
        const queue = new SaveOutboxStorage({ getIndexedDB: () => indexedDB });
        const user = { userId: "user", publicOrigin: "https://memex.test" };
        const run = Effect.runPromise;
        export const storages = {
          adapter: {
            open: () => adapter.open(),
            write: (id) => run(adapter.put("notes", { id })),
            read: async () =>
              (await run(adapter.getAll("notes"))).map((note) => note.id),
          },
          saveQueue: {
            open: () => run(queue.getDB()),
            write: (id) =>
              run(
                queue.enqueueSaveRequest({
                  ...user,
                  functionName: "save-content-entity",
                  payload: { data: { type: "annotation", id } },
                  now: 0,
                  attemptCount: 0,
                  nextRetryAt: 0,
                }),
              ),
            read: async () =>
              (await run(queue.listAnnotationRequests(user))).map(
                (request) => request.payload.data.id,
              ),
          },
        };
      `,
    },
    tsconfig: new URL("../../../../tsconfig.json", import.meta.url).pathname,
    bundle: true,
    write: false,
    globalName: "database",
  });
  script = bundle.outputFiles[0].text;
  browser = await chromium.launch({
    channel: process.env.GITHUB_ACTIONS === "true" ? "chrome" : undefined,
  });
}, 120_000);
afterAll(() => browser?.close());

test.for(["adapter", "saveQueue"] as const)(
  "%s reads and writes again after the browser closed the connection",
  async (name) => {
    const page = await browser.newPage();
    onTestFinished(() => page.close());
    await page.route("**/*", (route) =>
      route.fulfill({ body: "<html></html>", contentType: "text/html" }),
    );
    await page.goto(ORIGIN);
    await page.addScriptTag({ content: script });
    const reopened = await page.evaluateHandle(async (storageName) => {
      const storage = database.storages[storageName];
      await storage.write("old");
      const connection = await storage.open();
      return {
        // Write in the close event: Chrome can still be clearing the data then.
        ids: new Promise<string[]>((resolve, reject) => {
          connection.addEventListener("close", () => {
            storage
              .write("new")
              .then(() => storage.read())
              .then(resolve, reject);
          });
        }),
      };
    }, name);

    const devtools = await page.context().newCDPSession(page);
    await devtools.send("Storage.clearDataForOrigin", {
      origin: ORIGIN,
      storageTypes: "indexeddb",
    });
    expect(await reopened.evaluate(({ ids }) => ids)).toEqual(["new"]);
  },
);

test("a missing key rolls back earlier writes in the same batch", async () => {
  const page = await browser.newPage();
  onTestFinished(() => page.close());
  await page.route("**/*", (route) =>
    route.fulfill({ body: "<html></html>", contentType: "text/html" }),
  );
  await page.goto(ORIGIN);
  await page.addScriptTag({ content: script });
  const result = await page.evaluate(async () => {
    const { adapter, Effect: effect } = database;
    const failure = await effect.runPromise(
      effect.flip(adapter.putMany("notes", [{ id: "first" }, {}])),
    );
    return {
      error: failure instanceof DOMException ? failure.name : null,
      notes: await effect.runPromise(adapter.getAll("notes")),
    };
  });
  expect(result).toEqual({ error: "DataError", notes: [] });
});
