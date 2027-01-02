import { expect } from "e2e";
import { followExtensionCode } from "../../../extension/extension-code.ts";
import { test } from "../../../extension/fixtures.ts";
import { ExtensionRibbonPageObject } from "../../../page-objects/extension-ribbon-page-object.ts";
import { ExtensionSidebarPageObject } from "../../../page-objects/extension-sidebar-page-object.ts";
import { ExtensionXPostPageObject } from "../../../page-objects/extension-x-post-page-object.ts";
import { ExtensionYoutubePageObject } from "../../../page-objects/extension-youtube-page-object.ts";

// The code of the sidebar loads when the pointer comes near Memex, and that of
// a view when it rests on the button of the view. So each test refuses the
// files of the extension after the hover: a press that needs more code would
// not open the notes.

const PAGE =
  "https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Status/421";
const VIDEO = "https://www.youtube.com/watch?v=aqz-KE-bpKQ";
// A public X post with a video (the Memex announcement).
const VIDEO_POST = "https://x.com/olivers_tools/status/2003467669782032737";

test('the pointer on "Add Note" of the YouTube bar loads the notes before the press', async ({
  browser,
  screen,
  extension,
  signedInExtension,
}) => {
  void signedInExtension;
  const inPage = extension.inPage(browser);
  const youtube = new ExtensionYoutubePageObject(screen, browser, inPage);
  const sidebar = new ExtensionSidebarPageObject(inPage);
  const code = await followExtensionCode(extension, browser);
  try {
    await extension.openWebsite(browser, VIDEO);
    await youtube.addNote.hover();
    await code.cut();
    await youtube.addNote.tap();
    await expect(sidebar.noteEditor).toBeVisible();
  } finally {
    code.close();
  }
});

test("the pointer in the corner of a page loads the notes before the press", async ({
  browser,
  extension,
  signedInExtension,
}) => {
  void signedInExtension;
  const inPage = extension.inPage(browser);
  const ribbon = new ExtensionRibbonPageObject(inPage, browser);
  const sidebar = new ExtensionSidebarPageObject(inPage);
  const code = await followExtensionCode(extension, browser);
  try {
    await extension.openWebsite(browser, PAGE);
    await ribbon.reveal();
    await ribbon.trigger.hover();
    await ribbon.notes.hover();
    await code.cut();
    await ribbon.notes.tap();
    await expect(sidebar.noteEditor).toBeVisible();
  } finally {
    code.close();
  }
});

test("the pointer on the Memex button of an X video loads the notes before the press", async ({
  browser,
  screen,
  extension,
  signedInExtension,
}) => {
  void signedInExtension;
  const inPage = extension.inPage(browser);
  const post = new ExtensionXPostPageObject(screen, inPage);
  const sidebar = new ExtensionSidebarPageObject(inPage);
  const code = await followExtensionCode(extension, browser);
  // X puts its cookie question over the lower part of the window.
  await browser.setViewport({ width: 1280, height: 1200 });
  try {
    await extension.openWebsite(browser, VIDEO_POST);
    await post.pause.waitFor({ state: "visible" });
    // The player shows its buttons while the pointer is on it.
    await post.video.hover();
    await post.videoActions.waitFor({ state: "visible" });
    await post.videoActions.hover();
    await post.videoActions.tap();
    await post.addTimestampNote.hover();
    await code.cut();
    await post.addTimestampNote.tap();
    await expect(sidebar.noteEditor).toBeVisible();
  } finally {
    code.close();
  }
});
