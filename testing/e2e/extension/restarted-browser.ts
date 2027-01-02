import type { Locator, Screen } from "e2e";
import {
  chromium,
  type Locator as PlaywrightLocator,
  type Page,
} from "playwright";
import { ExtensionSignInPageObject } from "../page-objects/extension-sign-in-page-object.ts";
import type { ConnectWindow } from "./background-restart.ts";
import { closeChromeForRestart, extensionChrome } from "./chrome-provider.ts";
import type { ExtensionTestUser } from "./fixture-types.ts";
import { ExtensionHarness } from "./helpers.ts";
import type { ExtensionNamespace } from "./namespace.ts";

type AdaptedLocator = Locator & { raw: PlaywrightLocator };

function adaptPlaywrightLocator(locator: PlaywrightLocator): AdaptedLocator {
  return {
    raw: locator,
    tap: () => locator.click(),
    fill: (value: string) => locator.fill(value),
    isVisible: () => locator.isVisible(),
  } as unknown as AdaptedLocator;
}

function adaptPlaywrightScreen(
  page: Page,
): Pick<Screen, "getByRole" | "getByLabel"> {
  return {
    getByRole: ((
      role: Parameters<Page["getByRole"]>[0],
      nameOrOptions?: string | { name?: string | RegExp; exact?: boolean },
    ) =>
      adaptPlaywrightLocator(
        typeof nameOrOptions === "string"
          ? page.getByRole(role, { name: nameOrOptions })
          : page.getByRole(role, nameOrOptions),
      )) as Screen["getByRole"],
    getByLabel: ((label: string | RegExp) =>
      adaptPlaywrightLocator(page.getByLabel(label))) as Screen["getByLabel"],
  };
}

/**
 * Drives the same profile after a full Chrome restart. The e2e engine owns
 * the original browser connection, so the scenario uses a separate connection
 * for its checks after the restart.
 */
export class RestartedBrowser {
  private constructor(
    readonly extension: ExtensionHarness,
    private readonly page: Page,
    readonly close: () => Promise<void>,
  ) {}

  /** Call it after `ExtensionHarness.waitForUnload()`. */
  static async start(namespace: ExtensionNamespace): Promise<RestartedBrowser> {
    const restarted: ExtensionNamespace = {
      ...namespace,
      profileMode: "shared",
      profileName: `${namespace.profileName}-restarted`,
    };
    await closeChromeForRestart(namespace);
    const chrome = extensionChrome(restarted);
    const run = {
      runId: restarted.profileName,
      targetName: "extension",
      env: process.env,
      signal: new AbortController().signal,
      log: () => {},
    };
    const lease = await chrome.acquire({ ...run, slot: 0, slots: 1 });
    const close = () => chrome.release(lease, run);
    try {
      const browser = await chromium.connectOverCDP(lease.cdpEndpoint);
      // The extension's own tabs can close themselves.
      const page = browser
        .contexts()[0]
        ?.pages()
        .find((tab) => tab.url() === "about:blank");
      if (!page) throw new Error("The restarted browser has no blank tab");
      return new RestartedBrowser(new ExtensionHarness(restarted), page, close);
    } catch (error) {
      await close();
      throw error;
    }
  }

  /**
   * Opens the real connect popup by requesting a connection from another
   * server's web `/auth` page (either already signed in or logging in).
   */
  async openConnectPromptFromAuth({
    origin,
    account,
  }: {
    origin: string;
    account: ExtensionTestUser;
  }): Promise<ConnectWindow["prompt"]> {
    await this.page.goto(`${origin}/auth`);
    const signIn = new ExtensionSignInPageObject(
      adaptPlaywrightScreen(this.page),
    );
    const connect = (signIn.connectExtension as AdaptedLocator).raw;
    const email = (signIn.continueWithEmail as AdaptedLocator).raw;
    await connect.or(email).waitFor({ timeout: 20_000 });
    if (await signIn.connectExtension.isVisible()) {
      await signIn.connectExtension.tap();
    } else {
      await signIn.logInWithEmail(account.email, account.password);
    }
    return this.extension.activateConnectPrompt();
  }
}
