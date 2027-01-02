import type { Browser } from "@e2e-dev/web";
import { chromium, type Locator } from "playwright";
import { ExtensionConnectPromptPageObject } from "../page-objects/extension-connect-prompt-page-object.ts";
import { readDevToolsEndpoint, waitFor } from "./cdp.ts";
import type { ExtensionHarness } from "./helpers.ts";
import {
  extensionWorkerEvaluate,
  isMarkedWorker,
  MARK_WORKER,
  stopWorker,
} from "./worker-stop.ts";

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
  // The reload would close this window too.
  await extension.closeConnectPrompt();
  const endpoint = await readDevToolsEndpoint(extension.namespace.profileDir);
  if (!endpoint) throw new Error("The extension browser is not running");
  await stopWorker({
    devToolsPort: endpoint.port,
    workerUrl: extension.url("background.js"),
  });
  // This page starts the worker again.
  await extension.openPrompt(browser, "connect");
  await waitFor(
    "a new extension service worker",
    async () =>
      (await isMarkedWorker(await extension.serviceWorker())) ? null : true,
    30_000,
  );
}

/**
 * The window that the extension opens itself for a connection request. The
 * engine lists only the tabs that a page opened, so a second DevTools
 * connection to the browser of the test drives this window.
 */
export class ConnectWindow {
  private constructor(
    readonly prompt: ExtensionConnectPromptPageObject<Locator>,
    readonly close: () => Promise<void>,
  ) {}

  static async find(
    browserWebSocketUrl: string,
    url: string,
  ): Promise<ConnectWindow> {
    const connection = await chromium.connectOverCDP(browserWebSocketUrl);
    try {
      const page = await waitFor(
        "the connection window of the extension",
        async () =>
          connection
            .contexts()
            .flatMap((context) => context.pages())
            .find((candidate) => candidate.url() === url),
        20_000,
      );
      const prompt = new ExtensionConnectPromptPageObject<Locator>(page);
      await prompt.heading.waitFor();
      return new ConnectWindow(prompt, async () => {
        // An answer, or a reload of the extension, can close it first.
        if (!page.isClosed()) await page.close().catch(() => {});
        await connection.close();
      });
    } catch (error) {
      await connection.close();
      throw error;
    }
  }
}
