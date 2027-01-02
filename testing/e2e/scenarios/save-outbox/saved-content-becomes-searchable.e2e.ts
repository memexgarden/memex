import { describe } from "@e2e-dev/web";
import { expect } from "e2e";
import {
  realFile,
  signIn,
  test,
  type BackendProbe,
  type TestAccount,
} from "../../fixtures.ts";
import { AddContentPageObject } from "../../page-objects/add-content-page-object.ts";
import { FilterSidebarPageObject } from "../../page-objects/filter-sidebar-page-object.ts";
import { LibraryPageObject } from "../../page-objects/library-page-object.ts";
import { NotesSidebarPageObject } from "../../page-objects/notes-sidebar-page-object.ts";

// A stable, non-political public article. "chlorophyll" occurs in its body
// and not in its title (checked against the text Memex indexed from the
// page on 2026-12-08, see search/keyword-search.e2e.ts).
const PHOTOSYNTHESIS = "https://en.wikipedia.org/wiki/Photosynthesis";
const BODY_WORD = "chlorophyll";

async function savedTitle(
  backend: BackendProbe,
  account: TestAccount,
): Promise<string> {
  await expect
    .poll(
      async () => (await backend.rows(account, "user_content_entities")).length,
      {
        timeout: 90_000,
      },
    )
    .toBe(1);
  const [entry] = await backend.rows<{ content_id: string }>(
    account,
    "user_content_entities",
  );
  const [entity] = await backend.rows<{ metadata: { title?: string } }>(
    account,
    "content_entities",
    { id: `eq.${entry!.content_id}` },
  );
  return entity!.metadata.title!;
}

describe("a page added from the dashboard", () => {
  test(
    "becomes findable by a word from its body",
    { timeout: 240_000 },
    async ({ app, browser, screen, accounts, backend }) => {
      const account = await accounts.create();
      await signIn(app, browser, account);
      const addContent = new AddContentPageObject(app, screen);
      const library = new LibraryPageObject(app, screen);
      await addContent.goto();
      await expect(addContent.emptyLibraryMessage).toBeVisible();

      await addContent.importUrls(PHOTOSYNTHESIS);

      const title = await savedTitle(backend, account);
      expect(title).not.toMatch(new RegExp(BODY_WORD, "i"));
      await library.searchUntilShown(BODY_WORD, title, 180_000);
      await expect(library.card(title)).toBeVisible();
      // A word the page does not contain finds nothing.
      await library.search("tardigrade");
      await expect(library.card(title)).toBeHidden();

      // A note is found by its own words, when the person looks for notes.
      const note = "Ask the gardener about the greenhouse";
      await library.clearSearch();
      await library.openCardNotes(title);
      const notes = new NotesSidebarPageObject(screen);
      await expect(notes.emptyState).toBeVisible();
      await notes.writeNewNote(note);
      await notes.saveNote();
      // The mouse is over the new card, which hides its age behind the buttons.
      await expect(notes.noteSavedAge(note)).toHaveCount(1);
      await library.goto();
      const sidebar = new FilterSidebarPageObject(app, screen);
      await sidebar.expandFilter("Content Types");
      await sidebar.contentTypeButton("Notes").click();
      await library.searchUntilCardShown(
        "gardener",
        notes.noteCard(note),
        60_000,
      );
      await expect(notes.noteCard(note)).toBeVisible();
    },
  );
});

// The files have their sources in testing/e2e/files/README.md.
const files = {
  PDF: {
    file: "llama-2302.13971.pdf",
    word: "transformer",
  },
  // The AI describes the picture with this word.
  picture: {
    file: "sun-in-x-ray.png",
    word: "illustration",
  },
};

describe("a file added from the dashboard", () => {
  for (const [kind, { file, word }] of Object.entries(files)) {
    test(
      `an uploaded ${kind} becomes findable by its content`,
      { timeout: 300_000 },
      async ({ app, browser, screen, accounts }) => {
        await signIn(app, browser, await accounts.create());
        const addContent = new AddContentPageObject(app, screen);
        const library = new LibraryPageObject(app, screen);
        await addContent.goto();
        await addContent.uploadFiles([realFile(file)]);
        await expect(library.cards).toHaveCount(1, { timeout: 60_000 });

        await library.searchUntilCardShown(word, library.cards, 180_000);

        await expect(library.cards).toBeVisible();
        await library.search("tardigrade");
        await expect(library.cards).toHaveCount(0);
      },
    );
  }
});
