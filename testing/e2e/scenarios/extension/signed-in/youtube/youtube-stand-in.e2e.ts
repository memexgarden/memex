import { expect } from "e2e";
import { test } from "../../../../extension/fixtures.ts";
import {
  missingAfterWait,
  SHORT_PAGE,
  VIDEO_PAGE,
  videoPageOf,
} from "../../../../extension/youtube-elements.ts";
import { ExtensionYoutubePageObject } from "../../../../page-objects/extension-youtube-page-object.ts";

// The stand-in must have what the extension needs on the real YouTube. The live
// check looks for the same elements there. When this fails after a change of
// `youtube-page-elements.ts`, change the stand-in too.

test("the stand-in for YouTube has each element that the extension needs on a video, on the next video and on a Short", async ({
  browser,
  screen,
  extension,
  signedInExtension,
}) => {
  void signedInExtension;
  const youtube = new ExtensionYoutubePageObject(
    screen,
    browser,
    extension.inPage(browser),
  );
  await extension.openWebsite(
    browser,
    "https://www.youtube.com/watch?v=aqz-KE-bpKQ",
  );
  expect(await missingAfterWait(browser, VIDEO_PAGE)).toEqual([]);

  const videoId = await youtube.openSuggestedVideo();
  expect(await missingAfterWait(browser, videoPageOf(videoId))).toEqual([]);

  await extension.openWebsite(
    browser,
    "https://www.youtube.com/shorts/qO_k1cFiMBM",
  );
  expect(await missingAfterWait(browser, SHORT_PAGE)).toEqual([]);
});
