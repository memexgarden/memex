import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { chromium } from "playwright";
import {
  listTargets,
  readDevToolsEndpoint,
  waitFor,
} from "../testing/e2e/extension/cdp.ts";
import { stopExtensionWorker } from "../testing/e2e/extension/worker-stop.ts";

/** Answers `/dashboard` itself, after the server let its request for `/held` go. */
const WORKER = `
  self.addEventListener("install", () => self.skipWaiting());
  self.addEventListener("activate", (event) => event.waitUntil(clients.claim()));
  self.addEventListener("fetch", (event) => {
    if (new URL(event.request.url).pathname !== "/dashboard") return;
    event.respondWith(
      fetch("/held").then(
        () =>
          new Response("<title>Dashboard</title>", {
            headers: { "Content-Type": "text/html" },
          }),
      ),
    );
  });`;
const START_PAGE = `<title>Start</title><script>
  navigator.serviceWorker.register("/worker.js");
</script>`;

async function startWebsite(t: TestContext) {
  let hold = () => {};
  const isHeld = new Promise<void>((resolve) => {
    hold = resolve;
  });
  let release = () => {};
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  const server = createServer(async (request, response) => {
    if (request.url === "/held") {
      hold();
      await released;
    }
    const isWorker = request.url === "/worker.js";
    response
      .writeHead(200, {
        "Content-Type": isWorker ? "text/javascript" : "text/html",
      })
      .end(isWorker ? WORKER : START_PAGE);
  });
  await new Promise<void>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve()),
  );
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  const { port } = server.address() as AddressInfo;
  return { origin: `http://127.0.0.1:${port}`, isHeld, release };
}

test("stopping one service worker does not break a page load that another one answers", async (t) => {
  const profileDir = await mkdtemp(join(tmpdir(), "worker-stop-"));
  t.after(() => rm(profileDir, { recursive: true, force: true }));
  const context = await chromium.launchPersistentContext(profileDir, {
    channel: process.env.GITHUB_ACTIONS === "true" ? "chrome" : undefined,
    args: ["--remote-debugging-port=0"],
  });
  t.after(() => context.close());
  const endpoint = await waitFor(
    "the DevTools endpoint",
    () => readDevToolsEndpoint(profileDir),
    10_000,
  );
  const website = await startWebsite(t);
  const other = await startWebsite(t);
  const page = await context.newPage();
  for (const { origin } of [other, website]) {
    await page.goto(origin);
    await page.waitForFunction(() => navigator.serviceWorker.controller);
  }

  const load = page.goto(`${website.origin}/dashboard`, { timeout: 10_000 });
  await Promise.race([
    website.isHeld,
    load.then(() => assert.fail("The worker did not hold the page load")),
  ]);
  const workerUrl = `${other.origin}/worker.js`;
  await stopExtensionWorker({ devToolsPort: endpoint.port, workerUrl });
  website.release();

  await load;
  assert.equal(await page.title(), "Dashboard");
  const workers = (await listTargets(endpoint.port))
    .filter(({ type }) => type === "service_worker")
    .map(({ url }) => url);
  assert.deepEqual(workers, [`${website.origin}/worker.js`]);
});
