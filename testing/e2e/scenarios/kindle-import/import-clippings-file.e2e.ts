import { readFileSync } from "node:fs";
import { type Browser, describe } from "@e2e-dev/web";
import { expect } from "e2e";
import {
  type BackendProbe,
  realFile,
  signIn,
  switchAccount,
  type TestAccount,
  test,
} from "../../fixtures.ts";
import { AddContentPageObject } from "../../page-objects/add-content-page-object.ts";
import { LibraryPageObject } from "../../page-objects/library-page-object.ts";
import { KindleClippingsImportPageObject } from "../../page-objects/kindle-clippings-import-page-object.ts";

// A real Kindle export with provenance in testing/e2e/files/README.md.
const CLIPPINGS_FILE = "walden-tom-sawyer-my-clippings.txt";
const WALDEN = {
  title: "Walden",
  highlights: [
    "Books must be read as deliberately and reservedly as they were written.",
    "the adventurous student will always study classics, in whatever language they may be written and however ancient they may be.",
  ],
};
const TOM_SAWYER = {
  title: "The Adventures of Tom Sawyer",
  highlights: [
    "that in order to make a man or a boy covet a thing, it is only necessary to make the thing difficult to attain.",
    "Often, the less there is to justify a traditional custom, the harder it is to get rid of it.",
  ],
};
const BOOK_COVERS = /covers\.openlibrary\.org/;

/**
 * The backend answers the book search from a recording. This public domain
 * picture stands in for the covers, which the browser loads itself.
 */
const answerBookCovers = (browser: Browser) =>
  browser.route(BOOK_COVERS, (route) =>
    route.fulfill({
      contentType: "image/jpeg",
      body: readFileSync(realFile("earth-apollo17-500px.jpg")),
    }),
  );

async function importedIds(backend: BackendProbe, account: TestAccount) {
  const rows = await backend.rows<{
    content_id: string;
    content_entities: { type: string };
  }>(account, "user_content_entities", {
    select: "content_id,content_entities!inner(type)",
    user_id: `eq.${account.id}`,
  });
  const idsOf = (type: string) =>
    rows
      .filter((row) => row.content_entities.type === type)
      .map((row) => row.content_id)
      .sort();
  return { books: idsOf("book"), notes: idsOf("annotation") };
}

describe("import a Kindle clippings file", () => {
  test(
    "shows the books of the file and the highlights of the chosen book",
    { timeout: 180_000 },
    async ({ app, browser, screen, accounts, backend, evidence }) => {
      const account = await accounts.create();
      await answerBookCovers(browser);
      await signIn(app, browser, account);
      const addContent = new AddContentPageObject(app, screen);
      const clippingsImport = new KindleClippingsImportPageObject(screen);
      await addContent.goto();

      await addContent.uploadFiles([realFile(CLIPPINGS_FILE)]);

      await expect(clippingsImport.title).toBeVisible();
      for (const { title } of [WALDEN, TOM_SAWYER]) {
        await expect(clippingsImport.book(title)).toBeVisible();
        await expect(clippingsImport.cover(title)).toBeVisible();
      }
      for (const highlight of WALDEN.highlights) {
        await expect(clippingsImport.clipping(highlight)).toBeVisible();
      }
      await evidence.capture("kindle-clippings-preview");

      await clippingsImport.book(TOM_SAWYER.title).click();
      for (const highlight of TOM_SAWYER.highlights) {
        await expect(clippingsImport.clipping(highlight)).toBeVisible();
      }
      // The dialog alone adds nothing to the library.
      expect(await importedIds(backend, account)).toEqual({
        books: [],
        notes: [],
      });
    },
  );

  test(
    "two accounts import the same file, and a second import adds nothing",
    { timeout: 240_000 },
    async ({ app, browser, screen, accounts, backend, evidence }) => {
      const first = await accounts.create();
      const second = await accounts.create();
      await answerBookCovers(browser);
      const addContent = new AddContentPageObject(app, screen);
      const clippingsImport = new KindleClippingsImportPageObject(screen);
      const library = new LibraryPageObject(app, screen);
      const importFile = async () => {
        await addContent.goto();
        await addContent.uploadFiles([realFile(CLIPPINGS_FILE)]);
        await expect(clippingsImport.book(WALDEN.title)).toBeVisible();
        await clippingsImport.importButton.click();
        await expect(clippingsImport.title).toBeHidden({ timeout: 60_000 });
        await expect(library.cards.first()).toBeVisible();
        await evidence.capture("library-after-import", undefined, {
          layout: true,
        });
        for (const { title } of [WALDEN, TOM_SAWYER]) {
          await expect(library.card(title)).toBeVisible();
        }
        await expect(library.cards).toHaveCount(2);
      };

      await signIn(app, browser, first);
      await importFile();
      const ofFirst = await importedIds(backend, first);
      expect(ofFirst.books).toHaveLength(2);
      expect(ofFirst.notes).toHaveLength(4);

      await switchAccount(app, browser, second);
      await importFile();
      const ofSecond = await importedIds(backend, second);
      expect(ofSecond.books).toEqual(ofFirst.books);
      expect(ofSecond.notes).toHaveLength(4);
      expect(ofSecond.notes.filter((id) => ofFirst.notes.includes(id))).toEqual(
        [],
      );

      // The first account imports the same file again on another device.
      await switchAccount(app, browser, first);
      await importFile();
      expect(await importedIds(backend, first)).toEqual(ofFirst);
      expect(await importedIds(backend, second)).toEqual(ofSecond);
    },
  );
});
