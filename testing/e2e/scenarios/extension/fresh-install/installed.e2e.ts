import { expect } from "e2e";
import { test } from "../../../extension/fixtures.ts";
import { ExtensionSignInPageObject } from "../../../page-objects/extension-sign-in-page-object.ts";

test("the installed extension runs its service worker and a signed-out person can sign in on the web", async ({
  browser,
  screen,
  extension,
}) => {
  await extension.serviceWorker();
  await extension.openAuth(browser);
  await expect(browser).toHaveURL(`${extension.namespace.serverOrigin}/auth`);
  const signIn = new ExtensionSignInPageObject(screen);
  await expect(signIn.heading).toBeVisible();
  await expect(signIn.continueWithEmail).toBeVisible();
  await expect(signIn.selfHosted).toBeVisible();
  expect((await extension.storedServers()).accounts).toEqual({});
});
