import { expect } from "e2e";
import { test } from "../../../../extension/fixtures.ts";
import { ExtensionSidebarPageObject } from "../../../../page-objects/extension-sidebar-page-object.ts";
import { ExtensionYoutubeShortsPageObject } from "../../../../page-objects/extension-youtube-shorts-page-object.ts";

// "Artemis II crew's first images from space" by NASA. A Short, because YouTube
// shows some machines of GitHub a robot check in place of a watch page. No other
// test uses it: their notes can make the shared profile show "Saved" even when
// the video is not in the library.
const VIDEO_ID = "43mvpb1Ujpo";
const VIDEO_URL = `https://www.youtube.com/shorts/${VIDEO_ID}`;

// The account's library entries for a video, by its video id.
const SAVED_VIDEO_SQL = `
    select ce.id
    from user_content_entities uce
    join content_entities ce on ce.id = uce.content_id
    where uce.user_id = $1 and ce.metadata->>'url' like $2
      and coalesce(ce.metadata->>'unsaved', 'false') <> 'true'`;

// The extension test backend has no YouTube provider.
test("a failed YouTube save shows a short error the person can see next to the open sidebar, and saves nothing", async ({
  browser,
  screen,
  extension,
  signedInExtension,
  extensionDb,
}) => {
  const params = [signedInExtension.id, `%${VIDEO_ID}%`];
  expect(await extensionDb.query(SAVED_VIDEO_SQL, params)).toHaveLength(0);

  await extension.openWebsite(browser, VIDEO_URL);
  const shorts = new ExtensionYoutubeShortsPageObject(
    screen,
    extension.inPage(browser),
  );
  await shorts.declineCookiesIfAsked();
  await browser.keyboard.press("Alt+n");
  const sidebar = new ExtensionSidebarPageObject(extension.inPage(browser));
  await sidebar.savePage.tap();

  // Visible: a short error, without the provider's response, its name or
  // the account it answered for.
  const toast = sidebar.notification;
  await expect(toast).toBeVisible({ timeout: 60_000 });
  const toastText = (await toast.textContent()) ?? "";
  expect(toastText).toContain(
    "Couldn't save this video right now. Please try again later.",
  );
  expect(toastText).not.toContain("{");
  expect(toastText.toLowerCase()).not.toContain("provider");
  expect(toastText.toLowerCase()).not.toContain("socialcrawl");
  expect(toastText.toLowerCase()).not.toContain("credits");
  expect(toastText).not.toContain("@");

  // Visible where the person looks: inside the window and not under the
  // open sidebar (left of its edge).
  // The toast slides in from below, so wait for where it settles.
  const viewportHeight = await browser.evaluate(() => window.innerHeight);
  const sidebarEdge = (await sidebar.resizeHandle.boundingBox())!;
  await expect
    .poll(async () => {
      const box = (await toast.boundingBox())!;
      return (
        box.x >= 0 &&
        box.y >= 0 &&
        box.y + box.height <= viewportHeight &&
        box.x + box.width <= sidebarEdge.x + sidebarEdge.width
      );
    })
    .toBe(true);

  // Persisted: nothing was saved for this video.
  expect(await extensionDb.query(SAVED_VIDEO_SQL, params)).toHaveLength(0);
  await expect(sidebar.savePage).toBeVisible();
});
