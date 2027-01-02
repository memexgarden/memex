import type { Browser, WebApp } from "@e2e-dev/web";
import { expect, type Screen } from "e2e";
import {
  createExtensionTestAccount,
  test,
} from "../../../extension/fixtures.ts";
import type { ExtensionHarness } from "../../../extension/helpers.ts";
import {
  createLibraryView,
  enableViewSharing,
} from "../../../extension/page-status-fixtures.ts";
import { ExtensionSidebarPageObject } from "../../../page-objects/extension-sidebar-page-object.ts";
import { ExtensionSignInPageObject } from "../../../page-objects/extension-sign-in-page-object.ts";
import { FilterSidebarPageObject } from "../../../page-objects/filter-sidebar-page-object.ts";
import { SecondTabPageObject } from "../../../page-objects/second-tab-page-object.ts";
import { ShareDisplayNameGatePageObject } from "../../../page-objects/share-display-name-gate-page-object.ts";
import { ViewShareDialogPageObject } from "../../../page-objects/view-share-dialog-page-object.ts";

const PAGE_URL =
  "https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Status/204";
const VIEW_TITLE = "Bread reading";
const DRAFT_NAME = "Ada Baker";
const SECOND_NAME = "Second Tester";
// The request that starts a link between an X account and the signed-in account.
const X_LINK = "**/api/v1/auth/user/identities/authorize?**";

/** The name form of a first account in the sidebar, on a page of a website. */
async function openNameForm({
  app,
  browser,
  screen,
  extension,
}: {
  app: WebApp;
  browser: Browser;
  screen: Screen;
  extension: ExtensionHarness;
}) {
  const { namespace } = extension;
  // An account without a name gets the form before its first shared link.
  const [first, secondAccount] = await Promise.all([
    createExtensionTestAccount(namespace, ""),
    createExtensionTestAccount(namespace, SECOND_NAME),
  ]);
  const second = { ...secondAccount, name: SECOND_NAME };
  await Promise.all([
    enableViewSharing(namespace, first),
    createLibraryView(namespace, first, VIEW_TITLE),
  ]);
  await extension.openAuth(browser);
  await new ExtensionSignInPageObject(screen).logInWithEmail(
    first.email,
    first.password,
  );
  await browser.waitForURL(`${namespace.serverOrigin}/dashboard`);
  // The dashboard can open before the extension has the account.
  await expect
    .poll(
      async () =>
        (await extension.storedServers()).accounts[namespace.serverOrigin],
      { timeout: 20_000 },
    )
    .toBe(first.email);
  await extension.openWebsite(browser, PAGE_URL);
  await browser.keyboard.press("Alt+n");
  const inPage = extension.inPage(browser);
  await new ExtensionSidebarPageObject(inPage).myLibrary.tap();
  await new FilterSidebarPageObject(app, inPage).openFilters();
  const sharing = new ViewShareDialogPageObject(app, inPage);
  const form = new ShareDisplayNameGatePageObject(app, inPage);
  await sharing.openShareDialog(VIEW_TITLE);
  await sharing.createLinkButton.click();
  await expect(form.dialog).toBeVisible();
  const [websiteTab] = browser.tabs();
  return { first, second, inPage, sharing, form, websiteTab: websiteTab! };
}

test("the sidebar closes the name form of a shared view after another account signs in", async ({
  app,
  browser,
  screen,
  extension,
  evidence,
}) => {
  const { namespace } = extension;
  const { second, inPage, sharing, form, websiteTab } = await openNameForm({
    app,
    browser,
    screen,
    extension,
  });
  await form.displayNameField.fill(DRAFT_NAME);
  await evidence.capture("form-of-first-account");

  // The sign-in page gives its new account to the extension, because the
  // extension uses this server. The open page stays as it is.
  await new SecondTabPageObject(app, browser, screen).switchAccount(second);
  await expect
    .poll(
      async () =>
        (await extension.storedServers()).accounts[namespace.serverOrigin],
      { timeout: 30_000 },
    )
    .toBe(second.email);
  await websiteTab.activate();

  await evidence.capture("sidebar-after-account-change");
  await expect(form.dialog).toBeHidden();
  await expect(sharing.dialogHeading(VIEW_TITLE)).toBeHidden();
  await expect(inPage.getByText(VIEW_TITLE)).toBeHidden();
});

test("the sidebar links X to no other account that the web app has", async ({
  app,
  browser,
  screen,
  extension,
  evidence,
}) => {
  const { first, second, form, websiteTab } = await openNameForm({
    app,
    browser,
    screen,
    extension,
  });
  await form.openSocialLinks();
  let links = 0;
  await browser.route(X_LINK, (route) => {
    links += 1;
    return route.abort();
  });

  // The extension keeps its account when its connection fails and the person
  // continues in the web app. A log-out would end the session of both.
  await extension.failExtensionConnection(browser);
  await browser.newTab();
  await extension.clearSiteData(browser, extension.namespace.serverOrigin);
  await extension.openAuth(browser);
  const signIn = new ExtensionSignInPageObject(screen);
  await signIn.logInWithEmail(second.email, second.password);
  await expect(signIn.connectHeading).toBeVisible({ timeout: 20_000 });
  await evidence.capture(
    "connect-extension-card-error",
    signIn.connectHeading,
    { layout: true },
  );
  await signIn.continueToDashboard.tap();
  await browser.waitForURL(`${extension.namespace.serverOrigin}/dashboard`);
  await websiteTab.activate();
  await expect(form.dialog).toBeVisible();
  const window = await browser.waitForPopup(() =>
    form.verifyXHandleButton.tap(),
  );

  // The window of the web app closes without a link.
  await expect
    .poll(() => links > 0 || window.isClosed(), { timeout: 30_000 })
    .toBe(true);
  expect(links).toBe(0);
  await websiteTab.activate();
  await expect(
    form.message("X account linking window was closed"),
  ).toBeVisible();
  expect((await extension.storedServers()).accounts).toEqual({
    [extension.namespace.serverOrigin]: first.email,
  });
});
