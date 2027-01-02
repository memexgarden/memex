import type { Browser } from "@e2e-dev/web";
import { expect } from "e2e";
import { ExtensionSignInPageObject } from "../page-objects/extension-sign-in-page-object.ts";
import { withoutReload } from "./background-restart.ts";
import type { ExtensionTestUser } from "./fixture-types.ts";
import type { ExtensionHarness } from "./helpers.ts";
import type { SecondServer } from "./second-server.ts";

export interface SecondServerSetup {
  browser: Browser;
  extension: ExtensionHarness;
  secondServer: SecondServer;
  account: ExtensionTestUser;
}

/**
 * Makes the second server the active one, signed in as `account`
 * (prerequisite). It takes the way of a person: a sign-in on the website of
 * that server, and "Accept" in the window of the extension.
 * `fresh-install/second-server.e2e.ts` tests that way with the real reload.
 */
export async function signInAndAcceptSecondServer({
  browser,
  extension,
  secondServer,
  account,
}: SecondServerSetup): Promise<void> {
  const { origin } = secondServer;
  let linksBeforeRestart = secondServer.signInLinks;
  await withoutReload({
    browser,
    extension,
    change: async () => {
      await browser.goto(`${origin}/auth`);
      await new ExtensionSignInPageObject(
        browser.locator("body"),
      ).logInWithEmail(account.email, account.password);
      const prompt = await extension.activateConnectPrompt();
      await prompt.accept.click();
      await browser.waitForURL(`${origin}/dashboard`, { timeout: 30_000 });
      await waitForExtensionAccount({ extension, secondServer, account });
      await expect
        .poll(() => secondServer.signInLinks, { timeout: 15_000 })
        .toBeGreaterThan(linksBeforeRestart);
      linksBeforeRestart = secondServer.signInLinks;
    },
  });
  expect((await extension.storedServers()).active).toBe(origin);
  // The restarted worker records its sign-in link once on startup. Wait for it
  // so the next step of a scenario is not raced by that startup write.
  await expect
    .poll(() => secondServer.signInLinks, { timeout: 15_000 })
    .toBeGreaterThan(linksBeforeRestart);
}

async function waitForExtensionAccount({
  extension,
  secondServer: { origin },
  account,
}: Omit<SecondServerSetup, "browser">): Promise<void> {
  await expect
    .poll(async () => (await extension.storedServers()).accounts[origin], {
      timeout: 30_000,
    })
    .toBe(account.email);
}
