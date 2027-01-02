import { expect } from "e2e";
import { test } from "../../../../extension/fixtures.ts";
import { ExtensionYoutubePageObject } from "../../../../page-objects/extension-youtube-page-object.ts";
import { ExtensionSidebarPageObject } from "../../../../page-objects/extension-sidebar-page-object.ts";
import { InPageUiSettingsPageObject } from "../../../../page-objects/in-page-ui-settings-page-object.ts";

// "Me at the zoo" lasts 19 seconds. The selected middle half runs from
// second 4 to second 14, allowing for rounding to the nearest pixel.
const VIDEO = "https://www.youtube.com/watch?v=jNQXAC9IVRw";
const RANGE = /Add Note\s*00:0[45]\s*–\s*00:1[45]/;

test("the YouTube toolbar shows both note times and keeps the timeline open after a drag", async ({
  browser,
  extension,
  screen,
  signedInExtension,
  evidence,
}) => {
  void signedInExtension;
  await browser.newTab();
  const youtube = new ExtensionYoutubePageObject(
    screen,
    browser,
    extension.inPage(browser),
  );
  await extension.openWebsite(browser, VIDEO);
  await expect(youtube.logo).toBeVisible();
  await expect(youtube.saveVideo).toBeVisible();
  await expect(youtube.playbackSpeed).toBeVisible();
  await expect(youtube.toolbarSettings).toBeVisible();
  const logo = await youtube.logo.boundingBox();
  const save = await youtube.saveVideo.boundingBox();
  const speed = await youtube.playbackSpeed.boundingBox();
  const menu = await youtube.toolbarSettings.boundingBox();
  expect(logo!.x).toBeLessThan(save!.x);
  expect(speed!.x).toBeLessThan(menu!.x);
  await youtube.leaveToolbar();
  await expect(youtube.timeline).toBeHidden();
  await evidence.capture("toolbar", youtube.actionBar, { scale: 1 });

  await youtube.addNote.hover();
  await expect(youtube.timestamp).toBeVisible();
  await youtube.selectMiddleHalf();
  await expect(youtube.addNote).toHaveText(RANGE);
  await youtube.leaveToolbar();
  await expect(youtube.rangeStart).toBeVisible();
  await expect(youtube.rangeEnd).toBeVisible();
  await evidence.capture("selected-range", youtube.actionBar, { scale: 1 });

  // Reopen without touching the bar. The selection is per video, while
  // the preference to keep the timeline open is per tab.
  await extension.openWebsite(browser, VIDEO);
  await expect(youtube.addNote).toBeVisible();
  await expect(youtube.timeline).toBeVisible();
});

test("hiding the YouTube toolbar affects this tab, disabling it lasts until Settings turns it back on", async ({
  browser,
  screen,
  extension,
  extensionDb,
  signedInExtension,
  evidence,
}) => {
  const toolbarEnabled = async () => {
    const [row] = await extensionDb.query<{ enabled: boolean | null }>(
      "select (settings->'youtubeToolbar'->>'enabled')::boolean as enabled from user_profiles where id = $1",
      [signedInExtension.id],
    );
    return row?.enabled;
  };
  await browser.newTab();
  await extension.openWebsite(browser, VIDEO);
  const inPage = extension.inPage(browser);
  const youtube = new ExtensionYoutubePageObject(screen, browser, inPage);
  const sidebar = new ExtensionSidebarPageObject(inPage);
  const settings = new InPageUiSettingsPageObject(inPage);
  await youtube.toolbarSettings.tap();
  await expect(youtube.hideToolbar).toBeVisible();
  await expect(youtube.disableToolbar).toBeVisible();
  await evidence.capture("toolbar-menu", youtube.toolbarMenu, { scale: 1 });
  await evidence.capture("toolbar-menu-on-video", undefined, {
    layout: true,
    scale: 1,
  });
  await youtube.hideToolbar.tap();
  await expect(youtube.addNote).toBeHidden();
  await extension.openWebsite(browser, VIDEO);
  await browser.keyboard.press("Alt+n");
  await expect(sidebar.closeSidebar).toBeVisible();
  await expect(youtube.addNote).toBeHidden();
  await evidence.capture("hidden-in-tab", undefined, {
    layout: true,
    scale: 1,
  });

  await browser.newTab();
  await extension.openWebsite(browser, VIDEO);
  await expect(youtube.addNote).toBeVisible();
  await youtube.toolbarSettings.tap();
  await youtube.disableToolbar.tap();
  try {
    await expect(youtube.addNote).toBeHidden();
    await expect.poll(toolbarEnabled).toBe(false);
    await browser.newTab();
    await extension.openWebsite(browser, VIDEO);
    await browser.keyboard.press("Alt+n");
    await expect(sidebar.closeSidebar).toBeVisible();
    await expect(youtube.addNote).toBeHidden();
    await sidebar.settings.tap();
    await settings.inPageUiSection.tap();
    await expect(settings.youtubeToolbar).toBeVisible();
    await expect(settings.youtubeToolbar).not.toBeChecked();
    await settings.youtubeToolbar.hover();
    await evidence.capture("toolbar-settings", settings.dialog, { scale: 1 });
  } finally {
    // Restore the shared profile even if the visibility check failed.
    if (!(await settings.dialog.isVisible())) {
      if (!(await sidebar.closeSidebar.isVisible()))
        await browser.keyboard.press("Alt+n");
      await sidebar.settings.tap();
    }
    if (!(await settings.youtubeToolbar.isVisible())) {
      await settings.inPageUiSection.tap();
    }
    if (!(await settings.youtubeToolbar.isChecked())) {
      await settings.youtubeToolbar.tap();
    }
    await expect(settings.youtubeToolbar).toBeChecked();
    await expect.poll(toolbarEnabled).toBe(true);
  }
  await extension.openWebsite(browser, VIDEO);
  await expect(youtube.addNote).toBeVisible();
});
