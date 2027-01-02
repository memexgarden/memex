import { randomUUID } from "node:crypto";
import type { Browser } from "@e2e-dev/web";
import { expect } from "e2e";
import { test } from "../../../extension/fixtures.ts";
import { openRibbon } from "../../../extension/helpers.ts";
import { createLibraryView } from "../../../extension/library-view-fixtures.ts";
import {
  askWithShift,
  openAskPage,
} from "../../../extension/sidebar-layout-fixtures.ts";
import { ExtensionHostPageObject } from "../../../page-objects/extension-host-page-object.ts";
import { ExtensionRibbonPageObject } from "../../../page-objects/extension-ribbon-page-object.ts";
import { ExtensionSidebarPageObject } from "../../../page-objects/extension-sidebar-page-object.ts";
import { FilterSidebarPageObject } from "../../../page-objects/filter-sidebar-page-object.ts";

// Closing the sidebar only hides it. One recorded article per scenario.
const NOTES_PAGE =
  "https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/ETag";
const SEARCH_PAGE =
  "https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Status/425";
const ASKED_PAGE =
  "https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Expires";
const DRAFT_PAGE =
  "https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Host";

const NOTES_SQL = `
    select id
    from content_entities
    where type = 'annotation' and user_id = $1 and metadata->>'text' = $2`;

const THREADS_SQL = `
    select content_id
    from user_content_entities link
    join content_entities thread on thread.id = link.content_id
    where link.user_id = $1 and thread.type = 'chatThread'`;

const QUESTIONS_SQL = `
    select count(distinct message.id) filter (where message.role = 'user')::int
             as questions,
           count(distinct run.id)::int as runs
    from user_content_entities link
    join chat_thread_messages message on message.thread_id = link.content_id
    left join ai_runtime_executions run on run.id::text = message.agent_run_id
    where link.user_id = $1 and coalesce(message.is_draft, false) = false`;

/** Turns the wheel and gives the place where the element comes to rest. */
async function scrollAndRest(
  browser: Browser,
  deltaY: number,
  readPlace: () => Promise<number>,
): Promise<number> {
  const start = await readPlace();
  await browser.mouse.wheel(0, deltaY);
  let place = start;
  await expect
    .poll(async () => {
      const last = place;
      place = await readPlace();
      return place !== start && place === last;
    })
    .toBe(true);
  return place;
}

test("notes stay as they were after each way to close the sidebar: the new text, an open change and the place in the list", async ({
  browser,
  extension,
  signedInExtension,
  extensionDb,
}) => {
  const run = randomUUID().slice(0, 6);
  const notes = [1, 2, 3, 4, 5].map((number) => `Tag ${number} of ${run}`);
  const draft = `When does a tag change? ${run}`;
  await extension.openWebsite(browser, NOTES_PAGE);
  const inPage = extension.inPage(browser);
  const sidebar = new ExtensionSidebarPageObject(inPage);
  const host = new ExtensionHostPageObject(browser);
  // It comes back when the sidebar has closed.
  const ribbon = new ExtensionRibbonPageObject(inPage, browser);
  const countSaved = async (text: string) =>
    (await extensionDb.query(NOTES_SQL, [signedInExtension.id, text])).length;
  // Prerequisite: the page has notes from earlier visits.
  for (const added of [notes.slice(0, 1), notes.slice(1)]) {
    await browser.keyboard.press("Alt+n");
    for (const note of added) {
      await sidebar.addNote(note);
      await expect(sidebar.note(note)).toBeVisible();
    }
    for (const note of added) {
      await expect.poll(() => countSaved(note)).toBe(1);
    }
    await expect.poll(() => host.canLeave()).toBe(true);
    await extension.openWebsite(browser, NOTES_PAGE);
  }
  // The list has to scroll.
  await browser.setViewport({ width: 1280, height: 480 });
  await browser.keyboard.press("Alt+n");
  await expect(sidebar.note(notes[0]!)).toBeAttached();

  const newNote = sidebar.noteEditor.first();
  await newNote.tap();
  await newNote.pressSequentially(draft);
  // The newest note is on top, so this one is the third.
  const editor = await sidebar.editNote(notes[2]!);
  await expect(editor).toContainText(notes[2]!);
  await editor.press("End");
  await editor.pressSequentially(" changed");
  await sidebar.note(notes[1]!).hover();
  const placeOfChange = async () =>
    Math.round((await editor.boundingBox())?.y ?? Number.NaN);
  const place = await scrollAndRest(browser, 150, placeOfChange);

  for (const close of [
    () => sidebar.clickOutside(),
    () => sidebar.closeSidebar.tap(),
    async () => {
      await sidebar.notesTitle.click();
      await browser.keyboard.press("Escape");
    },
  ]) {
    await close();
    await expect(ribbon.trigger).toBeVisible();
    await browser.keyboard.press("Alt+n");
    await sidebar.waitForSlideEnd(browser);
    await expect(newNote).toContainText(draft);
    await expect(editor).toContainText(`${notes[2]} changed`);
    await expect.poll(placeOfChange).toBe(place);
  }

  // The change that waited is saved as any other.
  await sidebar.saveNoteChange(notes[2]!);
  await expect.poll(() => countSaved(`${notes[2]} changed`)).toBe(1);
});

test("a search stays as it was after a click outside: the text, the chosen view, a filter and the results", async ({
  app,
  browser,
  extension,
  signedInExtension,
}) => {
  const title = `Early ${randomUUID().slice(0, 6)}`;
  await createLibraryView(extension.namespace, signedInExtension, title);
  await extension.openWebsite(browser, SEARCH_PAGE);
  const pageTitle = await browser.title();
  const inPage = extension.inPage(browser);
  const sidebar = new ExtensionSidebarPageObject(inPage);
  const ribbon = new ExtensionRibbonPageObject(inPage, browser);
  const filters = new FilterSidebarPageObject(app, inPage);
  await browser.keyboard.press("Alt+n");
  await sidebar.savePage.tap();
  await expect(sidebar.deleteSavedPage.or(sidebar.saved)).toBeVisible();

  await browser.keyboard.press("Alt+f");
  await sidebar.librarySearch.tap();
  await sidebar.librarySearch.pressSequentially("early");
  await filters.openFilters();
  await filters.selectView(title);
  await filters.expandFilter("Time Range");
  await filters.chooseTimeRange("Last 7 days");
  const result = sidebar.libraryCard(pageTitle);
  await expect(result).toBeVisible({ timeout: 20_000 });
  await expect(filters.viewRow(title)).toHaveAttribute("aria-selected", "true");

  await sidebar.clickOutside();
  await expect(ribbon.trigger).toBeVisible();
  await browser.keyboard.press("Alt+f");

  await expect(sidebar.librarySearch).toHaveValue("early");
  await expect(result).toBeVisible();
  await filters.openFilters();
  await expect(filters.viewRow(title)).toHaveAttribute("aria-selected", "true");
  await expect(filters.timeRangeButton).toHaveText("Last 7 days");
});

test("a question goes out once while the sidebar is closed, and the chat opens with its answer, the typed text and the same place", async ({
  app,
  screen,
  browser,
  extension,
  signedInExtension,
  extensionDb,
}) => {
  const { panel, panelChat } = await openAskPage(
    { app, screen, browser, extension, signedInExtension, extensionDb },
    ASKED_PAGE,
  );
  const countThreads = async () =>
    (await extensionDb.query(THREADS_SQL, [signedInExtension.id])).length;
  const threadsBefore = await countThreads();
  const countQuestions = async () =>
    (
      await extensionDb.query<{ questions: number; runs: number }>(
        QUESTIONS_SQL,
        [signedInExtension.id],
      )
    )[0]!;
  const before = await countQuestions();
  const network = await extension.slowBackgroundNetwork(2_000);
  try {
    await (await openRibbon(browser, extension)).ask.tap();
    await expect(panelChat.userMessages).toHaveCount(1, { timeout: 20_000 });
    await panelChat.messageField.pressSequentially("And without a date?");
    // The server does not have the question yet.
    expect(await countThreads()).toBe(threadsBefore);
    await panel.close.tap();
    await expect(panel.panel).toBeHidden();
  } finally {
    await network.restore();
  }
  await expect.poll(countThreads, { timeout: 30_000 }).toBe(threadsBefore + 1);
  await expect
    .poll(countQuestions, { timeout: 30_000 })
    .toEqual({ questions: before.questions + 1, runs: before.runs + 1 });

  await browser.keyboard.press("Alt+k");
  await panelChat.waitForFinishedAnswers(1);
  await expect(panelChat.userMessages).toHaveCount(1);
  await expect(panelChat.messageField).toContainText("And without a date?");

  await panelChat.sendButton.tap();
  await panelChat.waitForFinishedAnswers(2);
  await panelChat.ask("Which caches read it?");
  await panelChat.waitForFinishedAnswers(3);
  await panelChat.chatLog.hover();
  const placeOfQuestion = async () =>
    Math.round(
      (await panelChat.userMessages.nth(1).boundingBox())?.y ?? Number.NaN,
    );
  const place = await scrollAndRest(browser, -200, placeOfQuestion);
  for (let time = 0; time < 3; time++) {
    await panel.close.tap();
    await expect(panel.panel).toBeHidden();
    await browser.keyboard.press("Alt+k");
    await expect(panelChat.messageField).toBeVisible();
    await expect.poll(placeOfQuestion).toBe(place);
  }
  expect(await countThreads()).toBe(threadsBefore + 1);
});

test("Ask shows an unsent question of the person again, and does not ask another one", async ({
  app,
  screen,
  browser,
  extension,
  signedInExtension,
  extensionDb,
}) => {
  const { panel, panelChat } = await openAskPage(
    { app, screen, browser, extension, signedInExtension, extensionDb },
    DRAFT_PAGE,
  );
  const draft = "Is the port always needed?";
  await askWithShift(browser, extension);
  await expect(panelChat.messageField).toBeVisible({ timeout: 20_000 });
  await panelChat.messageField.tap();
  await panelChat.messageField.pressSequentially(draft);
  const reference = panelChat.referenceIn(panelChat.messageField, "Host");
  await expect(reference).toBeVisible();

  await panel.close.tap();
  await expect(panel.panel).toBeHidden();
  await (await openRibbon(browser, extension)).ask.tap();

  await expect(panelChat.messageField).toContainText(draft);
  await expect(reference).toBeVisible();
  await expect(panelChat.userMessages).toHaveCount(0);
  await expect(panelChat.discardDraft).toBeHidden();
});
