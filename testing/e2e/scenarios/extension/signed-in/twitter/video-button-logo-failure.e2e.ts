import { expect } from "e2e";
import { test } from "../../../../extension/fixtures.ts";
import { ExtensionXPostPageObject } from "../../../../page-objects/extension-x-post-page-object.ts";

// A real public X video post (the Memex announcement). X answers a
// "HeadlessChrome" user agent with an HTTP error, so headless runs use a
// desktop Chrome user agent by default (override with E2E_EXTENSION_USER_AGENT).
const POST_URL = "https://x.com/oli_tools/status/2003467669782032737";
const LOGO_FILE = "public/files/icons/memexlogosolid.svg";

test("a person sees one message when the logo of the X video buttons cannot load, and the button stays", async ({
  browser,
  screen,
  extension,
  signedInExtension,
  evidence,
}) => {
  expect(signedInExtension.id).toBeTruthy();
  const logo = await extension.failExtensionFile(browser, LOGO_FILE);
  try {
    const post = new ExtensionXPostPageObject(
      screen,
      extension.inPage(browser),
    );
    // X puts its cookie question over the lower part of the window.
    await browser.setViewport({ width: 1280, height: 1200 });
    await extension.openWebsite(browser, POST_URL);
    await post.pause.waitFor({ state: "visible" });
    await post.video.hover();
    await expect(post.videoActions).toBeVisible();
    await expect(post.logoError).toHaveCount(0);
    // The first use loads the code that draws the logo. The message closes
    // after a few seconds, so watch for it during the press.
    await Promise.all([
      post.videoActions.tap(),
      expect(post.logoError).toBeVisible({ timeout: 45_000 }),
    ]);
    await expect(post.logoError).toHaveCount(1);
    await expect(post.videoActions).toBeVisible();
    await evidence.capture("logo-failure", post.logoError, { layout: true });
  } finally {
    logo.restore();
  }
});
