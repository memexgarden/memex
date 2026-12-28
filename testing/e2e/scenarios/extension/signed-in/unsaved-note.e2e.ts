import { expect } from "e2e";
import { test } from "../../../extension/fixtures.ts";
import { ExtensionHostPageObject } from "../../../page-objects/extension-host-page-object.ts";
import { ExtensionSidebarPageObject } from "../../../page-objects/extension-sidebar-page-object.ts";

const STATUS_PAGES =
  "https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Status";

const NOTES_SQL = `
    select id
    from content_entities
    where type = 'annotation' and user_id = $1 and metadata->>'text' = $2`;

test("a note that could not be saved waits with 'Retry' on its own page, and other pages stay light", async ({
  browser,
  extension,
  signedInExtension,
  extensionDb,
}) => {
  const notedUrl = `${STATUS_PAGES}/506`;
  const otherUrl = `${STATUS_PAGES}/508`;
  const noteText = `Who negotiates the variant? ${crypto.randomUUID().slice(0, 8)}`;
  const savedNotes = async () =>
    (await extensionDb.query(NOTES_SQL, [signedInExtension.id, noteText]))
      .length;
  const notesOfThisPage = async () =>
    (await extension.unsavedNotePages()).filter((url) => url === notedUrl)
      .length;
  const host = new ExtensionHostPageObject(browser);
  const sidebar = new ExtensionSidebarPageObject(extension.inPage(browser));

  await extension.openWebsite(browser, notedUrl);
  await browser.keyboard.press("Alt+n");
  await expect(sidebar.noteEditor).toBeVisible();
  // The connection to the Memex server drops (prerequisite).
  const network = await extension.cutBackgroundNetwork();
  try {
    await sidebar.addNote(noteText);
    await expect(sidebar.retrySavingNote).toBeVisible();
  } finally {
    await network.restore();
  }
  expect(await notesOfThisPage()).toBe(1);

  await extension.openWebsite(browser, otherUrl);
  expect(await host.hasOnlyStandby()).toBe(true);

  await extension.openWebsite(browser, `${notedUrl}#specifications`);
  await expect
    .poll(() => host.hasOnlyInPageUi(), { timeout: 2_000 })
    .toBe(true);
  await browser.keyboard.press("Alt+n");
  await expect(sidebar.note(noteText)).toBeVisible();
  expect(await savedNotes()).toBe(0);
  await sidebar.retrySavingNote.tap();

  // The browser drops its copy only after the server has the note.
  await expect.poll(notesOfThisPage, { timeout: 30_000 }).toBe(0);
  expect(await savedNotes()).toBe(1);
  await expect(sidebar.retrySavingNote).toBeHidden();
});
