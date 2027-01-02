import { expect } from "e2e";
import { test } from "../../../extension/fixtures.ts";
import { ExtensionHostPageObject } from "../../../page-objects/extension-host-page-object.ts";
import { ExtensionRibbonPageObject } from "../../../page-objects/extension-ribbon-page-object.ts";
import { ExtensionStandbyPageObject } from "../../../page-objects/extension-standby-page-object.ts";

// Memex adds nothing to a page that nobody saved, and loads the in-page UI at
// the first use. The other scenarios of this folder also start
// from it: the first selection is in highlight-text, the first shortcut in
// save-page-by-hotkey and the in-app navigation in spa-navigation.
//
// No other scenario may use the pages of this file: they share the account, and
// a page that somebody saved or asked the AI about loads the in-page UI at once.

const STATUS_PAGES =
  "https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Status";

const SAVED_PAGES_SQL = `
    select ce.id
    from user_content_entities uce
    join content_entities ce on ce.id = uce.content_id
    where uce.user_id = $1 and ce.metadata->>'url' = $2
      and coalesce(ce.metadata->>'unsaved', 'false') <> 'true'`;

test("a page that nobody saved loads the in-page UI only when the person uses Memex", async ({
  browser,
  extension,
  signedInExtension,
  extensionDb,
}) => {
  const pageUrl = `${STATUS_PAGES}/302`;
  const params = [signedInExtension.id, pageUrl];
  expect(await extensionDb.query(SAVED_PAGES_SQL, params)).toHaveLength(0);
  await extension.openWebsite(browser, pageUrl);
  const host = new ExtensionHostPageObject(browser);
  const ribbon = new ExtensionRibbonPageObject(
    extension.inPage(browser),
    browser,
  );
  await browser.mouse.move(200, 200);
  await browser.mouse.move(600, 400);
  if (!(await host.isMemexAsleep())) {
    // A note that an earlier scenario left unsaved is one cause.
    const notes = await extension.unsavedNotePages();
    throw new Error(
      `The in-page UI loaded before its first use. Unsaved notes: ${JSON.stringify(notes)}`,
    );
  }

  // The UI loads while the pointer is still on its way to the button.
  await ribbon.approachCorner();
  await expect.poll(() => host.hasOnlyInPageUi()).toBe(true);
  await ribbon.openWhenSettled();
  await ribbon.savePage.tap();
  await expect(ribbon.saved).toBeVisible();
  await expect
    .poll(async () => (await extensionDb.query(SAVED_PAGES_SQL, params)).length)
    .toBe(1);

  // The saved page needs the UI at once: its button shows the saved status.
  await extension.openWebsite(browser, pageUrl);
  await expect.poll(() => host.hasOnlyInPageUi()).toBe(true);
});

test("a page shows nothing while Memex loads, and then the corner button under a pointer that stayed there", async ({
  browser,
  extension,
  signedInExtension,
  evidence,
}) => {
  expect(signedInExtension.id).toBeTruthy();
  const file = await extension.holdExtensionFile(
    browser,
    "content-script-ui.js",
  );
  const host = new ExtensionHostPageObject(browser);
  const ribbon = new ExtensionRibbonPageObject(
    extension.inPage(browser),
    browser,
  );
  try {
    await extension.openWebsite(browser, `${STATUS_PAGES}/103`);
    await ribbon.moveToCorner();
    expect(await host.isMemexAsleep()).toBe(true);
  } finally {
    file.release();
  }
  await expect
    .poll(async () => (await ribbon.triggerLook()) !== null)
    .toBe(true);
  await evidence.capture("button-resting", ribbon.trigger, { scale: 1 });
  await ribbon.trigger.hover();
  await expect(ribbon.savePage).toBeVisible();
});

for (const { way, page } of [
  { way: "Space", page: "510" },
  { way: "Enter", page: "500" },
  { way: "a press of a screen reader, without the focus", page: "206" },
]) {
  test(`a first Tab brings the unseen corner button, which opens the actions with ${way}`, async ({
    browser,
    extension,
    signedInExtension,
  }) => {
    expect(signedInExtension.id).toBeTruthy();
    const buttons = await extension.accessibleButtons(browser);
    const host = new ExtensionHostPageObject(browser);
    const ribbon = new ExtensionRibbonPageObject(
      extension.inPage(browser),
      browser,
    );
    try {
      await extension.openWebsite(browser, `${STATUS_PAGES}/${page}`);
      expect(await host.isMemexAsleep()).toBe(true);
      expect(await buttons.count("Open Memex actions")).toBe(0);

      await browser.keyboard.press("Tab");
      await expect.poll(() => buttons.count("Open Memex actions")).toBe(1);
      expect(await ribbon.triggerLook()).toBeNull();
      // The browser has the logo before anybody sees the button.
      await expect
        .poll(() => buttons.hasLoadedImage("Open Memex actions"))
        .toBe(true);
      if (way === "Space" || way === "Enter") {
        await ribbon.trigger.focus();
        expect(await host.focusedShadowControl()).toBe("Open Memex actions");
        await browser.keyboard.press(way);
      } else {
        await buttons.press("Open Memex actions");
      }
    } finally {
      buttons.close();
    }
    await expect(ribbon.savePage).toBeVisible();
  });
}

test("a first shortcut waits while Memex loads, and then saves the page once", async ({
  browser,
  extension,
  signedInExtension,
  extensionDb,
}) => {
  const pageUrl = `${STATUS_PAGES}/414`;
  const params = [signedInExtension.id, pageUrl];
  const file = await extension.holdExtensionFile(
    browser,
    "content-script-ui.js",
  );
  const host = new ExtensionHostPageObject(browser);
  try {
    await extension.openWebsite(browser, pageUrl);
    await browser.keyboard.press("Alt+s");
    expect(await host.isMemexAsleep()).toBe(true);
    expect(await extensionDb.query(SAVED_PAGES_SQL, params)).toHaveLength(0);
  } finally {
    file.release();
  }
  const ribbon = new ExtensionRibbonPageObject(
    extension.inPage(browser),
    browser,
  );
  await expect(ribbon.saved).toBeVisible();
  await expect
    .poll(async () => (await extensionDb.query(SAVED_PAGES_SQL, params)).length)
    .toBe(1);
});

test("a first shortcut whose UI fails to load saves the page after 'Try again', once", async ({
  browser,
  extension,
  signedInExtension,
  extensionDb,
  evidence,
}) => {
  const pageUrl = `${STATUS_PAGES}/504`;
  const params = [signedInExtension.id, pageUrl];
  expect(await extensionDb.query(SAVED_PAGES_SQL, params)).toHaveLength(0);

  const failure = await extension.failExtensionFile(
    browser,
    "content-script-ui.js",
  );
  const inPage = extension.inPage(browser);
  const standby = new ExtensionStandbyPageObject(inPage);
  try {
    await extension.openWebsite(browser, pageUrl);
    await browser.keyboard.press("Alt+s");
    await expect(standby.loadError).toBeVisible();
    await evidence.capture("notice-load-error", standby.notice, { scale: 1 });
  } finally {
    failure.restore();
  }
  expect(await extensionDb.query(SAVED_PAGES_SQL, params)).toHaveLength(0);

  // The pointer crosses the corner that loads the UI, and the button stays.
  await standby.tryAgain.tap();
  const ribbon = new ExtensionRibbonPageObject(inPage, browser);
  await expect(ribbon.saved).toBeVisible();
  await expect
    .poll(async () => (await extensionDb.query(SAVED_PAGES_SQL, params)).length)
    .toBe(1);
  await expect(standby.loadError).toBeHidden();
});

// Keep it last: the extension does not run again in this browser.
test("a first use after an update of Memex asks for a reload of the tab", async ({
  browser,
  extension,
  signedInExtension,
  evidence,
}) => {
  expect(signedInExtension.id).toBeTruthy();
  await extension.openWebsite(browser, `${STATUS_PAGES}/421`);
  const inPage = extension.inPage(browser);
  const standby = new ExtensionStandbyPageObject(inPage);
  await extension.unloadFromOpenTabs();

  await browser.keyboard.press("Alt+s");
  await expect(standby.outdated).toBeVisible();
  await expect(standby.reload).toBeVisible();
  await evidence.capture("notice-updated", standby.notice, { scale: 1 });
  await standby.close.tap();
  await expect(standby.outdated).toBeHidden();
  // The pointer moves on in the corner, where the notice was.
  const ribbon = new ExtensionRibbonPageObject(inPage, browser);
  await ribbon.moveToCorner();
  await expect(standby.outdated).toBeHidden();
  await expect
    .poll(() => new ExtensionHostPageObject(browser).isMemexAsleep())
    .toBe(true);
});
