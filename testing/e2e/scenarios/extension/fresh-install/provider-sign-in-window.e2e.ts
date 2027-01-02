import { expect } from "e2e";
import {
  createExtensionTestAccount,
  test,
} from "../../../extension/fixtures.ts";
import {
  delaySignInLink,
  showLocalProviderPage,
} from "../../../extension/provider-sign-in-fixtures.ts";
import { ExtensionSignInPageObject } from "../../../page-objects/extension-sign-in-page-object.ts";
import { ProviderPageObject } from "../../../page-objects/provider-page-object.ts";
import { SignInPageObject } from "../../../page-objects/sign-in-page-object.ts";

test("a person signs the extension in on the web with a provider, also on a slow connection", async ({
  browser,
  screen,
  extension,
  evidence,
}) => {
  const { namespace } = extension;
  // The extension gets its session from the page, not from the sign-in link.
  await delaySignInLink(browser, 1_500);
  const account = await createExtensionTestAccount(namespace);
  // The header separates the page of the provider from the one before it.
  await showLocalProviderPage({
    browser,
    namespace,
    account,
    cutsOffOpener: true,
  });
  await extension.closeOnboardingTab();
  await extension.openAuth(browser);
  const signIn = new ExtensionSignInPageObject(screen);
  await expect(signIn.heading).toBeVisible();
  await evidence.capture("sign-in-with-provider", signIn.heading, {
    layout: true,
  });

  await signIn.signUpWithGoogle.tap();
  const provider = new ProviderPageObject(screen);
  await expect(provider.heading).toBeVisible();
  await provider.allow.tap();

  await expect(browser).toHaveURL(`${namespace.serverOrigin}/dashboard`, {
    timeout: 20_000,
  });
  await expect
    .poll(async () => (await extension.storedServers()).accounts, {
      timeout: 20_000,
    })
    .toEqual({ [namespace.serverOrigin]: account.email });
});

test("a person who leaves the page of the provider is not signed in, and can try again", async ({
  browser,
  screen,
  extension,
  extensionUser,
  evidence,
}) => {
  const { namespace } = extension;
  await showLocalProviderPage({ browser, namespace, account: extensionUser });
  await extension.openAuth(browser);
  const signIn = new ExtensionSignInPageObject(screen);
  await expect(signIn.heading).toBeVisible();
  await signIn.signUpWithGoogle.tap();
  const provider = new ProviderPageObject(screen);
  await expect(provider.heading).toBeVisible();

  await extension.openAuth(browser);

  await expect(signIn.heading).toBeVisible();
  await expect(signIn.error).toHaveCount(0);
  expect((await extension.storedServers()).accounts).toEqual({});
  await evidence.capture("back-from-provider", signIn.heading, {
    layout: true,
  });

  await signIn.signUpWithGoogle.tap();
  await expect(provider.heading).toBeVisible();
  await provider.allow.tap();
  await expect(browser).toHaveURL(`${namespace.serverOrigin}/dashboard`, {
    timeout: 20_000,
  });
  await expect
    .poll(async () => (await extension.storedServers()).accounts, {
      timeout: 20_000,
    })
    .toEqual({ [namespace.serverOrigin]: extensionUser.email });
});

test("a signed-in person who opens the address of the sign-in window in a tab reads that it can be closed", async ({
  app,
  browser,
  screen,
  extension,
  extensionUser,
  evidence,
}) => {
  const signIn = new SignInPageObject(app, screen);
  await signIn.goto();
  await signIn.openEmailLogIn();
  await signIn.signIn(extensionUser);
  await expect(browser).toHaveURL(
    `${extension.namespace.serverOrigin}/dashboard`,
    { timeout: 20_000 },
  );

  await app.open("/auth?mode=auth&requestId=opened-in-a-tab");

  const { signedInTab, signingIn } = new ProviderPageObject(screen);
  await expect(signedInTab).toBeVisible({ timeout: 20_000 });
  await expect(signingIn).toBeHidden();
  await evidence.capture("signed-in-tab", signedInTab, { layout: true });
});
