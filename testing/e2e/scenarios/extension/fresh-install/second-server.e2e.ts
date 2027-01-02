import type { Browser } from "@e2e-dev/web";
import { expect, type Screen } from "e2e";
import {
  connectSecondServer,
  createExtensionTestAccount,
  test,
  type ExtensionTestUser,
} from "../../../extension/fixtures.ts";
import type { ExtensionHarness } from "../../../extension/helpers.ts";
import {
  capturePrompt,
  FAIL_CONNECT_PROMPT_LOAD,
} from "../../../extension/prompt-evidence.ts";
import { ExtensionConnectPromptPageObject } from "../../../page-objects/extension-connect-prompt-page-object.ts";
import { ExtensionSidebarPageObject } from "../../../page-objects/extension-sidebar-page-object.ts";
import { ExtensionSignInPageObject } from "../../../page-objects/extension-sign-in-page-object.ts";

const PAGE_URL =
  "https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Status/205";

interface Page {
  browser: Browser;
  screen: Screen;
  extension: ExtensionHarness;
}

/**
 * Signs in on the website of a server that the extension does not use now. It
 * asks to connect, and the window of the extension opens. That window also has
 * the list of connected servers.
 */
async function signInOnOtherServer(
  { browser, screen, extension }: Page,
  { origin, account }: { origin: string; account: ExtensionTestUser },
) {
  await browser.goto(`${origin}/auth`);
  const signIn = new ExtensionSignInPageObject(screen);
  await expect
    .poll(
      async () =>
        (await signIn.connectExtension.isVisible()) ||
        (await signIn.continueWithEmail.isVisible()),
      { timeout: 20_000 },
    )
    .toBe(true);
  if (await signIn.connectExtension.isVisible()) {
    await signIn.connectExtension.tap();
  } else {
    await signIn.logInWithEmail(account.email, account.password);
  }
  const prompt = await extension.activateConnectPrompt();
  await expect.poll(() => prompt.address(origin).isVisible()).toBe(true);
  return prompt;
}

/**
 * Stops the background worker, as Chrome does when it is idle. The next page
 * starts it again, and it then asks its server if both fit together.
 */
async function checkCompatibilityAgain(
  { browser, extension }: Page,
  { origin, warning }: { origin: string; warning: string | undefined },
): Promise<void> {
  await extension.stopServiceWorker();
  await browser.goto(PAGE_URL);
  await expect
    .poll(async () => (await extension.storedServers()).warnings[origin], {
      timeout: 30_000,
    })
    .toBe(warning);
}

test("a second server that the user accepts is the active one after a restart", async ({
  browser,
  screen,
  extension,
  secondServer,
  restartBrowser,
  evidence,
}) => {
  const { origin } = secondServer;
  const account = await createExtensionTestAccount(extension.namespace);
  await extension.openAuth(browser);
  const signIn = new ExtensionSignInPageObject(screen);

  await signIn.goToSelfHosted(origin);
  await browser.waitForURL(`${origin}/auth`);
  await signIn.logInWithEmail(account.email, account.password);

  const prompt = await extension.activateConnectPrompt();
  await expect.poll(() => prompt.requestHeading.isVisible()).toBe(true);
  await expect.poll(() => prompt.address(origin).isVisible()).toBe(true);
  await capturePrompt({
    browser,
    extension,
    evidence,
    prompt: "connect",
    capture: () =>
      evidence.capture(
        "connection-request",
        new ExtensionConnectPromptPageObject(screen).requestHeading,
        { layout: true },
      ),
  });
  // The request alone changes nothing.
  const before = await extension.storedServers();
  expect(before.active).toBe(extension.namespace.serverOrigin);
  expect(Object.keys(before.versions)).not.toContain(origin);
  await prompt.accept.click();

  await extension.waitForUnload();
  const restarted = await restartBrowser();
  const shown = await restarted.openConnectPromptFromAuth({
    origin: extension.namespace.serverOrigin,
    account,
  });
  await expect.poll(() => shown.server(origin).isVisible()).toBe(true);
  await expect
    .poll(() => shown.address(extension.namespace.serverOrigin).isVisible())
    .toBe(true);
  expect(await shown.address(origin).isVisible()).toBe(false);
  const stored = await restarted.extension.storedServers();
  expect(stored.active).toBe(origin);
  expect(stored.versions[origin]).toBe(secondServer.version);
  expect(stored.accounts[origin]).toBe(account.email);
});

test("a denied connection request does not switch the extension's server", async ({
  browser,
  screen,
  extension,
  secondServer,
  evidence,
}) => {
  const { origin } = secondServer;
  const account = await createExtensionTestAccount(extension.namespace);
  const page = { browser, screen, extension };
  const prompt = await signInOnOtherServer(page, { origin, account });
  await evidence.capture(
    "auth-waiting-for-extension",
    screen.getByText("Waiting for extension approval…"),
    { layout: true },
  );

  await prompt.deny.click();

  // The website goes on without the extension, and the popup closes itself.
  await expect(browser).toHaveURL(`${origin}/dashboard`, { timeout: 20_000 });
  await expect
    .poll(async () => (await extension.openTabUrls()).join())
    .not.toContain(extension.url("prompt.html"));
  // The website still offers the connection: the extension kept its server.
  await browser.goto(`${origin}/auth`);
  const signIn = new ExtensionSignInPageObject(screen);
  await expect(signIn.connectHeading).toBeVisible({ timeout: 20_000 });
  await signIn.connectExtension.tap();
  const deniedNotice = screen.getByText(
    "The request was denied in the extension, so it keeps its server.",
  );
  // Within 10 s the extension denies immediately; on a slow runner the
  // cooldown can lapse and reopen the prompt, so deny it if it opens.
  await expect
    .poll(
      async () => {
        if (await deniedNotice.isVisible()) return true;
        if (
          (await extension.openTabUrls()).some((url) =>
            url.startsWith(extension.url("prompt.html")),
          )
        ) {
          const reopened = await extension.activateConnectPrompt();
          await reopened.deny.click();
        }
        return deniedNotice.isVisible();
      },
      { timeout: 15_000 },
    )
    .toBe(true);
  await evidence.capture("connect-extension-card-denied", deniedNotice, {
    layout: true,
  });
  await capturePrompt({
    browser,
    extension,
    evidence,
    prompt: "connect",
    capture: () =>
      evidence.capture(
        "connected-servers-idle",
        new ExtensionConnectPromptPageObject(screen).heading,
        { layout: true },
      ),
  });
  await capturePrompt({
    browser,
    extension,
    evidence,
    prompt: "connect",
    beforeLoadScript: FAIL_CONNECT_PROMPT_LOAD,
    capture: () =>
      evidence.capture(
        "connect-prompt-load-error",
        new ExtensionConnectPromptPageObject(screen).error,
        { layout: true },
      ),
  });
  const stored = await extension.storedServers();
  expect(stored.active).toBe(extension.namespace.serverOrigin);
  expect(Object.keys(stored.versions)).not.toContain(origin);
  expect(Object.keys(stored.accounts)).not.toContain(origin);
});

test("a person who is signed in on a website already connects the extension to it from its sign-in page", async ({
  browser,
  screen,
  extension,
  secondServer,
  restartBrowser,
  evidence,
}) => {
  const { serverOrigin } = extension.namespace;
  const account = await createExtensionTestAccount(extension.namespace);
  const signIn = new ExtensionSignInPageObject(screen);
  // That tab would ask to connect too.
  await extension.closeOnboardingTab();
  await extension.openAuth(browser);
  await signIn.logInWithEmail(account.email, account.password);
  await expect(browser).toHaveURL(`${serverOrigin}/dashboard`, {
    timeout: 20_000,
  });
  await connectSecondServer({ browser, extension, secondServer, account });

  await extension.openAuth(browser);
  await expect(signIn.connectHeading).toBeVisible({ timeout: 20_000 });
  await evidence.capture("connect-extension-card", signIn.connectHeading, {
    layout: true,
  });
  await signIn.connectExtension.tap();
  const prompt = await extension.activateConnectPrompt();
  await expect.poll(() => prompt.address(serverOrigin).isVisible()).toBe(true);
  await evidence.capture(
    "connect-extension-card-waiting",
    screen.getByText(
      "Connecting the extension. If it opens a window, accept the request there.",
    ),
    { layout: true },
  );
  // The click alone changes nothing.
  expect((await extension.storedServers()).active).toBe(secondServer.origin);
  await prompt.accept.click();

  await expect(browser).toHaveURL(`${serverOrigin}/dashboard`, {
    timeout: 20_000,
  });
  await extension.waitForUnload();
  const restarted = await restartBrowser();
  const shown = await restarted.openConnectPromptFromAuth({
    origin: secondServer.origin,
    account,
  });
  await expect.poll(() => shown.server(serverOrigin).isVisible()).toBe(true);
  await expect
    .poll(() => shown.address(secondServer.origin).isVisible())
    .toBe(true);
  expect(await shown.address(serverOrigin).isVisible()).toBe(false);
  const stored = await restarted.extension.storedServers();
  expect(stored.active).toBe(serverOrigin);
  expect(stored.accounts[serverOrigin]).toBe(account.email);
});

test("two servers ask at the same time, and the user denies one and accepts the other", async ({
  browser,
  screen,
  extension,
  secondServer,
  thirdServer,
  restartBrowser,
  evidence,
}) => {
  const account = await createExtensionTestAccount(extension.namespace);
  const signIn = new ExtensionSignInPageObject(screen);
  await browser.goto(`${secondServer.origin}/auth`);
  await signIn.logInWithEmail(account.email, account.password);
  const prompt = await extension.activateConnectPrompt();
  const second = prompt.address(secondServer.origin);
  const third = prompt.address(thirdServer.origin);
  await expect.poll(() => second.isVisible()).toBe(true);
  // The first page keeps waiting while the second server asks too.
  await browser.newTab();
  await browser.goto(`${thirdServer.origin}/auth`);
  await signIn.logInWithEmail(account.email, account.password);
  await expect.poll(() => third.isVisible()).toBe(true);
  expect(await second.isVisible()).toBe(true);
  await capturePrompt({
    browser,
    extension,
    evidence,
    prompt: "connect",
    capture: () =>
      evidence.capture(
        "connection-requests-multiple",
        new ExtensionConnectPromptPageObject(screen).requestHeading,
        { layout: true },
      ),
  });

  // The newest request is the last one.
  await prompt.deny.last().click();
  await expect.poll(() => third.isVisible()).toBe(false);
  expect(await second.isVisible()).toBe(true);
  await prompt.accept.click();

  await extension.waitForUnload();
  const restarted = await restartBrowser();
  const shown = await restarted.openConnectPromptFromAuth({
    origin: extension.namespace.serverOrigin,
    account,
  });
  await expect
    .poll(() => shown.server(secondServer.origin).isVisible())
    .toBe(true);
  expect(await shown.server(thirdServer.origin).isVisible()).toBe(false);
  const stored = await restarted.extension.storedServers();
  expect(stored.active).toBe(secondServer.origin);
  expect(stored.accounts[secondServer.origin]).toBe(account.email);
  expect(Object.keys(stored.versions)).not.toContain(thirdServer.origin);
  expect(Object.keys(stored.accounts)).not.toContain(thirdServer.origin);
});

test("the sidebar sends an admin of a server that is too old to its admin settings until the server is updated", async ({
  browser,
  screen,
  extension,
  secondServer,
  evidence,
}) => {
  const page = { browser, screen, extension };
  const account = await connectSecondServer({
    browser,
    extension,
    secondServer,
  });
  secondServer.compatibility = "server_update_required";
  const { origin } = secondServer;
  const { serverOrigin } = extension.namespace;
  const warning = "Update the server first.";
  await checkCompatibilityAgain(page, { origin, warning });
  const blockedPrompt = await signInOnOtherServer(page, {
    origin: serverOrigin,
    account,
  });
  expect(await blockedPrompt.error.textContent()).toBe(warning);
  await blockedPrompt.deny.click();
  await expect(browser).toHaveURL(`${serverOrigin}/dashboard`, {
    timeout: 20_000,
  });
  const sidebar = new ExtensionSidebarPageObject(extension.inPage(browser));
  const notice = sidebar.serverUpdateNotice;
  await extension.openWebsite(browser, PAGE_URL);
  await browser.keyboard.press("Alt+n");
  await expect(notice).toBeVisible({ timeout: 20_000 });
  await evidence.capture("server-update-notice", notice, { layout: true });

  await sidebar.updateServer.tap();

  await expect
    .poll(async () => (await extension.openTabUrls()).join(" "), {
      timeout: 15_000,
    })
    .toContain(`${secondServer.origin}/dashboard?settings=admin`);

  // The admin updates the server on that page (prerequisite).
  secondServer.compatibility = "compatible";
  await checkCompatibilityAgain(page, { origin, warning: undefined });
  const recoveredPrompt = await signInOnOtherServer(page, {
    origin: serverOrigin,
    account,
  });
  expect(await recoveredPrompt.error.isVisible()).toBe(false);
  await recoveredPrompt.deny.click();
  await expect
    .poll(async () => (await extension.openTabUrls()).join())
    .not.toContain(extension.url("prompt.html"));
  await extension.openWebsite(browser, PAGE_URL);
  await browser.keyboard.press("Alt+n");
  await expect(sidebar.noteEditor).toBeVisible({ timeout: 20_000 });
  await expect(notice).toBeHidden();
});

test("an extension that is too old for its server installs the update that Chrome offers", async ({
  browser,
  screen,
  extension,
  secondServer,
  restartBrowser,
  evidence,
}) => {
  const page = { browser, screen, extension };
  const { origin } = secondServer;
  const { serverOrigin } = extension.namespace;
  const account = await connectSecondServer({
    browser,
    extension,
    secondServer,
  });
  secondServer.compatibility = "extension_update_required";
  const warning = "Update the extension first.";
  await checkCompatibilityAgain(page, { origin, warning });
  await expect
    .poll(async () => (await extension.storedServers()).hasBlockedUpdate)
    .toBe(true);
  const prompt = await signInOnOtherServer(page, {
    origin: serverOrigin,
    account,
  });
  expect(await prompt.error.textContent()).toBe(warning);
  await capturePrompt({
    browser,
    extension,
    evidence,
    prompt: "connect",
    capture: () =>
      evidence.capture(
        "connected-servers-blocked",
        new ExtensionConnectPromptPageObject(screen).error,
        { layout: true },
      ),
  });
  await prompt.deny.click();
  await expect(browser).toHaveURL(`${serverOrigin}/dashboard`, {
    timeout: 20_000,
  });

  // A check after the restart must not clear the stored flag.
  secondServer.compatibility = "down";
  await extension.announceExtensionUpdate();

  await extension.waitForUnload();
  const restarted = await restartBrowser();
  const stored = await restarted.extension.storedServers();
  expect(stored.active).toBe(secondServer.origin);
  expect(stored.hasBlockedUpdate).toBe(false);
});

test("a server that the user removes and its session stay away after a restart", async ({
  browser,
  screen,
  extension,
  secondServer,
  restartBrowser,
  evidence,
}) => {
  const { origin } = secondServer;
  const account = await connectSecondServer({
    browser,
    extension,
    secondServer,
  });
  expect((await extension.storedServers()).accounts[origin]).toBe(
    account.email,
  );
  const prompt = await signInOnOtherServer(
    { browser, screen, extension },
    { origin: extension.namespace.serverOrigin, account },
  );
  expect(await prompt.server(origin).isVisible()).toBe(true);
  await capturePrompt({
    browser,
    extension,
    evidence,
    prompt: "connect",
    capture: () =>
      evidence.capture(
        "connected-servers",
        new ExtensionConnectPromptPageObject(screen).heading,
        { layout: true },
      ),
  });

  await prompt.last.remove.click();

  await extension.waitForUnload();
  const restarted = await restartBrowser();
  const shown = await restarted.openConnectPromptFromAuth({
    origin,
    account,
  });
  await expect
    .poll(() => shown.server(extension.namespace.serverOrigin).isVisible())
    .toBe(true);
  expect(await shown.server(origin).isVisible()).toBe(false);
  const stored = await restarted.extension.storedServers();
  expect(stored.active).toBe(extension.namespace.serverOrigin);
  expect(Object.keys(stored.versions)).not.toContain(origin);
  expect(Object.keys(stored.accounts)).not.toContain(origin);
});
