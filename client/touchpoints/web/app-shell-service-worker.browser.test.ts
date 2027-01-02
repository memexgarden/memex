import { Effect } from "effect";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { chromium } from "playwright";
import { test, type TestContext } from "vitest";
import { bundleAppShellServiceWorker } from "../../build-config/web/app-shell-service-worker";

const PAGE_PATH = "/mobile-saved-page/";
const ASSET_TYPES = { js: "text/javascript", css: "text/css" };
const assetPaths = (version: number) => [
  `/assets/page-${version}.js`,
  `/assets/page-${version}.css`,
];
const pageHtml = (version: number) => {
  const [script, styles] = assetPaths(version);
  return `<!doctype html><title>Version ${version}</title><script src="${script}"></script><link rel="stylesheet" href="${styles}">`;
};

/** The real worker in a browser, on a server that deploys versions of the page. */
async function openSavedPages(onTestFinished: TestContext["onTestFinished"]) {
  const worker = await Effect.runPromise(bundleAppShellServiceWorker());
  let version = 1;
  let losesRequest = (_path: string) => false;
  const lostPaths: string[] = [];
  const server = createServer((request, response) => {
    const { pathname } = new URL(request.url!, "http://localhost");
    if (losesRequest(pathname)) {
      lostPaths.push(pathname);
      request.socket.destroy();
      return;
    }
    const answer = (type: string, body: string | Buffer) =>
      response.writeHead(200, { "Content-Type": type }).end(body);
    if (pathname === "/worker.js") answer("text/javascript", worker);
    else if (pathname === "/runtime-config.js") {
      if (version === 3) response.writeHead(503).end("Unavailable");
      else if (version === 4) answer("text/html", "<title>Error</title>");
      else answer("text/javascript", "config-" + version);
    } else if (
      pathname === "/start" ||
      pathname === "/auth" ||
      pathname === "/get-started"
    )
      answer("text/html", "<title>Start</title>");
    else if (pathname === PAGE_PATH) answer("text/html", pageHtml(version));
    else if (assetPaths(version).includes(pathname))
      answer(
        ASSET_TYPES[pathname.endsWith(".js") ? "js" : "css"],
        `/* ${pathname} */`,
      );
    else response.writeHead(404).end();
  });
  await new Promise<void>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve()),
  );
  onTestFinished(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  const browser = await chromium.launch({
    channel: process.env.GITHUB_ACTIONS === "true" ? "chrome" : undefined,
  });
  onTestFinished(() => browser.close());
  const page = await browser.newPage({
    baseURL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
  });
  const workerMessages: string[] = [];
  page.context().on("serviceworker", (serviceWorker) => {
    serviceWorker.on("console", (message) =>
      workerMessages.push(message.text()),
    );
  });
  await page.goto("/start");
  await page.evaluate(async () => {
    const controlled = new Promise((resolve) =>
      navigator.serviceWorker.addEventListener("controllerchange", resolve),
    );
    await navigator.serviceWorker.register("/worker.js", { scope: "/" });
    await controlled;
  });

  return {
    lostPaths,
    page,
    /** What the worker writes to the console of the browser. */
    workerMessages,
    deploy: (next: number, lostPath?: string) => {
      version = next;
      losesRequest = (path) => path === lostPath;
    },
    goOffline: () => {
      losesRequest = () => true;
    },
    /** Opens the page and returns the title of the version that it shows. */
    open: async () => {
      await page.goto(PAGE_PATH);
      return page.title();
    },
    /** What the browser gives the page for a path. */
    load: (path: string) =>
      page.evaluate(async (url) => (await fetch(url)).text(), path),
    /** The saved page and the assets in the cache of the browser. */
    readCache: (paths: string[]) =>
      page.evaluate(
        async ([pagePath, ...assets]) => {
          const read = async (path: string) =>
            (await caches.match(path))?.text() ?? null;
          return {
            html: await read(pagePath),
            missing: (
              await Promise.all(
                assets.map(async (path) => ((await read(path)) ? [] : [path])),
              )
            ).flat(),
          };
        },
        [PAGE_PATH, ...paths],
      ),
  };
}

test("the saved page keeps its working version when an asset of the new one fails", async ({
  expect,
  onTestFinished,
}) => {
  const app = await openSavedPages(onTestFinished);
  expect(await app.open()).toBe("Version 1");
  await expect
    .poll(() => app.readCache(assetPaths(1)))
    .toEqual({ html: pageHtml(1), missing: [] });

  const [failedScript] = assetPaths(2);
  app.deploy(2, failedScript);
  expect(await app.open()).toBe("Version 1");
  // The refresh has the other asset, and lost this one.
  await expect
    .poll(async () => (await app.readCache(assetPaths(2))).missing)
    .toEqual([failedScript]);
  await expect.poll(() => app.lostPaths).toContain(failedScript);
  // The report has the name of the error, without its details.
  await expect
    .poll(() => app.workerMessages)
    .toEqual(["Saved page refresh failed TypeError"]);

  app.goOffline();
  expect(await app.open()).toBe("Version 1");
  for (const path of assetPaths(1))
    expect(await app.load(path)).toBe(`/* ${path} */`);
}, 60_000);

test("the saved page switches to the new version when all its assets are cached", async ({
  expect,
  onTestFinished,
}) => {
  const app = await openSavedPages(onTestFinished);
  await app.open();
  await expect
    .poll(() => app.readCache(assetPaths(1)))
    .toEqual({ html: pageHtml(1), missing: [] });

  app.deploy(2);
  await app.open();
  await expect
    .poll(() => app.readCache(assetPaths(2)))
    .toEqual({ html: pageHtml(2), missing: [] });

  app.goOffline();
  expect(await app.open()).toBe("Version 2");
  for (const path of assetPaths(2))
    expect(await app.load(path)).toBe(`/* ${path} */`);
}, 60_000);

test("setup refreshes cached settings and sign-in keeps them through outages", async ({
  expect,
  onTestFinished,
}) => {
  const app = await openSavedPages(onTestFinished);
  const url = "/runtime-config.js";
  const cached = () =>
    app.page.evaluate(async (path) => (await caches.match(path))?.text(), url);
  await app.page.goto("/auth");
  expect(await app.load(url)).toBe("config-1");
  await expect.poll(cached).toBe("config-1");
  app.deploy(2);
  await app.page.goto("/get-started");
  expect(await app.load(url)).toBe("config-2");
  await expect.poll(cached).toBe("config-2");
  app.deploy(5);
  await app.page.goto("/auth");
  expect(await app.load(url)).toBe("config-5");
  await expect.poll(cached).toBe("config-5");
  for (const version of [3, 4]) {
    app.deploy(version);
    expect(await app.load(url)).toBe("config-5");
  }
  app.goOffline();
  expect(await app.load(url)).toBe("config-5");
}, 60_000);
