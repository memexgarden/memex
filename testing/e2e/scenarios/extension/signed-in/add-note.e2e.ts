import { randomUUID } from "node:crypto";
import { expect } from "e2e";
import { test } from "../../../extension/fixtures.ts";
import { ExtensionSidebarPageObject } from "../../../page-objects/extension-sidebar-page-object.ts";

// A real public page the note is written on.
const PAGE_URL =
  "https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Status/204";

// Notes by the account with this text that reference the page.
const PAGE_NOTES_SQL = `
    select note.id
    from content_entities note
    join content_entities page
      on page.type = 'web' and page.metadata->>'url' = $3
    where note.type = 'annotation'
      and note.user_id = $1
      and note.metadata->>'text' = $2
      and note.metadata->'content'->'content' @> jsonb_build_array(
          jsonb_build_object(
              'type', 'memex-reference',
              'attrs', jsonb_build_object('contentId', page.id::text)))`;

test("a person writes a note on the page they are reading in the extension sidebar", async ({
  browser,
  extension,
  signedInExtension,
  extensionDb,
}) => {
  // What the person types; unique so the persisted check is this action's.
  const noteText = `Why does a 204 carry no body? ${randomUUID().slice(0, 8)}`;
  const params = [signedInExtension.id, noteText, PAGE_URL];
  expect(await extensionDb.query(PAGE_NOTES_SQL, params)).toHaveLength(0);

  await extension.openWebsite(browser, PAGE_URL);
  await browser.keyboard.press("Alt+n");
  const sidebar = new ExtensionSidebarPageObject(extension.inPage(browser));
  await expect(sidebar.noteEditor).toBeVisible();
  await sidebar.addNote(noteText);

  // Visible: the note is listed in the sidebar and the composer is empty again.
  await expect(sidebar.inPage.getByText(noteText)).toBeVisible();
  await expect(sidebar.noteEditor).toHaveText("");

  // Persisted: exactly one note with that text, attached to this page.
  // The sidebar shows the note at once and saves it, with the page, in the
  // background; it has no "saved" state to wait for. That save took 3.1–3.7 s
  // on a machine with load 155 and more than the default 5 s in a full run.
  await expect
    .poll(
      async () => (await extensionDb.query(PAGE_NOTES_SQL, params)).length,
      { timeout: 30_000 },
    )
    .toBe(1);
});

test("a note stays open on its own page when the site changes the address while the person writes", async ({
  browser,
  extension,
  signedInExtension,
  extensionDb,
}) => {
  const url = "https://en.wikipedia.org/wiki/Pollination";
  const note = `Bees do most of this ${randomUUID().slice(0, 8)}`;
  await extension.openWebsite(browser, url);
  await browser.keyboard.press("Alt+n");
  const sidebar = new ExtensionSidebarPageObject(extension.inPage(browser));
  await expect(sidebar.noteEditor).toBeVisible();
  await sidebar.noteEditor.pressSequentially(note);

  await browser.evaluate(() => {
    history.pushState(null, "", "/wiki/Pollination_syndrome");
    return null;
  });
  // The sidebar needs a moment to see the new address, and shows nothing.
  await new Promise((resolve) => setTimeout(resolve, 3_000));
  await expect(sidebar.noteEditor).toHaveText(note);
  await sidebar.saveNote.tap();

  await expect
    .poll(
      () =>
        extensionDb.query(
          `select page.metadata->>'url' as url
             from content_entities note
             join content_entities_relationships link on link.source_id = note.id
             join content_entities page on page.id = link.target_id
            where note.type = 'annotation' and note.user_id = $1
              and note.metadata->>'text' = $2 and page.type = 'web'`,
          [signedInExtension.id, note],
        ),
      { timeout: 60_000 },
    )
    .toEqual([{ url }]);
  await expect(sidebar.note(note)).toBeVisible();
});
