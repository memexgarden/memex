import { expect } from "e2e";
import { test } from "../../../extension/fixtures.ts";
import { ExtensionSignInPageObject } from "../../../page-objects/extension-sign-in-page-object.ts";

// Every scenario of this folder shares one profile, so no request is accepted
// here. `fresh-install/second-server.e2e.ts` accepts one of two.
test("a signed-in extension keeps its server and account when the user denies two servers one by one", async ({
  browser,
  screen,
  extension,
  signedInExtension,
  secondServer,
  thirdServer,
}) => {
  const before = await extension.storedServers();
  expect(before.accounts[extension.namespace.serverOrigin]).toBe(
    signedInExtension.email,
  );
  const signIn = new ExtensionSignInPageObject(screen);
  const { email, password } = signedInExtension;
  await browser.goto(`${secondServer.origin}/auth`);
  await signIn.logInWithEmail(email, password);
  const request = await extension.activateConnectPrompt();
  const second = request.address(secondServer.origin);
  const third = request.address(thirdServer.origin);
  await expect.poll(() => second.isVisible()).toBe(true);
  await browser.newTab();
  await browser.goto(`${thirdServer.origin}/auth`);
  await signIn.logInWithEmail(email, password);
  await expect.poll(() => third.isVisible()).toBe(true);

  // The newest request is the last one, and the popup stays for the other one.
  await request.deny.last().click();
  await expect.poll(() => third.isVisible()).toBe(false);
  expect(await second.isVisible()).toBe(true);
  await expect(browser).toHaveURL(`${thirdServer.origin}/dashboard`, {
    timeout: 20_000,
  });
  await request.deny.click();
  await expect
    .poll(async () => (await extension.openTabUrls()).join())
    .not.toContain(extension.url("prompt.html"));

  // The website still offers the connection: the extension kept its server.
  await browser.goto(`${thirdServer.origin}/auth`);
  await expect(signIn.connectHeading).toBeVisible({ timeout: 20_000 });
  const stored = await extension.storedServers();
  expect(stored.active).toBe(before.active);
  expect(stored.versions).toEqual(before.versions);
  expect(stored.accounts).toEqual(before.accounts);
});
