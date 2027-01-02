import type { Browser } from "@e2e-dev/web";
import { expect } from "e2e";
import { test } from "../extension/fixtures.ts";
import type { ExtensionHarness } from "../extension/helpers.ts";
import {
  missingAfterWait,
  SHORT_PAGE,
  VIDEO_PAGE,
  videoPageOf,
  type YoutubeSelectors,
} from "../extension/youtube-elements.ts";
import { ExtensionYoutubePageObject } from "../page-objects/extension-youtube-page-object.ts";
import { recordFinding, type Finding, type LivePage } from "./findings.ts";

// Finds out if YouTube changed what the extension depends on. It needs no
// playback, because YouTube refuses that to many computers in data centers.
// scripts/live-youtube-verdict.ts reads the findings.

const VIDEO = "https://www.youtube.com/watch?v=aqz-KE-bpKQ";
const SHORT = "https://www.youtube.com/shorts/qO_k1cFiMBM";
const ATTEMPTS = 2;

/** Google's block page or a consent page in place of YouTube. */
async function getBlock(browser: Browser): Promise<string | undefined> {
  const { hostname, pathname } = new URL(await browser.url());
  return hostname === "www.youtube.com" ? undefined : hostname + pathname;
}

async function check(
  browser: Browser,
  page: LivePage,
  selectors: YoutubeSelectors,
): Promise<Finding> {
  const missing = await missingAfterWait(browser, selectors);
  const blocked = await getBlock(browser);
  return { page, missing, ...(blocked ? { blocked } : {}) };
}

/** Repeats a check that found something, because a page can load badly once. */
async function checkTwice(open: () => Promise<Finding>): Promise<Finding> {
  let finding = await open();
  for (let attempt = 1; attempt < ATTEMPTS && isBad(finding); attempt += 1)
    finding = await open();
  recordFinding(finding);
  return finding;
}

const isBad = ({ blocked, missing }: Finding) =>
  blocked !== undefined || missing.length > 0;

async function openPage(
  browser: Browser,
  extension: ExtensionHarness,
  youtube: ExtensionYoutubePageObject,
  url: string,
): Promise<void> {
  // `openWebsite` also fails on a block page, which is a finding here.
  await extension.openWebsite(browser, url).catch(async (error: unknown) => {
    if ((await getBlock(browser)) === undefined) throw error;
  });
  // Visitors from the EU can get this page first. It then opens the video.
  if ((await getBlock(browser))?.startsWith("consent.youtube.com")) {
    await youtube.rejectCookies.tap();
    await browser.waitForURL(/^https:\/\/www\.youtube\.com\//);
  }
}

test("YouTube's video page has what the toolbar needs, also after a move to another video", async ({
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
  const video = await checkTwice(async () => {
    await openPage(browser, extension, youtube, VIDEO);
    return check(browser, "video", VIDEO_PAGE);
  });
  expect(video).toEqual({ page: "video", missing: [] });

  await youtube.declineCookiesIfAsked();
  const next = await checkTwice(async () => {
    const videoId = await youtube.openSuggestedVideo();
    return check(browser, "next video", videoPageOf(videoId));
  });
  expect(next).toEqual({ page: "next video", missing: [] });
});

test("YouTube's page of a Short has the buttons that save it", async ({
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
  const short = await checkTwice(async () => {
    await openPage(browser, extension, youtube, SHORT);
    return check(browser, "short", SHORT_PAGE);
  });
  expect(short).toEqual({ page: "short", missing: [] });
});
