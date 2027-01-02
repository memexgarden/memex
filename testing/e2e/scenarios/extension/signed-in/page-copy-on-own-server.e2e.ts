import { randomUUID } from "node:crypto";
import type { Browser } from "@e2e-dev/web";
import { expect } from "e2e";
import {
  createExtensionTestAccount,
  savePageWithBrowserCopyAsAccount,
  test,
} from "../../../extension/fixtures.ts";
import { ExtensionSidebarPageObject } from "../../../page-objects/extension-sidebar-page-object.ts";

// The extension suite runs against a self-hosted instance. It follows the same
// rule as the hosted one: the server reads the page itself, and all accounts
// share that copy. A page that it cannot confirm is a private copy.
//
// Real public pages, each used by no other scenario (the profile account is
// shared across the run).
const TWO_ACCOUNTS_URL = "https://en.wikipedia.org/wiki/Bread";
const SHARED_NOTES_URL = "https://en.wikipedia.org/wiki/Fern";
const PRIVATE_NOTES_URL = "https://en.wikipedia.org/wiki/Seed";
const PRIVATE_SAVE_URL = "https://en.wikipedia.org/wiki/Algae";

interface SavedPage extends Record<string, unknown> {
  id: string;
  owner: string | null;
  scope: string | null;
}

const SAVED_PAGE_SQL = `
    select ce.id,
           ce.user_id as owner,
           ce.metadata->>'public_web_scope' as scope
    from user_content_entities uce
    join content_entities ce on ce.id = uce.content_id
    where uce.user_id = $1 and ce.metadata->>'url' = $2`;

const PAGE_NOTES_SQL = `
    select note.metadata->>'text' as text
    from content_entities note
    join content_entities_relationships link on link.source_id = note.id
    where note.type = 'annotation' and note.user_id = $1 and link.target_id = $2
    order by note.created_at`;

test("two accounts that save the same public page from the extension share one copy", async ({
  browser,
  extension,
  signedInExtension,
  extensionDb,
}) => {
  // Prerequisite: another account on the instance already saved this page.
  const peer = await createExtensionTestAccount(extension.namespace);
  const peerPageId = await savePageWithBrowserCopyAsAccount(
    extension.namespace,
    peer,
    { url: TWO_ACCOUNTS_URL },
  );
  const savedPages = () =>
    extensionDb.query<SavedPage>(SAVED_PAGE_SQL, [
      signedInExtension.id,
      TWO_ACCOUNTS_URL,
    ]);
  expect(await savedPages()).toHaveLength(0);

  await extension.openWebsite(browser, TWO_ACCOUNTS_URL);
  await browser.keyboard.press("Alt+n");
  const sidebar = new ExtensionSidebarPageObject(extension.inPage(browser));
  await sidebar.savePage.tap();
  await expect(sidebar.deleteSavedPage).toBeVisible();

  await expect
    .poll(async () => (await savedPages()).length, { timeout: 60_000 })
    .toBe(1);
  const [page] = await savedPages();
  expect(page!.id).toBe(peerPageId);
  expect(page!.scope).toBe("shared-public-web");
  expect(page!.owner).toBeNull();
});

/** The page shows this person a text that the server does not get. */
const showTextForMembers = (browser: Browser) =>
  browser.evaluate(() => {
    const paragraphs = Array.from({ length: 20 }, (_, row) => {
      const paragraph = document.createElement("p");
      const words = Array.from({ length: 40 }, (_, i) => `member${row}x${i}`);
      paragraph.textContent = `${words.join(" ")}.`;
      return paragraph;
    });
    document.querySelector("#mw-content-text")!.replaceChildren(...paragraphs);
    return null;
  });

for (const { copy, url, scope } of [
  { copy: "shared", url: SHARED_NOTES_URL, scope: "shared-public-web" },
  { copy: "private", url: PRIVATE_NOTES_URL, scope: "user-scoped-web" },
]) {
  test(`a person writes two notes on a new page that the server keeps as a ${copy} copy`, async ({
    browser,
    extension,
    signedInExtension,
    extensionDb,
  }) => {
    const savedPages = () =>
      extensionDb.query<SavedPage>(SAVED_PAGE_SQL, [signedInExtension.id, url]);
    expect(await savedPages()).toHaveLength(0);
    const suffix = randomUUID().slice(0, 8);
    const first = `First note ${suffix}`;
    const second = `Second note ${suffix}`;

    await extension.openWebsite(browser, url);
    if (copy === "private") await showTextForMembers(browser);
    await browser.keyboard.press("Alt+n");
    const sidebar = new ExtensionSidebarPageObject(extension.inPage(browser));
    await expect(sidebar.noteEditor).toBeVisible();
    await sidebar.addNote(first);
    await expect(sidebar.note(first)).toBeVisible();
    // The person types on while the first save gives the page another ID.
    await sidebar.noteEditor.pressSequentially(second);
    await expect
      .poll(async () => (await savedPages()).length, { timeout: 60_000 })
      .toBe(1);
    const [page] = await savedPages();
    expect(page!.scope).toBe(scope);
    const notes = async () =>
      (
        await extensionDb.query<{ text: string }>(PAGE_NOTES_SQL, [
          signedInExtension.id,
          page!.id,
        ])
      ).map(({ text }) => text);
    await expect.poll(notes, { timeout: 30_000 }).toEqual([first]);
    // The sidebar learns the ID after the server has the note, and shows nothing.
    await new Promise((resolve) => setTimeout(resolve, 3_000));
    await expect(sidebar.note(first)).toBeVisible();
    await expect(sidebar.noteEditor).toHaveText(second);

    await sidebar.saveNote.tap();

    await expect.poll(notes, { timeout: 30_000 }).toEqual([first, second]);
    await expect(sidebar.note(first)).toBeVisible();
    await expect(sidebar.note(second)).toBeVisible();
    await expect(sidebar.retrySavingNote).toBeHidden();
  });
}

test("a person writes a note in the open notes after the page is saved as a private copy", async ({
  browser,
  extension,
  signedInExtension,
  extensionDb,
}) => {
  const note = `Note on a saved page ${randomUUID().slice(0, 8)}`;
  await extension.openWebsite(browser, PRIVATE_SAVE_URL);
  await showTextForMembers(browser);
  await browser.keyboard.press("Alt+n");
  const sidebar = new ExtensionSidebarPageObject(extension.inPage(browser));
  await expect(sidebar.noteEditor).toBeVisible();
  await sidebar.savePage.tap();
  await expect(sidebar.deleteSavedPage).toBeVisible();
  const savedPages = () =>
    extensionDb.query<SavedPage>(SAVED_PAGE_SQL, [
      signedInExtension.id,
      PRIVATE_SAVE_URL,
    ]);
  await expect
    .poll(async () => (await savedPages())[0]?.scope, { timeout: 60_000 })
    .toBe("user-scoped-web");
  await new Promise((resolve) => setTimeout(resolve, 3_000));

  await sidebar.addNote(note);

  const [page] = await savedPages();
  await expect
    .poll(
      () => extensionDb.query(PAGE_NOTES_SQL, [signedInExtension.id, page!.id]),
      { timeout: 30_000 },
    )
    .toEqual([{ text: note }]);
  await expect(sidebar.note(note)).toBeVisible();
});

for (const [copy, button, article] of [
  ["shared", true, "Baguette"],
  ["private", true, "Brioche"],
  ["shared", false, "Moss"],
  ["private", false, "Lichen"],
] as const) {
  test(`a note immediately after the ${button ? "save button" : "first note"} on a ${copy} page`, async ({
    browser,
    extension,
    signedInExtension,
    extensionDb,
  }) => {
    const url = `https://en.wikipedia.org/wiki/${article}`;
    const user = signedInExtension.id;
    const sidebar = new ExtensionSidebarPageObject(extension.inPage(browser));
    const notes = [randomUUID().slice(0, 8), randomUUID().slice(0, 8)];
    await extension.openWebsite(browser, url);
    if (copy === "private") await showTextForMembers(browser);
    await browser.keyboard.press("Alt+n");
    await expect(sidebar.noteEditor).toBeVisible();
    if (button) await sidebar.savePage.tap();
    else await sidebar.addNote(notes[0]);
    await sidebar.addNote(notes[1]);
    const pages = () =>
      extensionDb.query<SavedPage>(SAVED_PAGE_SQL, [user, url]);
    await expect
      .poll(async () => (await pages()).length, { timeout: 60000 })
      .toBe(1);
    const [page] = await pages();
    expect(page!.scope).toBe(
      copy === "shared" ? "shared-public-web" : "user-scoped-web",
    );
    await expect
      .poll(
        async () =>
          (
            await extensionDb.query<{ text: string }>(PAGE_NOTES_SQL, [
              user,
              page!.id,
            ])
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
        "select id from content_processing_requests where user_id=$1 and content_entity_id=$2 and fetch_status='completed' and source='save-content-entity'",
        [user, page!.id],
      ),
    ).toHaveLength(1);
  });
}

for (const [copy, article] of [
  ["shared", "Enzyme"],
  ["private", "Bacteria"],
] as const) {
  test(`Retry stores the ${copy} page and the first note after a lost connection`, async ({
    browser,
    extension,
    signedInExtension,
    extensionDb,
  }) => {
    const url = `https://en.wikipedia.org/wiki/${article}`;
    const text = randomUUID().slice(0, 8);
    await extension.openWebsite(browser, url);
    if (copy === "private") await showTextForMembers(browser);
    const sidebar = new ExtensionSidebarPageObject(extension.inPage(browser));
    await browser.keyboard.press("Alt+n");
    await expect(sidebar.noteEditor).toBeVisible();
    const network = await extension.cutBackgroundNetwork();
    try {
      await sidebar.addNote(text);
      await expect(sidebar.retrySavingNote).toBeVisible();
      await expect(sidebar.retrySavingPage).toBeVisible();
      expect(await extension.unsavedNotePages()).toContain(url);
    } finally {
      await network.restore();
    }
    if (copy === "private") await sidebar.retrySavingPage.tap();
    else await sidebar.retrySavingNote.tap();
    const pages = () =>
      extensionDb.query<SavedPage>(SAVED_PAGE_SQL, [signedInExtension.id, url]);
    await expect
      .poll(async () => (await pages()).length, { timeout: 60000 })
      .toBe(1);
    const [page] = await pages();
    expect(page!.scope).toBe(
      copy === "shared" ? "shared-public-web" : "user-scoped-web",
    );
    await expect
      .poll(
        () =>
          extensionDb.query(PAGE_NOTES_SQL, [signedInExtension.id, page!.id]),
        { timeout: 30000 },
      )
      .toEqual([{ text }]);
    await expect(sidebar.retrySavingNote).toBeHidden();
    await expect(sidebar.retrySavingPage).toBeHidden();
    await expect.poll(() => extension.unsavedNotePages()).not.toContain(url);
  });
}
