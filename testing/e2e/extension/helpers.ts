import { randomUUID } from "node:crypto";
import type { Browser } from "@e2e-dev/web";
import {
  CdpConnection,
  cdpSend,
  closeTarget,
  listTargets,
  readDevToolsEndpoint,
  waitFor,
  type CdpTargetInfo,
  type DevToolsEndpoint,
} from "./cdp.ts";
import { AccessibleButtons } from "./accessible-buttons.ts";
import {
  changeBackgroundNetwork,
  type BackgroundNetworkChange,
} from "./background-network.ts";
import { ConnectWindow } from "./background-restart.ts";
import { ExtensionRibbonPageObject } from "../page-objects/extension-ribbon-page-object.ts";
import {
  IN_PAGE_HOSTS_SELECTOR,
  IN_PAGE_SURFACES_SELECTOR,
  waitForInPageUi,
  watchWakeStatus,
} from "./in-page-ui.ts";
import { MEMEX_EXTENSION_ID, type ExtensionNamespace } from "./namespace.ts";
import { readStoredServers, type StoredServers } from "./stored-servers.ts";
import { stopExtensionWorker } from "./worker-stop.ts";

/** What the extension's own small window asks: which server, or which access. */
export type PromptMode = "connect" | "permissions";

/**
 * What scenarios use to drive the installed extension like a person: its
 * pages, its in-page UI on a real website, and its service worker.
 */
export class ExtensionHarness {
  readonly id = MEMEX_EXTENSION_ID;
  readonly origin = `chrome-extension://${MEMEX_EXTENSION_ID}`;

  private connectWindow: ConnectWindow | undefined;

  constructor(readonly namespace: ExtensionNamespace) {}

  url(path: string): string {
    return `${this.origin}/${path.replace(/^\//, "")}`;
  }

  private async devToolsEndpoint(): Promise<DevToolsEndpoint> {
    const endpoint = await readDevToolsEndpoint(this.namespace.profileDir);
    if (!endpoint) {
      throw new Error(
        `No DevToolsActivePort in ${this.namespace.profileDir}: the extension browser is not running`,
      );
    }
    return endpoint;
  }

  private async devToolsPort(): Promise<number> {
    return (await this.devToolsEndpoint()).port;
  }

  /**
   * Waits until the extension's MV3 service worker is registered and
   * answers. Chrome stops an idle worker after about 30 s; any extension
   * event (opening one of its pages, a content-script message) wakes it, so
   * call this after such an action when a scenario needs the background.
   */
  async serviceWorker(timeoutMs = 30_000): Promise<CdpTargetInfo> {
    const port = await this.devToolsPort();
    const worker = await waitFor(
      "the extension service worker",
      async () =>
        (await listTargets(port)).find(
          (target) =>
            target.type === "service_worker" &&
            target.url === this.url("background.js"),
        ),
      timeoutMs,
    );
    // The target is listed before the worker's script context runs; on a
    // loaded machine the first evaluation can come back without a value.
    const answer = await waitFor(
      "the extension service worker to run its script",
      async () =>
        (
          await cdpSend<{ result: { value?: string } }>(
            worker.webSocketDebuggerUrl,
            "Runtime.evaluate",
            {
              expression: "chrome.runtime.id",
              returnByValue: true,
            },
          )
        ).result.value,
      timeoutMs,
    );
    if (answer !== this.id) {
      throw new Error(
        `The service worker answered ${answer}, expected ${this.id}`,
      );
    }
    return worker;
  }

  /** Count only reads observed in the extension worker, excluding fixture traffic. */
  async observePageReads() {
    const worker = await this.serviceWorker();
    const session = await CdpConnection.open(worker.webSocketDebuggerUrl);
    const counts = { status: 0, personal: 0, shared: 0 };
    session.onRequest((url) => {
      const path = new URL(url).pathname;
      if (path.endsWith("/rpc/get_personal_page_status")) counts.status++;
      if (path.endsWith("/rpc/get_current_user_page_annotations_grouped"))
        counts.personal++;
      if (path.endsWith("/rpc/get_social_page_annotations")) counts.shared++;
    });
    await session.send("Network.enable");
    return { counts, close: () => session.close() };
  }

  /**
   * Shows an extension page (`chrome-extension://<id>/<path>`) in the active
   * tab, as a person typing its address would. `browser.goto` refuses
   * non-http schemes, so the navigation goes over the tab's own DevTools
   * target; everything after it (screen queries, `expect`) works as usual.
   */
  async openPage(browser: Browser, path: string): Promise<void> {
    const url = this.url(path);
    const tab = await this.blankTab(browser);
    await cdpSend(tab.webSocketDebuggerUrl, "Page.navigate", { url });
    await browser.waitForURL(url);
  }

  /** Opens an extension page in a new tab without running script on it first. */
  async openNewPage(
    browser: Browser,
    path: string,
    options?: { beforeLoadScript?: string },
  ): Promise<{ close(): Promise<void> }> {
    const port = await this.devToolsPort();
    const before = new Set(
      (await listTargets(port)).map((target) => target.id),
    );
    const tab = await browser.newTab();
    const target = await waitFor(
      "the new tab",
      async () =>
        (await listTargets(port)).find(
          (candidate) => candidate.type === "page" && !before.has(candidate.id),
        ),
      10_000,
    );
    const url = this.url(path);
    const session = await CdpConnection.open(target.webSocketDebuggerUrl);
    try {
      if (options?.beforeLoadScript) {
        await session.send("Page.enable");
        await session.send("Page.addScriptToEvaluateOnNewDocument", {
          source: options.beforeLoadScript,
        });
      }
      await session.send("Page.navigate", { url });
    } finally {
      session.close();
    }
    await browser.waitForURL(url);
    return tab;
  }

  /**
   * Makes the active tab fail each read of one file of the extension, as a
   * broken install would (prerequisite for the failure cases). It lasts, also
   * over navigations of the tab, until `restore()`.
   */
  async failExtensionFile(
    browser: Browser,
    path: string,
  ): Promise<{ restore(): void }> {
    const { session, close } = await this.pauseExtensionFile(browser, path);
    session.onEvent<{ requestId: string }>(
      "Fetch.requestPaused",
      ({ requestId }) =>
        session.post("Fetch.failRequest", {
          requestId,
          errorReason: "Failed",
        }),
    );
    return { restore: close };
  }

  /**
   * Makes the active tab wait for one file of the extension, as a slow device
   * would (prerequisite for the loading states), until `release()`.
   */
  async holdExtensionFile(
    browser: Browser,
    path: string,
  ): Promise<{ release(): void }> {
    // Chrome answers the requests that wait when the connection closes.
    const { close } = await this.pauseExtensionFile(browser, path);
    return { release: close };
  }

  async pauseExtensionFile(browser: Browser, path: string) {
    const tab = await this.blankTab(browser);
    const session = await CdpConnection.open(tab.webSocketDebuggerUrl);
    await session.send("Fetch.enable", {
      patterns: [{ urlPattern: this.url(path) }],
    });
    return { session, close: () => session.close() };
  }

  /**
   * The buttons of the active tab as a screen reader finds them. It empties the
   * tab, and knows the images that load from then on, until `close()`.
   */
  async accessibleButtons(browser: Browser): Promise<AccessibleButtons> {
    const tab = await this.blankTab(browser);
    return AccessibleButtons.open(tab.webSocketDebuggerUrl);
  }

  /** Empties the active tab and finds its DevTools target by a unique title. */
  private async blankTab(browser: Browser): Promise<CdpTargetInfo> {
    await browser.goto("about:blank");
    const marker = `memex-e2e-tab-${randomUUID()}`;
    await browser.evaluate((title: string) => {
      document.title = title;
      return true;
    }, marker);
    const port = await this.devToolsPort();
    return waitFor(
      "the active tab",
      async () =>
        (await listTargets(port)).find(
          (target) => target.type === "page" && target.title === marker,
        ),
      10_000,
    );
  }

  /**
   * Stops the extension's MV3 service worker, as Chrome does to an idle
   * worker (prerequisite for "Memex keeps working after the worker stops").
   * Goes over a page target's DevTools session (`ServiceWorker.stopWorker`)
   * and waits until the worker is gone; the next extension event starts it again.
   */
  async stopServiceWorker(): Promise<void> {
    await stopExtensionWorker({
      devToolsPort: await this.devToolsPort(),
      workerUrl: this.url("background.js"),
    });
  }

  /** What the extension's storage keeps of its servers: evidence only, never a token. */
  async storedServers(): Promise<StoredServers> {
    return readStoredServers(await this.serviceWorker());
  }

  /** The pages of the notes that this browser keeps until they are saved: evidence only. */
  async unsavedNotePages(): Promise<string[]> {
    const worker = await this.serviceWorker();
    const { result } = await cdpSend<{ result: { value?: string[] } }>(
      worker.webSocketDebuggerUrl,
      "Runtime.evaluate",
      {
        expression: `(async (key) => {
          const { entries = [] } = (await chrome.storage.local.get(key))[key] ?? {};
          return entries.map(({ targetContentId, unsavedReferences }) =>
            unsavedReferences?.find(({ clientReferenceId, entity }) =>
              entity?.url && [clientReferenceId, entity.id].includes(targetContentId)
            )?.entity.url ??
              "no address, content " + targetContentId);
        })("memex-unsaved-annotation-saves-v1")`,
        awaitPromise: true,
        returnByValue: true,
      },
    );
    if (!result.value) {
      throw new Error("The extension storage did not answer");
    }
    return result.value;
  }

  /** For the extension's own reload: this browser does not load it again. */
  async waitForUnload(): Promise<void> {
    const port = await this.devToolsPort();
    await waitFor(
      "the extension to unload",
      async () =>
        (await listTargets(port)).some((target) =>
          target.url.startsWith(this.origin),
        )
          ? null
          : true,
      30_000,
    );
  }

  /**
   * Tells the extension that Chrome has an update of it (prerequisite: an
   * unpacked extension never gets one).
   */
  async announceExtensionUpdate(): Promise<void> {
    const worker = await this.serviceWorker();
    await cdpSend(worker.webSocketDebuggerUrl, "Runtime.evaluate", {
      expression:
        "chrome.runtime.onUpdateAvailable.dispatch({ version: '9999.1.1' })",
    });
  }

  /** Clears the cookies and storage of a website, as a person can in Chrome's settings. */
  async clearSiteData(browser: Browser, origin: string): Promise<void> {
    const tab = await this.blankTab(browser);
    await cdpSend(tab.webSocketDebuggerUrl, "Storage.clearDataForOrigin", {
      origin,
      storageTypes: "all",
    });
  }

  /**
   * Drops the storage of the web app and keeps its cookies, as a browser can
   * (prerequisite). No client of the web app runs on the page that it leaves
   * open, so nothing takes the sign-in over yet.
   */
  async dropWebSession(browser: Browser): Promise<void> {
    await browser.goto(`${this.namespace.serverOrigin}/version`);
    await browser.evaluate(() => {
      localStorage.clear();
      return true;
    });
  }

  async clickToolbarButton(browser: Browser): Promise<void> {
    const url = await browser.url();
    const { browserWebSocketUrl } = await this.devToolsEndpoint();
    const session = await CdpConnection.open(browserWebSocketUrl);
    try {
      const { targetInfos } = await session.send<{
        targetInfos: { targetId: string; url: string }[];
      }>("Target.getTargets", { filter: [{ type: "tab" }] });
      const tab = targetInfos.find((target) => target.url === url);
      if (!tab) {
        throw new Error(`No browser tab shows ${url}`);
      }
      const { targetId } = tab;
      // Chrome gives the click the active tab, which can be another one.
      await session.send("Target.activateTarget", { targetId });
      await session.send("Extensions.triggerAction", { id: this.id, targetId });
    } finally {
      session.close();
    }
  }

  /**
   * Cuts the extension background's network, as a lost connection would
   * (prerequisite for the offline cases; the action under test still goes
   * through the UI).
   */
  async cutBackgroundNetwork(): Promise<BackgroundNetworkChange> {
    return changeBackgroundNetwork(await this.serviceWorker(), {
      offline: true,
    });
  }

  /** Makes each request of the extension background wait, as a slow server would. */
  async slowBackgroundNetwork(
    latencyMs: number,
  ): Promise<BackgroundNetworkChange> {
    return changeBackgroundNetwork(await this.serviceWorker(), { latencyMs });
  }

  /**
   * Unloads the extension under the open tabs, as an update does
   * (prerequisite for the update notice). Chrome for Testing does not load it
   * again, so nothing of the extension runs until the next browser start.
   */
  async unloadFromOpenTabs(): Promise<void> {
    const { webSocketDebuggerUrl } = await this.serviceWorker();
    // The delay lets the worker answer before it ends.
    await cdpSend(webSocketDebuggerUrl, "Runtime.evaluate", {
      expression: "setTimeout(() => chrome.runtime.reload(), 100)",
    });
    const port = await this.devToolsPort();
    await waitFor(
      "the extension to unload",
      async () =>
        (await listTargets(port)).some(
          (target) => target.webSocketDebuggerUrl === webSocketDebuggerUrl,
        )
          ? null
          : true,
      15_000,
    );
  }

  /**
   * Tells the open tabs about an update, as the background does before an
   * update without access to the site (prerequisite for the update notice).
   * The extension keeps running.
   */
  async announceUpdateToOpenTabs(): Promise<void> {
    const worker = await this.serviceWorker();
    const { exceptionDetails } = await cdpSend<{ exceptionDetails?: unknown }>(
      worker.webSocketDebuggerUrl,
      "Runtime.evaluate",
      {
        expression: `
          chrome.tabs.query({ url: "https://*/*" }).then((tabs) =>
            Promise.all(tabs.map((tab) =>
              contentScriptRpcClient({ tabId: tab.id }).lifecycle.unload({
                newVersion: "4.0.999",
                canReinject: false,
              }))))`,
        awaitPromise: true,
        returnByValue: true,
      },
    );
    if (exceptionDetails) {
      throw new Error("The open tabs did not take the update message");
    }
  }

  /**
   * Makes Chrome refuse each window that the extension opens (prerequisite
   * for the failure case), until `restore()`.
   */
  async refuseNewWindows(): Promise<{ restore(): Promise<void> }> {
    const worker = await this.serviceWorker();
    const session = await CdpConnection.open(worker.webSocketDebuggerUrl);
    await session.send("Runtime.evaluate", {
      expression: `
        globalThis.memexE2eCreateWindow = chrome.windows.create;
        chrome.windows.create = async () => {
          throw new Error("Chrome refused the window");
        };`,
    });
    return {
      async restore() {
        await session.send("Runtime.evaluate", {
          expression: "chrome.windows.create = globalThis.memexE2eCreateWindow",
        });
        session.close();
      },
    };
  }

  /**
   * The addresses of every open tab of the browser, including tabs the
   * extension opened on its own (on install, after a sign-in), which the
   * engine's `browser.tabs()` lists only once it has seen them load.
   */
  async openTabUrls(): Promise<string[]> {
    const port = await this.devToolsPort();
    return (await listTargets(port))
      .filter((target) => target.type === "page")
      .map((target) => target.url);
  }

  /**
   * Closes the sign-in tab that the extension opens on install. It would tell
   * the extension about each sign-in on the web too. It can be closed already:
   * the browser starts with one blank tab only. Set the routes of a test first,
   * because a route fails on a tab that closes.
   */
  async closeOnboardingTab(): Promise<void> {
    const port = await this.devToolsPort();
    const url = `${this.namespace.serverOrigin}/auth?extensionOnboarding=1`;
    const tab = await waitFor(
      "the onboarding tab",
      async () => (await listTargets(port)).find((page) => page.url === url),
      5_000,
    ).catch(() => null);
    if (!tab) return;
    await closeTarget(port, tab.id);
    await waitFor(
      "the onboarding tab to close",
      async () => !(await this.openTabUrls()).includes(url) || null,
      5_000,
    );
  }

  /** Fails the server side of the extension sign-in handoff. */
  async failExtensionConnection(browser: Browser): Promise<void> {
    await browser.route("**/api/auth/extension-pairing/code", (route) =>
      route.abort(),
    );
  }

  /** Opens the web sign-in page of the namespace, which signs the extension in too. */
  async openAuth(browser: Browser): Promise<void> {
    await browser.goto(`${this.namespace.serverOrigin}/auth`);
  }

  /** Shows the extension's small window as a page in the active tab. */
  async openPrompt(
    browser: Browser,
    mode: PromptMode = "connect",
  ): Promise<void> {
    await this.openPage(browser, `prompt.html?mode=${mode}`);
  }

  /**
   * The window that the extension opens itself when a server asks to connect.
   * `screen` stays on the web page.
   */
  async activateConnectPrompt(): Promise<ConnectWindow["prompt"]> {
    await this.closeConnectPrompt();
    const { browserWebSocketUrl } = await this.devToolsEndpoint();
    const url = this.url("prompt.html?mode=connect");
    this.connectWindow = await ConnectWindow.find(browserWebSocketUrl, url);
    return this.connectWindow.prompt;
  }

  /** Closes the window of `activateConnectPrompt`, which denies what still waits. */
  async closeConnectPrompt(): Promise<void> {
    await this.connectWindow?.close();
    this.connectWindow = undefined;
  }

  /** Opens a real website and waits until a person can use Memex on it. */
  async openWebsite(browser: Browser, url: string): Promise<void> {
    const worker = await this.serviceWorker();
    const watch = await watchWakeStatus(worker.webSocketDebuggerUrl);
    try {
      await browser.goto(url);
      await waitForInPageUi(browser, url, watch, this.namespace.profileDir);
    } finally {
      watch.close();
    }
  }

  /**
   * The one way across the in-page UI boundary: a locator on the content
   * script's shadow host. Every query on it (`getByRole`, `getByLabel`,
   * `getByText`) runs inside the open shadow root, and never matches the
   * host page's own controls:
   *
   *     await extension.inPage(browser).getByRole('button', 'Save').tap()
   */
  inPage(browser: Browser) {
    return browser.locator(IN_PAGE_HOSTS_SELECTOR);
  }

  /** `inPage` with the toolbar for selected text that comes before the UI. */
  inPageWithFirstToolbar(browser: Browser) {
    return browser.locator(IN_PAGE_SURFACES_SELECTOR);
  }
}

export async function openRibbon(
  browser: Browser,
  extension: ExtensionHarness,
) {
  const ribbon = new ExtensionRibbonPageObject(
    extension.inPage(browser),
    browser,
  );
  await ribbon.openWhenSettled();
  return ribbon;
}
