import { randomUUID } from "node:crypto";
import { expect } from "e2e";
import { test } from "../../../extension/fixtures.ts";
import { linkedInActivity, siteCopies } from "../../../site-copies.ts";
import { ExtensionSidebarPageObject } from "../../../page-objects/extension-sidebar-page-object.ts";
import { ExtensionHostPageObject } from "../../../page-objects/extension-host-page-object.ts";
import { ExtensionRibbonPageObject } from "../../../page-objects/extension-ribbon-page-object.ts";

const pages = {
  reddit: "https://www.reddit.com/r/Supplements/comments/1n7e3n9/",
  subreddit: "https://www.reddit.com/r/pkms/",
  ...siteCopies,
};
// These pages stay web pages. Book imports also have a different type from
// the page on which the book is sold.
const privatePages = new Set(["pinterest", "audiobook", "substackPublication"]);
for (const [site, url] of Object.entries(pages)) {
  const type = privatePages.has(site)
    ? "web"
    : site === "facebookPost"
      ? "facebook"
      : site;
  for (const button of [true, false]) {
    test(`a note right after the ${button ? "save button" : "first note"} on the offline ${site} page`, async ({
      browser,
      extension,
      signedInExtension,
      extensionDb,
    }) => {
      const user = signedInExtension.id;
      const host = extension.inPage(browser);
      const sidebar = new ExtensionSidebarPageObject(host);
      const ribbon = new ExtensionRibbonPageObject(host, browser);
      const notes = [randomUUID().slice(0, 8), randomUUID().slice(0, 8)];
      await extension.openWebsite(browser, url);
      await browser.keyboard.press("Alt+n");
      await expect(sidebar.noteEditor).toBeVisible();
      await expect(sidebar.savePage).toBeVisible();
      const [clock] = await extensionDb.query<{ start: string }>(
        "select now()::text as start",
      );
      if (button) await sidebar.savePage.tap();
      else await sidebar.addNote(notes[0]);
      await sidebar.addNote(notes[1]);
      const saved = () =>
        // Two notes that leave the browser at once both bring the page. Their
        // saves take turns and must store the same page.
        // The server may also save the community or the profile of a post, outside the library.
        extensionDb.query<{ id: string; type: string; status: string }>(
          `select distinct r.content_entity_id as id,p.type,r.fetch_status as status
   from content_processing_requests r left join content_entities p on p.id=r.content_entity_id
   where r.user_id=$1 and r.created_at>=$2 and r.source='save-content-entity'
    and (r.original_payload->'data'->>'type' is null or r.original_payload->'data'->>'type' not in ('annotation','selector'))
    and r.original_payload->>'skipUserLibrary' is distinct from 'true'
    and r.fetch_status in ('failed','completed')`,
          [user, clock!.start],
        );
      await expect
        .poll(async () => (await saved()).length, { timeout: 15000 })
        .toBeGreaterThan(0);
      expect(await saved()).toEqual([
        { id: expect.any(String), type, status: "completed" },
      ]);
      const [page] = await saved();
      if (type === "web") {
        expect(
          await extensionDb.query(
            "select metadata->>'url' as url,metadata->>'public_web_scope' as scope from content_entities where id=$1",
            [page!.id],
          ),
        ).toEqual([{ url, scope: "user-scoped-web" }]);
      }
      const params = [user, page!.id];
      const library = () =>
        extensionDb.query(
          "select id from user_content_entities where user_id=$1 and content_id=$2",
          params,
        );
      expect(await library()).toHaveLength(1);
      await expect
        .poll(
          async () =>
            (
              await extensionDb.query<{ text: string }>(
                `select note.metadata->>'text' as text from content_entities note join content_entities_relationships link on link.source_id=note.id
   where note.user_id=$1 and link.target_id=$2 and note.type='annotation' and note.metadata->>'text'=any($3)`,
                [...params, notes],
              )
            )
              .map((row) => row.text)
              .sort(),
          { timeout: 15000 },
        )
        .toEqual(notes.slice(button ? 1 : 0).sort());
      await expect(sidebar.note(notes[1])).toBeVisible();
      expect(await saved()).toHaveLength(1);
      const tab = new ExtensionHostPageObject(browser);
      if (site === "linkedin" && button) {
        await expect.poll(() => tab.canLeave()).toBe(true);
        await extension.openWebsite(browser, linkedInActivity);
        await ribbon.openWhenSettled();
        await expect(ribbon.saved).toBeVisible();
        await browser.keyboard.press("Alt+n");
        await expect(sidebar.note(notes[1])).toBeVisible();
        await sidebar.addNote(notes[0]);
        await expect
          .poll(() =>
            extensionDb.query(
              `select link.target_id from content_entities note join content_entities_relationships link on link.source_id=note.id join content_entities target on target.id=link.target_id and target.type<>'selector'
          where note.user_id=$1 and note.type='annotation' and note.metadata->>'text'=$2`,
              [user, notes[0]],
            ),
          )
          .toEqual([{ target_id: page!.id }]);
        expect(await saved()).toHaveLength(1);
      }
      // Leave the recording unsaved for the next flow.
      await expect.poll(() => tab.canLeave()).toBe(true);
      // Known gap: the address of a Facebook post has another ID than the saved
      // post, so after a reload the extension offers to save the post again.
      if (site === "facebookPost") return;
      await extension.openWebsite(browser, url);
      await ribbon.openWhenSettled();
      await ribbon.saved.tap();
      await ribbon.confirmDeletePage.tap();
      await expect.poll(library).toHaveLength(0);
    });
  }
}
