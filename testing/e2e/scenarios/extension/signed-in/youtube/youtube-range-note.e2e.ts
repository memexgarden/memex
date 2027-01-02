import { expect } from "e2e";
import { test } from "../../../../extension/fixtures.ts";
import { ExtensionYoutubePageObject } from "../../../../page-objects/extension-youtube-page-object.ts";
import { ExtensionSidebarPageObject } from "../../../../page-objects/extension-sidebar-page-object.ts";

// The landing demo already indexes this real video. Saving a note on it
// needs no new metadata from a live provider.
const VIDEO_ID = "jM-b5-uD6jU";
const VIDEO = `https://www.youtube.com/watch?v=${VIDEO_ID}`;
const SAVED_RANGE = `
  select (selector.metadata->>'start_time')::float8 as start,
         (selector.metadata->>'end_time')::float8 as finish
  from content_entities note
  join content_entities_relationships ref
    on ref.source_id = note.id and ref.relationship_type = 'reference'
  join content_entities selector on selector.id = ref.target_id
  join content_entities video on video.id = (selector.metadata->>'target_id')::uuid
  where note.type = 'annotation' and note.user_id = $1
    and note.metadata->>'text' like $2
    and selector.metadata->>'selector_type' = 'media_range'
    and video.type = 'youtube' and video.external_id = $3`;

test("a saved YouTube range note reopens with separate links to the start and end", async ({
  browser,
  screen,
  extension,
  extensionDb,
  signedInExtension,
  evidence,
}) => {
  const text = `Storage timeline ${crypto.randomUUID().slice(0, 8)}`;
  const savedRanges = () =>
    extensionDb.query<{ start: number; finish: number }>(SAVED_RANGE, [
      signedInExtension.id,
      `%${text}%`,
      VIDEO_ID,
    ]);
  expect(await savedRanges()).toHaveLength(0);
  const inPage = extension.inPage(browser);
  const youtube = new ExtensionYoutubePageObject(screen, browser, inPage);
  const sidebar = new ExtensionSidebarPageObject(inPage);
  await extension.openWebsite(browser, VIDEO);
  await youtube.addNote.hover();
  await youtube.selectMiddleHalf();
  await expect(youtube.rangeEnd).toBeVisible();
  await youtube.addNote.tap();
  await expect(sidebar.noteEditor).toBeVisible();
  await sidebar.writeAndSaveNote(text);
  await expect(sidebar.note(text)).toBeVisible();
  await expect.poll(savedRanges, { timeout: 30000 }).toHaveLength(1);
  const [range] = await savedRanges();
  expect(range!.finish).toBeGreaterThan(range!.start);
  await extension.openWebsite(browser, VIDEO);
  await expect(youtube.addNote).toBeVisible();
  await youtube.addNote.hover();
  if (!(await sidebar.closeSidebar.isVisible()))
    await browser.keyboard.press("Alt+n");
  await expect(sidebar.closeSidebar).toBeVisible({ timeout: 15000 });
  await expect(sidebar.note(text)).toBeVisible();
  await evidence.capture("saved-range", sidebar.note(text), { scale: 1 });
  // YouTube can show the controls while the reloaded video is buffering.
  if (await youtube.play.isVisible()) await youtube.play.tap();
  const playbackTime = async () =>
    Number(await youtube.playerTime.getAttribute("aria-valuenow"));
  await youtube.playerTime.hover();
  await expect.poll(playbackTime, { timeout: 30000 }).toBeGreaterThan(0);
  // Seek backwards second so normal playback cannot account for either jump.
  for (const [endpoint, seconds] of [
    ["end", range!.finish],
    ["start", range!.start],
  ] as const) {
    const time = new Date(seconds * 1000).toISOString().slice(14, 19);
    // Each link must be in the paragraph containing the typed note.
    const inlineLink = sidebar.noteTime(text, endpoint, time);
    await expect(inlineLink).toBeVisible();
    await inlineLink.tap();
    // YouTube stops refreshing the seek slider while its controls are hidden.
    await youtube.playerTime.hover();
    await expect
      .poll(async () => Math.abs((await playbackTime()) - seconds), {
        timeout: 15000,
      })
      .toBeLessThan(2);
  }
});
