import { expect } from "e2e";
import { test } from "../../../../extension/fixtures.ts";
import { ExtensionSidebarPageObject } from "../../../../page-objects/extension-sidebar-page-object.ts";
import { ExtensionXPostPageObject } from "../../../../page-objects/extension-x-post-page-object.ts";
import { STAYED } from "../../../../page-objects/followed-page-element.ts";

// A public X post with a video (the Memex announcement).
const VIDEO_POST = "https://x.com/olivers_tools/status/2003467669782032737";

test("the first note from an X video opens the sidebar and keeps the same video button", async ({
  browser,
  screen,
  extension,
  signedInExtension,
}) => {
  void signedInExtension;
  const inPage = extension.inPage(browser);
  const post = new ExtensionXPostPageObject(screen, inPage);
  const sidebar = new ExtensionSidebarPageObject(inPage);
  // X puts its cookie question over the lower part of the window.
  await browser.setViewport({ width: 1280, height: 1200 });
  await extension.openWebsite(browser, VIDEO_POST);
  await post.pause.waitFor({ state: "visible" });
  // The player shows its buttons while the pointer is on it.
  await post.video.hover();
  await post.videoActions.waitFor({ state: "visible" });
  const button = await post.followVideoActions(browser);
  await post.videoActions.tap();
  await post.addTimestampNote.tap();

  await expect(sidebar.noteEditor).toBeVisible();
  await expect(sidebar.noteEditor).toHaveCount(1);
  expect(await button.read()).toEqual(STAYED);
});
