import { expect } from "e2e";
import { test } from "../../../../extension/fixtures.ts";
import { ExtensionSidebarPageObject } from "../../../../page-objects/extension-sidebar-page-object.ts";
import { ExtensionYoutubePageObject } from "../../../../page-objects/extension-youtube-page-object.ts";

// "Me at the zoo". The account did not save it, and each test presses
// "Add Note" one time on a page whose sidebar was never open.
const VIDEO = "https://www.youtube.com/watch?v=jNQXAC9IVRw";

test("the first Add Note on a video puts the current time in the note", async ({
  browser,
  screen,
  extension,
  signedInExtension,
}) => {
  void signedInExtension;
  await browser.newTab();
  const inPage = extension.inPage(browser);
  const youtube = new ExtensionYoutubePageObject(screen, browser, inPage);
  const sidebar = new ExtensionSidebarPageObject(inPage);
  await extension.openWebsite(browser, VIDEO);
  // YouTube's own key for the middle of the video, so the time is not 00:00.
  await browser.keyboard.press("5");
  await expect(youtube.addNote).toHaveText(/00:(09|1\d)/);

  await youtube.addNote.tap();

  await expect(sidebar.noteEditor).toBeVisible();
  await expect(sidebar.noteEditor).toHaveText(/00:(09|1\d)/);
});

test("the first Add Note on a video puts the selected range in the note", async ({
  browser,
  screen,
  extension,
  signedInExtension,
  evidence,
}) => {
  void signedInExtension;
  await browser.newTab();
  const inPage = extension.inPage(browser);
  const youtube = new ExtensionYoutubePageObject(screen, browser, inPage);
  const sidebar = new ExtensionSidebarPageObject(inPage);
  await extension.openWebsite(browser, VIDEO);
  await youtube.addNote.hover();
  await youtube.selectMiddleHalf();
  await expect(youtube.rangeEnd).toBeVisible();

  await youtube.addNote.tap();

  await expect(sidebar.noteEditor).toBeVisible();
  // The middle half of 19 seconds, to the nearest pixel of the timeline.
  await expect(sidebar.noteEditor).toHaveText(/00:0[45]\s*–\s*00:1[45]/);
  await evidence.capture("first-range-note", undefined, {
    layout: true,
    scale: 1,
  });
});
