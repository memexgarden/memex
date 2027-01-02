import { expect } from "e2e";
import { test } from "../../../extension/fixtures.ts";
import { ExtensionRibbonPageObject } from "../../../page-objects/extension-ribbon-page-object.ts";

test("a person hides Memex on the page for this session, and a reload brings it back", async ({
  browser,
  extension,
  signedInExtension,
}) => {
  expect(signedInExtension.id).toBeTruthy();
  const pageUrl =
    "https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Status/304";
  await extension.openWebsite(browser, pageUrl);
  const ribbon = new ExtensionRibbonPageObject(
    extension.inPage(browser),
    browser,
  );
  await ribbon.openWhenSettled();
  await ribbon.hideForSession.tap();

  // Hidden: neither the ribbon nor its corner trigger is on the page.
  await expect(ribbon.savePage).toBeHidden();
  await expect(ribbon.trigger).toBeHidden();

  // After a reload of the page the corner brings the trigger again.
  await extension.openWebsite(browser, pageUrl);
  await ribbon.reveal();
  await expect(ribbon.trigger).toBeVisible();
});
