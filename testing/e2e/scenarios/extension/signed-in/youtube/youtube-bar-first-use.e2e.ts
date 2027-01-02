import type { Browser } from "@e2e-dev/web";
import { expect } from "e2e";
import { test } from "../../../../extension/fixtures.ts";
import type { ExtensionHarness } from "../../../../extension/helpers.ts";
import { ExtensionSidebarChatPageObject } from "../../../../page-objects/extension-sidebar-chat-page-object.ts";
import { ExtensionSidebarPageObject } from "../../../../page-objects/extension-sidebar-page-object.ts";
import { ExtensionStandbyPageObject } from "../../../../page-objects/extension-standby-page-object.ts";
import { ExtensionYoutubePageObject } from "../../../../page-objects/extension-youtube-page-object.ts";
import { STAYED } from "../../../../page-objects/followed-page-element.ts";

// The bar is on the page before the sidebar, whose code loads at the first use.
// "Me at the zoo" (19 s, the first YouTube video).
const VIDEO = "https://www.youtube.com/watch?v=jNQXAC9IVRw";

async function openVideo(
  browser: Browser,
  extension: ExtensionHarness,
  youtube: ExtensionYoutubePageObject,
) {
  await extension.openWebsite(browser, VIDEO);
  await youtube.addNote.waitFor({ state: "visible" });
}

test("the YouTube bar opens its own menu without the sidebar and stays", async ({
  browser,
  screen,
  extension,
  signedInExtension,
}) => {
  void signedInExtension;
  const inPage = extension.inPage(browser);
  const youtube = new ExtensionYoutubePageObject(screen, browser, inPage);
  await openVideo(browser, extension, youtube);
  const bar = await youtube.followActionBar();

  // The menu is part of the bar and needs no sidebar.
  await youtube.toolbarSettings.tap();
  await expect(youtube.hideToolbar).toBeVisible();
  expect(await bar.read()).toEqual(STAYED);
});

for (const control of [
  "addNote",
  "snapshot",
  "summarize",
  "transcript",
] as const) {
  test(`the first press of "${control}" opens the sidebar beside the same YouTube bar`, async ({
    browser,
    screen,
    extension,
    signedInExtension,
  }) => {
    void signedInExtension;
    const inPage = extension.inPage(browser);
    const youtube = new ExtensionYoutubePageObject(screen, browser, inPage);
    const sidebar = new ExtensionSidebarPageObject(inPage);
    const chat = new ExtensionSidebarChatPageObject(inPage);
    await openVideo(browser, extension, youtube);
    const bar = await youtube.followActionBar();

    await youtube[control].tap();

    // A question without an AI account opens the choice of one instead.
    await expect(
      sidebar.closeSidebar.or(chat.connectAiPrompt).first(),
    ).toBeVisible();
    await expect(youtube[control]).toBeVisible();
    expect(await bar.read()).toEqual(STAYED);
  });
}

test("the first press on the YouTube bar keeps the bar when Memex cannot load, and 'Try again' opens the notes once", async ({
  browser,
  screen,
  extension,
  signedInExtension,
}) => {
  void signedInExtension;
  const inPage = extension.inPage(browser);
  const youtube = new ExtensionYoutubePageObject(screen, browser, inPage);
  const sidebar = new ExtensionSidebarPageObject(inPage);
  const standby = new ExtensionStandbyPageObject(inPage);
  const failure = await extension.failExtensionFile(
    browser,
    // The press asks again under another address after the hover failed.
    "content-script-ui.js*",
  );
  try {
    await openVideo(browser, extension, youtube);
    const bar = await youtube.followActionBar();
    await youtube.addNote.tap();
    await expect(standby.loadError).toBeVisible();
    expect(await bar.read()).toEqual(STAYED);
  } finally {
    failure.restore();
  }

  await standby.tryAgain.tap();
  await expect(sidebar.noteEditor).toBeVisible();
  await expect(sidebar.noteEditor).toHaveCount(1);
});
