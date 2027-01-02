import { randomUUID } from "node:crypto";
import { expect } from "e2e";
import { test } from "../../../../extension/fixtures.ts";
import { ExtensionSidebarPageObject } from "../../../../page-objects/extension-sidebar-page-object.ts";
import { ExtensionYoutubePageObject } from "../../../../page-objects/extension-youtube-page-object.ts";

// The library of the test backend has this video with its transcript, so a save
// needs no answer of a provider.
const VIDEO_ID = "jM-b5-uD6jU";
const VIDEO = `https://www.youtube.com/watch?v=${VIDEO_ID}`;
// The library has this one too. No other test saves it for the account.
const OTHER_VIDEO_ID = "B1WP3jgavbA";
const OTHER_VIDEO = `https://www.youtube.com/watch?v=${OTHER_VIDEO_ID}`;

// The account's library entries for a video, by its video id.
const SAVED_VIDEO_SQL = `
    select ce.id, ce.type, ce.metadata->>'title' as title
    from user_content_entities uce
    join content_entities ce on ce.id = uce.content_id
    where uce.user_id = $1 and ce.external_id = $2
      and coalesce(ce.metadata->>'unsaved', 'false') <> 'true'`;

// Notes by the account with this text, and the moments of a video in them.
const NOTE_REFERENCES_SQL = `
    select note.id, selector.metadata->>'selector_type' as selector_type,
           target.external_id as video_id
    from content_entities note
    left join content_entities_relationships ref
      on ref.source_id = note.id and ref.relationship_type = 'reference'
    left join content_entities selector on selector.id = ref.target_id
    left join content_entities target
      on target.id = (selector.metadata->>'target_id')::uuid
    where note.type = 'annotation'
      and target.type = 'youtube'
      and note.user_id = $1
      and note.metadata->>'text' like $2`;

const videoTitle = (pageTitle: string) => pageTitle.replace(/ - YouTube$/, "");

test("a person saves a YouTube video from the sidebar and it is in the library as a video", async ({
  app,
  browser,
  screen,
  extension,
  signedInExtension,
  extensionDb,
}) => {
  const params = [signedInExtension.id, OTHER_VIDEO_ID];
  expect(await extensionDb.query(SAVED_VIDEO_SQL, params)).toHaveLength(0);

  await extension.openWebsite(browser, OTHER_VIDEO);
  const youtube = new ExtensionYoutubePageObject(
    screen,
    browser,
    extension.inPage(browser),
  );
  const pageTitle = videoTitle(await browser.title());
  await browser.keyboard.press("Alt+n");
  const sidebar = new ExtensionSidebarPageObject(extension.inPage(browser));
  await sidebar.savePage.tap();

  // Visible: the sidebar now offers to delete the saved video.
  await expect(sidebar.deleteSavedPage).toBeVisible();
  // Persisted: one YouTube entry for this video with the title of the page.
  // A save error toast ends the wait early.
  await sidebar.waitForResultOrNotificationWithBackoff(
    "the saved video",
    async () => (await extensionDb.query(SAVED_VIDEO_SQL, params)).length > 0,
    60_000,
  );
  await expect
    .poll(
      async () =>
        (
          await extensionDb.query<{ type: string; title: string }>(
            SAVED_VIDEO_SQL,
            params,
          )
        ).map((row) => [row.type, row.title]),
      { timeout: 60_000 },
    )
    .toEqual([["youtube", pageTitle]]);
  // Visible in the web app: the dashboard lists it.
  await app.open("/dashboard");
  await expect(screen.getByText(pageTitle).first()).toBeVisible({
    timeout: 20_000,
  });
});

test('"Transcript" opens the video transcript in the sidebar and its search finds a spoken word', async ({
  browser,
  screen,
  extension,
  signedInExtension,
}) => {
  void signedInExtension;
  await extension.openWebsite(browser, VIDEO);
  const youtube = new ExtensionYoutubePageObject(
    screen,
    browser,
    extension.inPage(browser),
  );

  await youtube.transcript.tap();

  // Visible: the transcript lists the video's segments from its start.
  // A transcript that failed to load ends the wait early.
  await youtube.waitForTranscript(60_000);
  await expect(youtube.transcriptSegments.first()).toBeVisible({
    timeout: 60_000,
  });
  await expect(youtube.searchTranscript).toBeVisible();
  const segmentCount = await youtube.transcriptSegments.count();
  const lastSegmentText = (
    (await youtube.transcriptSegments.last().textContent()) ?? ""
  ).replace(/^\s*\d{1,2}:\d{2}\s*/, "");
  // A word actually spoken in the last segment, read from the transcript.
  const spokenWord = lastSegmentText
    .split(/[^A-Za-z']+/)
    .filter((word) => word.length >= 4)
    .pop();
  expect(spokenWord).toBeTruthy();

  await youtube.searchTranscript.fill(spokenWord!);

  // Searching keeps the segment that contains the word.
  await expect(
    youtube.transcriptSegments.filter({ hasText: spokenWord! }).first(),
  ).toBeVisible();
  expect(segmentCount).toBeGreaterThan(0);
});

test('"Add Note" on a YouTube video saves a note that points at the video moment', async ({
  browser,
  screen,
  extension,
  signedInExtension,
  extensionDb,
}) => {
  // What the person types; unique so the persisted check is this action's.
  const noteText = `Moment of the video ${randomUUID().slice(0, 8)}`;
  const params = [signedInExtension.id, `%${noteText}%`];
  expect(await extensionDb.query(NOTE_REFERENCES_SQL, params)).toHaveLength(0);

  await extension.openWebsite(browser, VIDEO);
  const youtube = new ExtensionYoutubePageObject(
    screen,
    browser,
    extension.inPage(browser),
  );

  await youtube.addNote.tap();

  const sidebar = new ExtensionSidebarPageObject(extension.inPage(browser));
  await expect(sidebar.noteEditor).toBeVisible();
  await sidebar.writeAndSaveNote(noteText);

  // Visible: the note is listed in the sidebar.
  await expect(sidebar.note(noteText)).toBeVisible();
  // Persisted: one note with that text that references a moment of this video.
  // A save error toast ends the wait early.
  await sidebar.waitForResultOrNotificationWithBackoff(
    "the saved note",
    async () =>
      (await extensionDb.query(NOTE_REFERENCES_SQL, params)).length > 0,
    30_000,
  );
  await expect
    .poll(
      async () =>
        (
          await extensionDb.query<{
            selector_type: string | null;
            video_id: string | null;
          }>(NOTE_REFERENCES_SQL, params)
        ).map((row) => [row.selector_type, row.video_id]),
      { timeout: 30_000 },
    )
    .toEqual([["media_range", VIDEO_ID]]);
});

test('"Snapshot" puts the current video frame into a note that is saved with the video', async ({
  browser,
  screen,
  extension,
  signedInExtension,
  extensionDb,
}) => {
  const noteText = `Frame of the video ${randomUUID().slice(0, 8)}`;
  const params = [signedInExtension.id, `%${noteText}%`];
  expect(await extensionDb.query(NOTE_REFERENCES_SQL, params)).toHaveLength(0);

  await extension.openWebsite(browser, VIDEO);
  const youtube = new ExtensionYoutubePageObject(
    screen,
    browser,
    extension.inPage(browser),
  );

  await youtube.snapshot.tap();

  const sidebar = new ExtensionSidebarPageObject(extension.inPage(browser));
  await expect(sidebar.noteEditor).toBeVisible();
  await sidebar.writeAndSaveNote(noteText);

  await expect(sidebar.note(noteText)).toBeVisible();
  // Persisted: the note references a screenshot of this video.
  // A save error toast ends the wait early.
  await sidebar.waitForResultOrNotificationWithBackoff(
    "the saved note",
    async () =>
      (await extensionDb.query(NOTE_REFERENCES_SQL, params)).length > 0,
    30_000,
  );
  await expect
    .poll(
      async () =>
        (
          await extensionDb.query<{
            selector_type: string | null;
            video_id: string | null;
          }>(NOTE_REFERENCES_SQL, params)
        ).map((row) => [row.selector_type, row.video_id]),
      { timeout: 30_000 },
    )
    .toEqual([["video_screenshot", VIDEO_ID]]);
});

test("only Add Note shows a time beside Summarize", async ({
  browser,
  screen,
  extension,
  signedInExtension,
}) => {
  void signedInExtension;
  await extension.openWebsite(browser, VIDEO);
  const youtube = new ExtensionYoutubePageObject(
    screen,
    browser,
    extension.inPage(browser),
  );
  await expect(youtube.addNote).toHaveText(/Add Note\s*\d+:\d{2}/);
  await expect(youtube.summarize).toHaveText("Summarize");
});
