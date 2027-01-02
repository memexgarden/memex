import { missingPostElements } from "../../../page-objects/social-page-elements.ts";
import { expect } from "e2e";
import { test, siteCopies } from "../../../extension/fixtures.ts";

import { ExtensionSidebarPageObject } from "../../../page-objects/extension-sidebar-page-object.ts";

for (const [type, url] of Object.entries(siteCopies)) {
  test(
    "a person opens the sidebar on an offline " + type + " page",
    async ({ browser, extension, signedInExtension }) => {
      expect(signedInExtension.id).toBeTruthy();
      await extension.openWebsite(browser, url);
      await expect(await missingPostElements(browser, type)).toEqual([]);
      expect(await browser.title()).toContain("Window garden");
      await browser.keyboard.press("Alt+n");
      const sidebar = new ExtensionSidebarPageObject(extension.inPage(browser));
      await expect(sidebar.savePage).toBeVisible();
    },
  );
}
