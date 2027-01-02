import {
  CdpConnection,
  cdpSend,
  listTargets,
  waitFor,
  type CdpTargetInfo,
} from "./cdp.ts";

interface WorkerVersion {
  versionId: string;
  scriptURL: string;
  runningStatus: "stopped" | "starting" | "running" | "stopping";
}

/**
 * Stops the workers of one script and leaves those of open websites alone, as
 * `ServiceWorker.stopAllWorkers` does not. When a website's worker is stopped
 * while it answers a page load, Chrome never finishes that load, and the tab
 * does not answer a new DevTools connection.
 */
export async function stopWorker({
  devToolsPort,
  workerUrl,
}: {
  devToolsPort: number;
  workerUrl: string;
}): Promise<void> {
  const page = (await listTargets(devToolsPort)).find(
    (target) => target.type === "page",
  );
  if (!page) {
    throw new Error("No page target to stop the service worker from");
  }
  const session = await CdpConnection.open(page.webSocketDebuggerUrl);
  try {
    const versions = new Map<string, WorkerVersion>();
    session.onEvent<{ versions: WorkerVersion[] }>(
      "ServiceWorker.workerVersionUpdated",
      (update) => {
        for (const version of update.versions) {
          if (version.scriptURL === workerUrl) {
            versions.set(version.versionId, version);
          }
        }
      },
    );
    await session.send("ServiceWorker.enable");
    // Chrome reports the versions after it answers `enable`.
    await waitFor(
      `the service worker ${workerUrl}`,
      async () => versions.size > 0 || null,
      15_000,
      50,
    );
    for (const { versionId, runningStatus } of versions.values()) {
      if (runningStatus !== "stopped") {
        await session.send("ServiceWorker.stopWorker", { versionId });
      }
    }
  } finally {
    session.close();
  }
}

export const MARK_WORKER = "globalThis.memexE2eOldWorker = true";

export async function extensionWorkerEvaluate(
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

export async function isMarkedWorker(worker: CdpTargetInfo): Promise<boolean> {
  const isMarked = await extensionWorkerEvaluate(
    worker,
    "Boolean(globalThis.memexE2eOldWorker)",
    // A worker that stops during the call never answers.
    2_000,
  );
  return isMarked !== false;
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
  await stopWorker({ devToolsPort, workerUrl });
  await waitFor(
    "the extension service worker to stop",
    async () => {
      const current = await runningWorker();
      return current && (await isMarkedWorker(current)) ? null : true;
    },
    15_000,
  );
}
