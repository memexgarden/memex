import { expect } from "e2e";
import { deleteAccountOnAnotherDevice } from "../../../extension/deleted-account-fixtures.ts";
import {
  createExtensionTestAccount,
  test,
} from "../../../extension/fixtures.ts";
import { AppShellPageObject } from "../../../page-objects/app-shell-page-object.ts";
import { ExtensionSignInPageObject } from "../../../page-objects/extension-sign-in-page-object.ts";

const PAGE_URL =
  "https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Status/204";

// The email reaches extension storage before the dashboard finishes signing in.
test("a person who deleted the account on another device is signed out of the extension and can sign in to another account", async ({
  app,
  browser,
  screen,
  extension,
  evidence,
}) => {
  const { namespace } = extension;
  const deleted = await createExtensionTestAccount(namespace);
  const next = await createExtensionTestAccount(namespace);
  const accounts = async () => (await extension.storedServers()).accounts;
  await extension.openAuth(browser);
  const signIn = new ExtensionSignInPageObject(screen);
  await signIn.logInWithEmail(deleted.email, deleted.password);
  await browser.waitForURL(`${namespace.serverOrigin}/dashboard`);
  await expect(new AppShellPageObject(app, screen).searchField).toBeVisible({
    timeout: 20_000,
  });
  await expect
    .poll(accounts, { timeout: 20_000 })
    .toEqual({ [namespace.serverOrigin]: deleted.email });

  await deleteAccountOnAnotherDevice(namespace, deleted);
  // Not openWebsite: a signed-out person gets no Memex button to wait for.
  await browser.goto(PAGE_URL);

  await expect.poll(accounts, { timeout: 20_000 }).toEqual({});
  await extension.openAuth(browser);
  await expect(signIn.heading).toBeVisible();
  await evidence.capture("sign-in-after-deletion", signIn.heading, {
    layout: true,
  });
  await signIn.logInWithEmail(next.email, next.password);
  await expect
    .poll(accounts, { timeout: 20_000 })
    .toEqual({ [namespace.serverOrigin]: next.email });
});

test("a person who opens the sign-in page first after the deletion gets the form and connects the extension to another account", async ({
  app,
  browser,
  screen,
  extension,
}) => {
  const { namespace } = extension;
  const deleted = await createExtensionTestAccount(namespace);
  const next = await createExtensionTestAccount(namespace);
  const accounts = async () => (await extension.storedServers()).accounts;
  await extension.openAuth(browser);
  const signIn = new ExtensionSignInPageObject(screen);
  await signIn.logInWithEmail(deleted.email, deleted.password);
  await browser.waitForURL(`${namespace.serverOrigin}/dashboard`);
  await expect(new AppShellPageObject(app, screen).searchField).toBeVisible({
    timeout: 20_000,
  });
  await expect
    .poll(accounts, { timeout: 20_000 })
    .toEqual({ [namespace.serverOrigin]: deleted.email });

  await deleteAccountOnAnotherDevice(namespace, deleted);
  // Chrome stopped the idle background in the meantime (prerequisite). The
  // sign-in page starts it again, and it then checks the account it stored.
  await extension.stopServiceWorker();
  await extension.openAuth(browser);

  await expect(signIn.heading).toBeVisible();
  await expect(browser).toHaveURL(`${namespace.serverOrigin}/auth`);
  await expect.poll(accounts, { timeout: 20_000 }).toEqual({});
  await signIn.logInWithEmail(next.email, next.password);
  await expect(browser).toHaveURL(`${namespace.serverOrigin}/dashboard`, {
    timeout: 20_000,
  });
  await expect
    .poll(accounts, { timeout: 20_000 })
    .toEqual({ [namespace.serverOrigin]: next.email });
});
