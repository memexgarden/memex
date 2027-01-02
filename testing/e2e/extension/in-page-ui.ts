import type { Browser } from "@e2e-dev/web";
import {
  CdpConnection,
  cdpSend,
  listTargets,
  readDevToolsEndpoint,
  waitFor,
} from "./cdp.ts";
import { MEMEX_EXTENSION_ID } from "./namespace.ts";

/**
 * The elements with an open shadow root that hold Memex on a website. A page
 * that nobody saved has none of them until the person uses Memex: then the
 * in-page UI (sidebar, tooltip, ribbon) or, when that cannot load, a notice.
 */
export const IN_PAGE_UI_HOST_SELECTOR = "#memex-in-page-ui-host";
export const IN_PAGE_NOTICE_HOST_SELECTOR = "#memex-in-page-standby-host";
export const FIRST_TOOLBAR_HOST_SELECTOR =
  "#memex-in-page-standby-toolbar-host";
export const IN_PAGE_HOSTS_SELECTOR = `:is(${IN_PAGE_UI_HOST_SELECTOR}, ${IN_PAGE_NOTICE_HOST_SELECTOR})`;

/** All of them, with the toolbar for selected text that loads before the UI. */
export const IN_PAGE_SURFACES_SELECTOR = `:is(${IN_PAGE_UI_HOST_SELECTOR}, ${IN_PAGE_NOTICE_HOST_SELECTOR}, ${FIRST_TOOLBAR_HOST_SELECTOR})`;

/**
 * The corner trigger of the loaded UI. A readiness signal, not a control to
 * use: hovering it swaps it for the action ribbon.
 */
const IN_PAGE_UI_READY_SELECTOR = `${IN_PAGE_UI_HOST_SELECTOR} [aria-label="Open Memex actions"]`;

/**
 * Calls the extension's own `lifecycle.checkLoaded` RPC on the tab matching
 * `url` through the service worker, without mutating background code or state.
 */
const CHECK_TAB_LOADED = `(async (url) => {
  const rpc = globalThis.contentScriptRpcClient;
  if (typeof rpc !== "function") return false;
  const tabs = await chrome.tabs.query({});
  const tab = tabs.find((entry) => entry.url === url && typeof entry.id === "number");
  if (!tab?.id) return false;
  try {
    const answer = await rpc({ tabId: tab.id }).lifecycle.checkLoaded();
    return answer?.status === "loaded";
  } catch {
    return false;
  }
})`;

/** Read-only check of whether any extension auth session exists in storage. */
const HAS_AUTH_SESSION = `(async () => {
  const items = await chrome.storage.local.get(null);
  return Object.keys(items).some(
    (key) =>
      key.startsWith("memex-auth:") ||
      key === "memex-auth-current-user-cache-v1",
  );
})()`;

type WakeLookupState = "idle" | "pending" | "needs-ui" | "asleep" | "failed";

export interface WakeStatusWatch {
  /**
   * Latest observed `/rpc/get_personal_page_status` state correlated to `url`:
   * `"pending"` while in flight, `"needs-ui"` when a 2xx response shows the
   * page is saved or has notes, `"asleep"` when a 2xx response shows an unsaved
   * page with zero notes, `"failed"` when the HTTP status is 4xx/5xx or the
   * request/body failed, and `"idle"` when no matching lookup was seen.
   */
  statusFor(url: string): WakeLookupState;
  close(): void;
}

interface RequestTarget {
  externalId?: string;
  normalizedUrl?: string;
}

function canonicalPageUrl(url: string): string {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
    const pathname = parsed.pathname.replace(/\/+$/, "");
    const params = new URLSearchParams(parsed.search);
    params.sort();
    const query = params.toString();
    return `${host}${pathname}${query ? `?${query}` : ""}`;
  } catch {
    return url
      .replace(/^https?:\/\/(www\.)?/i, "")
      .replace(/#.*$/, "")
      .replace(/\/+$/, "");
  }
}

function parseStatusRequestTarget(postData?: string): RequestTarget {
  if (!postData) return {};
  try {
    const body = JSON.parse(postData) as {
      p_external_id?: string;
      p_normalized_url?: string;
    };
    return {
      externalId: body.p_external_id,
      normalizedUrl: body.p_normalized_url,
    };
  } catch {
    return {};
  }
}

function matchesUrl(target: RequestTarget, url: string): boolean {
  if (!target.normalizedUrl) return false;
  return canonicalPageUrl(target.normalizedUrl) === canonicalPageUrl(url);
}

/**
 * Passively observes `/rpc/get_personal_page_status` traffic on the extension
 * service worker via read-only CDP `Network` events (matching `observePageReads`
 * in `helpers.ts`). Never alters extension behavior or sends extra requests.
 */
export async function watchWakeStatus(
  workerWsUrl: string,
): Promise<WakeStatusWatch> {
  const session = await CdpConnection.open(workerWsUrl);
  const pending = new Map<string, RequestTarget>();
  const responseStatus = new Map<string, number>();
  const settled: Array<{
    target: RequestTarget;
    state: "needs-ui" | "asleep" | "failed";
  }> = [];

  session.onEvent<{
    requestId: string;
    request?: { url?: string; postData?: string };
  }>("Network.requestWillBeSent", ({ requestId, request }) => {
    if (!request?.url) return;
    try {
      if (
        new URL(request.url).pathname.endsWith("/rpc/get_personal_page_status")
      ) {
        pending.set(requestId, parseStatusRequestTarget(request.postData));
      }
    } catch {
      // Ignore non-URL schemes.
    }
  });
  session.onEvent<{ requestId: string; response?: { status?: number } }>(
    "Network.responseReceived",
    ({ requestId, response }) => {
      if (!pending.has(requestId)) return;
      if (typeof response?.status === "number") {
        responseStatus.set(requestId, response.status);
      }
    },
  );
  session.onEvent<{ requestId: string }>(
    "Network.loadingFinished",
    ({ requestId }) => {
      const target = pending.get(requestId);
      if (!target) return;
      const status = responseStatus.get(requestId);
      responseStatus.delete(requestId);
      if (status != null && status >= 400) {
        pending.delete(requestId);
        settled.push({ target, state: "failed" });
        return;
      }
      void session
        .send<{ body?: string; base64Encoded?: boolean }>(
          "Network.getResponseBody",
          { requestId },
        )
        .then(({ body, base64Encoded }) => {
          if (!body) {
            settled.push({ target, state: "failed" });
            return;
          }
          const text = base64Encoded
            ? Buffer.from(body, "base64").toString("utf8")
            : body;
          const parsed = JSON.parse(text) as
            | { page?: unknown; note_count?: number }
            | { page?: unknown; note_count?: number }[];
          const rows = Array.isArray(parsed) ? parsed : [parsed];
          const needsUi = rows.some(
            (row) => row?.page != null || (row?.note_count ?? 0) > 0,
          );
          settled.push({ target, state: needsUi ? "needs-ui" : "asleep" });
        })
        .catch(() => {
          settled.push({ target, state: "failed" });
        })
        .finally(() => {
          pending.delete(requestId);
        });
    },
  );
  session.onEvent<{ requestId: string }>(
    "Network.loadingFailed",
    ({ requestId }) => {
      const target = pending.get(requestId);
      if (!target) return;
      pending.delete(requestId);
      responseStatus.delete(requestId);
      settled.push({ target, state: "failed" });
    },
  );
  await session.send("Network.enable");

  return {
    statusFor(url: string): WakeLookupState {
      for (const target of pending.values()) {
        if (matchesUrl(target, url)) return "pending";
      }
      for (let i = settled.length - 1; i >= 0; i -= 1) {
        if (matchesUrl(settled[i].target, url)) return settled[i].state;
      }
      return "idle";
    },
    close: () => session.close(),
  };
}

async function readWorkerState(
  url: string,
  profileDir: string,
): Promise<{
  isLoaded: boolean;
  hasAuthSession: boolean;
}> {
  const endpoint = await readDevToolsEndpoint(profileDir);
  if (!endpoint) throw new Error("The extension browser is not running");
  const worker = (await listTargets(endpoint.port)).find(
    ({ type, url: targetUrl }) =>
      type === "service_worker" &&
      targetUrl === `chrome-extension://${MEMEX_EXTENSION_ID}/background.js`,
  );
  if (!worker) return { isLoaded: false, hasAuthSession: false };
  const [loaded, auth] = await Promise.all([
    cdpSend<{ result: { value?: boolean } }>(
      worker.webSocketDebuggerUrl,
      "Runtime.evaluate",
      {
        expression: `${CHECK_TAB_LOADED}(${JSON.stringify(url)})`,
        awaitPromise: true,
        returnByValue: true,
      },
    ),
    cdpSend<{ result: { value?: boolean } }>(
      worker.webSocketDebuggerUrl,
      "Runtime.evaluate",
      {
        expression: HAS_AUTH_SESSION,
        awaitPromise: true,
        returnByValue: true,
      },
    ),
  ]);
  return {
    isLoaded: loaded.result.value === true,
    hasAuthSession: auth.result.value === true,
  };
}

/**
 * Waits until a person can use Memex on the page using observable conditions
 * only: the mounted UI host/trigger where UI starts with the page, or the
 * content script's `lifecycle.checkLoaded` RPC plus the page-correlated
 * `/rpc/get_personal_page_status` lookup (or signed-out storage state).
 */
export async function waitForInPageUi(
  browser: Browser,
  url: string,
  watch: WakeStatusWatch,
  profileDir: string,
): Promise<void> {
  const trigger = browser.locator(IN_PAGE_UI_READY_SELECTOR);
  const uiHost = browser.locator(IN_PAGE_UI_HOST_SELECTOR);
  await waitFor(
    `Memex to be ready on ${url}`,
    async () => {
      if ((await trigger.count()) > 0) return true;
      const currentUrl = await browser.evaluate(() => window.location.href);
      const status = watch.statusFor(currentUrl);
      if (status === "pending") return null;
      if (status === "needs-ui") {
        return (await uiHost.count()) > 0 ? true : null;
      }
      if ((await uiHost.count()) > 0) return true;
      const { isLoaded, hasAuthSession } = await readWorkerState(
        currentUrl,
        profileDir,
      );
      if (!isLoaded) return null;
      if (status === "asleep" || status === "failed" || !hasAuthSession) {
        return true;
      }
      return null;
    },
    30_000,
    100,
  );
}
