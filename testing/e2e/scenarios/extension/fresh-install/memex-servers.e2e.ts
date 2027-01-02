import { expect } from "e2e";
import {
  createExtensionTestAccount,
  test,
} from "../../../extension/fixtures.ts";
import { ExtensionSignInPageObject } from "../../../page-objects/extension-sign-in-page-object.ts";

test("the popup lists the extension's own server as the active one, which nobody can remove", async ({
  browser,
  screen,
  extension,
  secondServer,
}) => {
  const { serverOrigin } = extension.namespace;
  const account = await createExtensionTestAccount(extension.namespace);
  // The popup opens when another server asks to connect.
  await browser.goto(`${secondServer.origin}/auth`);
  await new ExtensionSignInPageObject(screen).logInWithEmail(
    account.email,
    account.password,
  );
  const prompt = await extension.activateConnectPrompt();
  await expect
    .poll(() => prompt.address(secondServer.origin).isVisible())
    .toBe(true);
  expect(await prompt.server(serverOrigin).isVisible()).toBe(true);
  // Only a server that is not active has "Use".
  expect(await prompt.use.count()).toBe(0);
  expect(await prompt.remove.count()).toBe(0);

  await prompt.deny.click();

  await expect(browser).toHaveURL(`${secondServer.origin}/dashboard`, {
    timeout: 20_000,
  });
  const stored = await extension.storedServers();
  expect(stored.active).toBe(serverOrigin);
  expect(Object.keys(stored.versions)).toEqual([serverOrigin]);
});

for (const { what, address, refusal, state } of [
  {
    what: "is not a web address",
    address: "not a server address",
    refusal: "Enter a valid address, for example memex.example.com.",
    state: "self-hosted-address-invalid",
  },
  {
    what: "has no HTTPS",
    address: "http://memex.example.com",
    refusal: "The address of a Memex server must start with https://.",
    state: "self-hosted-address-without-https",
  },
]) {
  test(`a self-hosted server address that ${what} is refused on the sign-in page`, async ({
    browser,
    screen,
    extension,
    evidence,
  }) => {
    await extension.openAuth(browser);
    const signIn = new ExtensionSignInPageObject(screen);
    if (state === "self-hosted-address-invalid") {
      await evidence.capture("self-hosted-footer-closed", signIn.selfHosted, {
        layout: true,
      });
    }
    await signIn.selfHosted.tap();
    await expect(signIn.continueToServer).toBeDisabled();
    if (state === "self-hosted-address-invalid") {
      await evidence.capture(
        "self-hosted-form-open",
        signIn.selfHostedAddress,
        {
          layout: true,
        },
      );
    }
    await signIn.selfHostedAddress.fill(address);
    await signIn.continueToServer.tap();

    await expect(screen.getByText(refusal)).toBeVisible();
    await expect(signIn.selfHostedAddress).toHaveValue(address);
    await expect(browser).toHaveURL(`${extension.namespace.serverOrigin}/auth`);
    await evidence.capture(state, signIn.selfHostedAddress, { layout: true });
  });
}

for (const { what, status } of [
  { what: "answers with HTTP 401", status: 401 },
  { what: "answers with HTTP 403", status: 403 },
  { what: "cannot be reached", status: null },
]) {
  test(`a self-hosted server that ${what} does not get into the extension`, async ({
    browser,
    screen,
    extension,
    refusingServer,
  }) => {
    if (status) refusingServer.status = status;
    // Nothing listens on port 5999 (outside every namespace's port block).
    const address = status
      ? `http://${refusingServer.host}`
      : "http://localhost:5999";
    await extension.openAuth(browser);
    await new ExtensionSignInPageObject(screen).goToSelfHosted(address);
    // Chrome shows the answer of the server, or its own error page.
    await expect
      .poll(() => extension.openTabUrls(), { timeout: 15_000 })
      .toContain(`${address}/auth`);

    const { serverOrigin } = extension.namespace;
    expect((await extension.openTabUrls()).join()).not.toContain(
      extension.url("prompt.html"),
    );
    const stored = await extension.storedServers();
    expect(stored.active).toBe(serverOrigin);
    expect(Object.keys(stored.versions)).toEqual([serverOrigin]);
  });
}
