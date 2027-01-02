import { expect } from "e2e";
import { test } from "../../../extension/fixtures.ts";
import { dropFirstProbeReply } from "../../../extension/provider-sign-in-fixtures.ts";
import { ExtensionSignInPageObject } from "../../../page-objects/extension-sign-in-page-object.ts";

test("when the extension does not answer at sign-in, Enter retries the connection", async ({
  browser,
  screen,
  extension,
  extensionUser,
  evidence,
}) => {
  const { serverOrigin } = extension.namespace;
  await extension.closeOnboardingTab();
  await dropFirstProbeReply(browser);
  await extension.openAuth(browser);
  const signIn = new ExtensionSignInPageObject(screen);
  expect((await extension.storedServers()).accounts).toEqual({});
  await signIn.logInWithEmail(extensionUser.email, extensionUser.password);

  await expect(signIn.connectHeading).toBeVisible({ timeout: 20_000 });
  await expect(signIn.error).toHaveText(
    "The Memex extension did not respond. Open chrome://extensions in a new tab. Turn Memex off and back on, then refresh this page.",
  );
  await expect(signIn.retryConnection).toBeFocused();
  await evidence.capture("extension-probe-retry", signIn.connectHeading, {
    layout: true,
  });

  await browser.keyboard.press("Enter");
  await expect(browser).toHaveURL(`${serverOrigin}/dashboard`, {
    timeout: 20_000,
  });
  await expect
    .poll(async () => (await extension.storedServers()).accounts, {
      timeout: 20_000,
    })
    .toEqual({ [serverOrigin]: extensionUser.email });
});
