import type { Browser } from "@e2e-dev/web";
import {
  CdpConnection,
  cdpSend,
  listTargets,
  readDevToolsEndpoint,
  waitFor,
  type CdpTargetInfo,
} from "./cdp.ts";
import type { ExtensionHarness } from "./helpers.ts";

async function stopAllWorkers(devToolsPort: number): Promise<void> {
  const page = (await listTargets(devToolsPort)).find(
    (target) => target.type === "page",
  );
  if (!page) {
    throw new Error("No page target to stop the service worker from");
  }
  const session = await CdpConnection.open(page.webSocketDebuggerUrl);
  try {
    await session.send("ServiceWorker.enable");
    await session.send("ServiceWorker.stopAllWorkers");
  } finally {
    session.close();
  }
}

const MARK_WORKER = "globalThis.memexE2eOldWorker = true";

async function extensionWorkerEvaluate(
  worker: CdpTargetInfo,
  expression: string,
  timeoutMs?: number,
): Promise<boolean | undefined> {
  const { result } = await cdpSend<{ result: { value?: boolean } }>(
    worker.webSocketDebuggerUrl,
    "Runtime.evaluate",
    { expression },
    timeoutMs,
  );
  return result.value;
}

async function isMarkedWorker(worker: CdpTargetInfo): Promise<boolean> {
  const isMarked = await extensionWorkerEvaluate(
    worker,
    "Boolean(globalThis.memexE2eOldWorker)",
    // A worker that stops during the call never answers.
    2_000,
  );
  return isMarked !== false;
}

/**
 * Runs a change that reloads the extension, and restarts only its background
 * worker in place of that reload: Chrome for Testing does not load the
 * extension again (prerequisite). The active tab then shows a page of the
 * extension.
 */
export async function withoutReload({
  browser,
  extension,
  change,
}: {
  browser: Browser;
  extension: ExtensionHarness;
  change: () => Promise<void>;
}): Promise<void> {
  await extensionWorkerEvaluate(
    await extension.serviceWorker(),
    `chrome.runtime.reload = () => {}; ${MARK_WORKER}`,
  );
  await change();
  const endpoint = await readDevToolsEndpoint(extension.namespace.profileDir);
  if (!endpoint) throw new Error("The extension browser is not running");
  await stopAllWorkers(endpoint.port);
  // This page starts the worker again.
  await extension.openOptions(browser, "help");
  await waitFor(
    "a new extension service worker",
    async () =>
      (await isMarkedWorker(await extension.serviceWorker())) ? null : true,
    30_000,
  );
}

/**
 * Stops the background worker and waits until it is gone. An open Memex page
 * can start the next worker at once, so a worker without the mark also counts.
 */
export async function stopExtensionWorker({
  devToolsPort,
  workerUrl,
}: {
  devToolsPort: number;
  workerUrl: string;
}): Promise<void> {
  const runningWorker = async () =>
    (await listTargets(devToolsPort)).find(
      (target) => target.type === "service_worker" && target.url === workerUrl,
    );
  // Chrome stops an idle worker on its own, and lists a new one before it
  // can run the mark.
  const state = await waitFor(
    "the extension service worker to take its mark",
    async () => {
      const worker = await runningWorker();
      if (!worker) return "stopped";
      return (await extensionWorkerEvaluate(worker, MARK_WORKER, 2_000))
        ? "marked"
        : null;
    },
    15_000,
  );
  if (state === "stopped") return;
  await stopAllWorkers(devToolsPort);
  await waitFor(
    "the extension service worker to stop",
    async () => {
      const current = await runningWorker();
      return current && (await isMarkedWorker(current)) ? null : true;
    },
    15_000,
  );
}
