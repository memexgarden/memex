import type { Browser } from "@e2e-dev/web";
import { setTimeout as sleep } from "node:timers/promises";
import {
  CdpConnection,
  listTargets,
  readDevToolsEndpoint,
  waitFor,
} from "./cdp.ts";
import type { ExtensionNamespace } from "./namespace.ts";

/** What one tab keeps in memory, in bytes, after a garbage collection. */
export interface TabMemory {
  /** JavaScript of the page and of the extension: they share one heap. */
  jsHeap: number;
  /** The elements, styles and other objects that Chrome keeps for them. */
  browserObjects: number;
  /** The tab's own memory, as Chrome's Task Manager shows it. */
  footprint: number;
  elements: number;
}

const HTML_HEADERS = [
  { name: "content-type", value: "text/html; charset=utf-8" },
];
const STABLE_BYTES = 30_000;

/**
 * One new tab in which every website answers with the same small page. So the
 * memory of the tab is that of Memex, and no website changes the numbers.
 */
export class MeasuredTab {
  private constructor(
    private readonly tab: { close(): Promise<void> },
    private readonly session: CdpConnection,
    private readonly browserSession: CdpConnection,
    private readonly title: string,
  ) {}

  static async open(
    browser: Browser,
    namespace: ExtensionNamespace,
    page: { title: string; body: string },
  ): Promise<MeasuredTab> {
    const endpoint = await readDevToolsEndpoint(namespace.profileDir);
    if (!endpoint) throw new Error("The extension browser is not running");
    const before = new Set(
      (await listTargets(endpoint.port)).map(({ id }) => id),
    );
    const tab = await browser.newTab();
    const target = await waitFor(
      "the new tab",
      async () =>
        (await listTargets(endpoint.port)).find(
          ({ id, type }) => type === "page" && !before.has(id),
        ),
      10_000,
    );
    const session = await CdpConnection.open(target.webSocketDebuggerUrl);
    const html = `<!doctype html><title>${page.title}</title>${page.body}`;
    session.onEvent<{ requestId: string; resourceType: string }>(
      "Fetch.requestPaused",
      ({ requestId, resourceType }) =>
        session.post(
          "Fetch.fulfillRequest",
          resourceType === "Document"
            ? {
                requestId,
                responseCode: 200,
                responseHeaders: HTML_HEADERS,
                body: Buffer.from(html).toString("base64"),
              }
            : { requestId, responseCode: 404 },
        ),
    );
    await session.send("Fetch.enable", {
      patterns: [{ urlPattern: "https://*" }],
    });
    await session.send("HeapProfiler.enable");
    return new MeasuredTab(
      tab,
      session,
      await CdpConnection.open(endpoint.browserWebSocketUrl),
      page.title,
    );
  }

  /** The same page without Memex: the extension does not run on this address. */
  async showWithoutMemex(body: string): Promise<void> {
    const html = `<!doctype html><title>${this.title}</title>${body}`;
    await this.session.send("Page.navigate", {
      url: `data:text/html;charset=utf-8,${encodeURIComponent(html)}`,
    });
  }

  private async readHeap() {
    await this.session.send("HeapProfiler.collectGarbage", {}, 30_000);
    return this.session.send<{
      usedSize: number;
      embedderHeapUsedSize?: number;
    }>("Runtime.getHeapUsage");
  }

  /** Waits until the tab loaded what the last action started, then measures. */
  async read(): Promise<TabMemory> {
    let heap = await this.readHeap();
    let stableReads = 0;
    const deadline = Date.now() + 20_000;
    while (stableReads < 3) {
      if (Date.now() > deadline) throw new Error("The memory does not settle");
      await sleep(400);
      const next = await this.readHeap();
      const isStable = Math.abs(next.usedSize - heap.usedSize) < STABLE_BYTES;
      stableReads = isStable ? stableReads + 1 : 0;
      heap = next;
    }
    const { nodes } = await this.session.send<{ nodes: number }>(
      "Memory.getDOMCounters",
    );
    return {
      jsHeap: heap.usedSize,
      browserObjects: heap.embedderHeapUsedSize ?? 0,
      footprint: await this.readFootprint(),
      elements: nodes,
    };
  }

  /** Chrome tells the memory of a process only in a trace. */
  private async readFootprint(): Promise<number> {
    interface TraceEvent {
      name: string;
      pid: number;
      args: {
        dumps?: { process_totals?: { private_footprint_bytes?: string } };
      };
    }
    const events: TraceEvent[] = [];
    const chrome = this.browserSession;
    let isRecording = true;
    chrome.onEvent<{ value: TraceEvent[] }>(
      "Tracing.dataCollected",
      ({ value }) => {
        if (isRecording) events.push(...value);
      },
    );
    const ended = new Promise<void>((resolve) =>
      chrome.onEvent("Tracing.tracingComplete", () => resolve()),
    );
    await chrome.send("Tracing.start", {
      transferMode: "ReportEvents",
      traceConfig: {
        includedCategories: [
          "blink.user_timing",
          "disabled-by-default-memory-infra",
        ],
        excludedCategories: ["*"],
        memoryDumpConfig: { triggers: [] },
      },
    });
    // The trace names no tabs. This mark tells which process the tab has.
    await this.session.send("Runtime.evaluate", {
      expression: `performance.mark(${JSON.stringify(this.title)}).name`,
    });
    await chrome.send(
      "Tracing.requestMemoryDump",
      { deterministic: true, levelOfDetail: "light" },
      30_000,
    );
    await chrome.send("Tracing.end");
    await ended;
    isRecording = false;
    const pid = events.find(({ name }) => name === this.title)?.pid;
    const bytes = events.find(
      (event) => event.pid === pid && event.args.dumps?.process_totals,
    )?.args.dumps?.process_totals?.private_footprint_bytes;
    if (!bytes) throw new Error(`No memory dump of the tab "${this.title}"`);
    return Number.parseInt(bytes, 16);
  }

  async close(): Promise<void> {
    this.session.close();
    this.browserSession.close();
    await this.tab.close();
  }
}

/** The JavaScript of the extension's background, in bytes. */
export async function readBackgroundHeap(
  webSocketDebuggerUrl: string,
): Promise<number> {
  const session = await CdpConnection.open(webSocketDebuggerUrl);
  try {
    await session.send("HeapProfiler.enable");
    await session.send("HeapProfiler.collectGarbage", {}, 30_000);
    const { usedSize } = await session.send<{ usedSize: number }>(
      "Runtime.getHeapUsage",
    );
    return usedSize;
  } finally {
    session.close();
  }
}
