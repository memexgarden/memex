import { randomUUID } from "node:crypto";
import { expect } from "e2e";
import { test } from "../../../extension/fixtures.ts";
import { ExtensionHostPageObject } from "../../../page-objects/extension-host-page-object.ts";
import { ExtensionRibbonPageObject } from "../../../page-objects/extension-ribbon-page-object.ts";
import { ExtensionSidebarPageObject } from "../../../page-objects/extension-sidebar-page-object.ts";

// Each pair uses two pages so neither flow starts with the other's saved page.
for (const [type, prefix, buttonPage, notePage] of [
  [
    "twitter",
    "https://x.com/i/status/",
    "2089989746827407822",
    "2033205282717741395",
  ],
  ["youtube", "https://www.youtube.com/watch?v=", "jM-b5-uD6jU", "B1WP3jgavbA"],
  [
    "youtubeShorts",
    "https://www.youtube.com/shorts/",
    "qO_k1cFiMBM",
    "1Ja_fqUehHA",
  ],
] as const) {
  for (const button of [true, false]) {
    test(`a note immediately after the ${button ? "save button" : "first note"} on ${type}`, async ({
      browser,
      extension,
      signedInExtension,
      extensionDb,
    }) => {
      const externalId = button ? buttonPage : notePage;
      const args = [signedInExtension.id, type, externalId];
      const pages = () =>
        extensionDb.query<{ id: string }>(
          `select page.id from content_entities page join user_content_entities library on library.content_id=page.id where library.user_id=$1 and page.type=$2 and page.external_id=$3`,
          args,
        );
      expect(await pages()).toHaveLength(0);
      await extension.openWebsite(browser, prefix + externalId);
      const host = extension.inPage(browser);
      const sidebar = new ExtensionSidebarPageObject(host);
      await browser.keyboard.press("Alt+n");
      await expect(sidebar.noteEditor).toBeVisible();
      const notes = [randomUUID().slice(0, 8), randomUUID().slice(0, 8)];
      if (button) await sidebar.savePage.tap();
      else await sidebar.addNote(notes[0]);
      await sidebar.addNote(notes[1]);
      await expect
        .poll(async () => (await pages()).length, { timeout: 60000 })
        .toBe(1);
      const [page] = await pages();
      const params = [signedInExtension.id, page!.id];
      await expect
        .poll(
          async () =>
            (
              await extensionDb.query<{ text: string }>(
                `select note.metadata->>'text' as text from content_entities note join content_entities_relationships link on link.source_id=note.id where note.type='annotation' and note.user_id=$1 and link.target_id=$2`,
                params,
              )
            )
              .map((row) => row.text)
              .sort(),
          { timeout: 30000 },
        )
        .toEqual(notes.slice(button ? 1 : 0).sort());
      await expect(sidebar.note(notes[1])).toBeVisible();
      await expect(sidebar.retrySavingNote).toBeHidden();
      expect(
        await extensionDb.query(
          "select id from content_processing_requests where user_id=$1 and content_entity_id=$2 and source='save-content-entity' and fetch_status='completed'",
          params,
        ),
      ).toHaveLength(1);

      // Later scenarios of this account start with these pages unsaved.
      const tab = new ExtensionHostPageObject(browser);
      await expect.poll(() => tab.canLeave()).toBe(true);
      await extension.openWebsite(browser, prefix + externalId);
      const ribbon = new ExtensionRibbonPageObject(host, browser);
      await ribbon.openWhenSettled();
      await ribbon.saved.tap();
      await ribbon.confirmDeletePage.tap();
      await expect.poll(pages).toHaveLength(0);
    });
  }
}
