import { describe } from "@e2e-dev/web";
import { expect } from "e2e";
import { addNote, savePage, signIn, test } from "../../fixtures.ts";
import { noteIdsOf, noteText } from "../../fixtures-stored-notes.ts";
import { NotesSidebarPageObject } from "../../page-objects/notes-sidebar-page-object.ts";

// A real public page; its title is from the recording.
const PAGE_URL = "https://en.wikipedia.org/wiki/Sourdough";

describe("notes in the reader", () => {
  test("shows the notes sidebar next to the page on a desktop screen", async ({
    app,
    browser,
    screen,
    accounts,
  }) => {
    const account = await accounts.create();
    const page = await savePage(account, PAGE_URL);
    await signIn(app, browser, account);
    await browser.setViewport({ width: 1440, height: 900 });
    const notes = new NotesSidebarPageObject(screen);

    await app.open(`/read/${page.id}`);

    await expect(notes.newNoteEditor).toBeVisible();
    await notes.writeNewNote("Feed the starter twice a day");
    await notes.saveNoteButton.click({ timeout: 5_000 });
    await expect(notes.note("Feed the starter twice a day")).toBeVisible();
  });

  test("shows the newest note first and in full after a reload", async ({
    app,
    browser,
    screen,
    accounts,
    backend,
    evidence,
  }) => {
    const account = await accounts.create();
    const page = await savePage(account, PAGE_URL);
    const older = ["Feed the starter", "Mix the dough", "Rest the dough"];
    for (const text of older) await addNote(account, page.id, text);
    const before = await noteIdsOf(backend, account, page.id);
    await signIn(app, browser, account);
    // An evidence run sets its own width.
    if (!evidence.enabled)
      await browser.setViewport({ width: 1440, height: 900 });
    const notes = new NotesSidebarPageObject(screen);
    const openNotesOnPhone = async () => {
      if (Number(await browser.evaluate(() => window.innerWidth)) < 640)
        await notes.openOnPhoneButton.click();
    };
    await app.open(`/read/${page.id}`);
    await openNotesOnPhone();
    await expect(notes.note("Feed the starter")).toBeVisible();

    await notes.writeNewNote("Bake at 250 degrees");
    await notes.newNoteEditor.press("Enter");
    await notes.newNoteEditor.press("Enter");
    await notes.writeNewNote("Then bake at 230 degrees");
    await notes.saveNote();
    // Until the app has the backend's answer, leaving the page asks first.
    await notes.noteCard("Bake at 250 degrees").hover();
    await expect(notes.noteSavedAge("Bake at 250 degrees")).toBeVisible();
    const created = (await noteIdsOf(backend, account, page.id)).filter(
      (id) => !before.includes(id),
    );
    expect(created).toHaveLength(1);
    const stored = await noteText(backend, account, created[0]!);
    expect(stored).toContain("Bake at 250 degrees");
    expect(stored).toContain("Then bake at 230 degrees");
    await browser.reload();
    await openNotesOnPhone();
    await expect(notes.note("Bake at 250 degrees")).toBeVisible();
    await evidence.capture(
      "note-with-empty-paragraph",
      notes.noteCard("Bake at 250 degrees"),
    );
    await evidence.capture("first-note-of-the-list", notes.noteCards.nth(0));

    await expect(notes.note("Then bake at 230 degrees")).toBeVisible();
    await expect(notes.noteCards.nth(0)).toContainText("Bake at 250 degrees");
    await expect(notes.noteCards.nth(1)).toContainText("Rest the dough");
    await expect(notes.noteCards.nth(2)).toContainText("Mix the dough");
    await expect(notes.noteCards.nth(3)).toContainText("Feed the starter");
  });
});
