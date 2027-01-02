import { expect } from "e2e";
import { requireOk, userHeaders } from "../../fixtures-backend.ts";
import { signIn, test } from "../../fixtures.ts";
import { noteIdsOf, noteText } from "../../fixtures-stored-notes.ts";
import { LibraryPageObject } from "../../page-objects/library-page-object.ts";
import { NotesSidebarPageObject } from "../../page-objects/notes-sidebar-page-object.ts";

// A person cannot open these items as a page in the browser with the sidebar,
// so their notes start from the library. A saved chat has no notes button.
const items = {
  book: { isbn_13: ["9780140390445"], author_name: "Henry David Thoreau" },
  image: {
    url: "https://upload.wikimedia.org/wikipedia/commons/thumb/c/c6/Sourdough_Bread_Loaf.jpg/500px-Sourdough_Bread_Loaf.jpg",
  },
  // Nothing opens this address, so it needs no recording.
  transcribedMedia: {
    metadata: { page_url: "https://recordings.invalid/garden" },
  },
};

for (const [type, fields] of Object.entries(items)) {
  test(`two notes in a row stay on a saved ${type} after a reload`, async ({
    app,
    browser,
    screen,
    accounts,
    backend,
  }) => {
    const account = await accounts.create();
    const title = `Window garden ${type}`;
    const { entity } = await requireOk<{ entity: { id: string } }>(
      "/api/v1/functions/save-content-entity",
      {
        method: "POST",
        headers: await userHeaders(account),
        body: JSON.stringify({
          data: {
            type,
            external_id: `${account.id}-${type}`,
            title,
            ...fields,
          },
        }),
        operation: `Prerequisite ${type} save`,
      },
    );
    if (type === "book") {
      expect(entity).toMatchObject({
        external_id: `isbn:${items.book.isbn_13[0]}`,
        source_identity: "isbn",
      });
    }
    await signIn(app, browser, account);
    const library = new LibraryPageObject(app, screen);
    const notes = new NotesSidebarPageObject(screen);
    await library.goto();
    await library.openCardNotes(title);
    await expect(notes.emptyState).toBeVisible();
    const texts = ["Water the basil", "Turn the pots to the sun"];
    for (const text of texts) {
      await notes.writeNewNote(text);
      await notes.saveNote();
      await expect(notes.note(text)).toBeVisible();
    }
    await expect
      .poll(async () => {
        const ids = await noteIdsOf(backend, account, entity.id);
        const stored = await Promise.all(
          ids.map((id) => noteText(backend, account, id)),
        );
        return texts.map(
          (text) => stored.filter((note) => note.includes(text)).length,
        );
      })
      .toEqual([1, 1]);
    for (const text of texts) {
      await notes.noteCard(text).hover();
      await expect(notes.noteSavedAge(text)).toBeVisible();
    }
    await browser.reload();
    await library.openCardNotes(title);
    for (const text of texts) await expect(notes.note(text)).toBeVisible();
  });
}
