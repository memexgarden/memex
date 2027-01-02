import { expect } from "e2e";
import { test } from "../../../../extension/fixtures.ts";
import { ExtensionSidebarPageObject } from "../../../../page-objects/extension-sidebar-page-object.ts";
import { ExtensionXPostPageObject } from "../../../../page-objects/extension-x-post-page-object.ts";

// Headless runs use a desktop Chrome user agent by default for X (override
// with E2E_EXTENSION_USER_AGENT). The test backend rejects this post so that
// the extension shows both failure messages.
const POST_URL = "https://x.com/anomalyco/status/2131079724319506701";

for (const width of [390, 500])
  test(`a person reads both messages of a failed save over the open sidebar at ${width} px`, async ({
    browser,
    screen,
    extension,
    signedInExtension,
    extensionDb,
    evidence,
  }) => {
    expect(signedInExtension.id).toBeTruthy();
    await extension.openWebsite(browser, POST_URL);
    await browser.setViewport({ width, height: 844 });
    const inPage = extension.inPage(browser);
    const post = new ExtensionXPostPageObject(screen, inPage);
    await post.bookmark.tap();
    await browser.keyboard.press("Alt+n");
    const sidebar = new ExtensionSidebarPageObject(inPage);
    await expect(sidebar.noteEditor).toBeVisible();

    // The save counts as done until the provider refuses it. That message goes
    // after 5 seconds, unless the pointer rests on it.
    if (!(await post.dismissFailedSave.isVisible()))
      await post.savedNotification.or(post.dismissFailedSave).first().hover();
    // A hover needs the button to be on top, and it keeps the message open.
    await post.chatWithSupport.hover();
    await expect(post.dismissFailedSave).toBeVisible();
    await evidence.capture("failed-save", undefined, { layout: true });
    const error = (await post.saveError.boundingBox())!;
    const notification = (await post.dismissFailedSave.boundingBox())!;
    expect(error.y).toBeGreaterThan(notification.y + notification.height);
    expect(error.x).toBeGreaterThanOrEqual(0);
    expect(error.x + error.width).toBeLessThanOrEqual(width);
    expect(error.y + error.height).toBeLessThanOrEqual(844);
    const rows = await extensionDb.query<{
      fetch_status: string;
      original_payload: { data: { url: string }; tag_ids: string[] };
    }>(
      "select fetch_status,original_payload from content_processing_requests where user_id=$1 and original_payload->'data'->>'url' like $2",
      [signedInExtension.id, "%2131079724319506701%"],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      fetch_status: "failed",
      original_payload: {
        data: { url: POST_URL },
        tag_ids: [expect.any(String)],
      },
    });
    await post.dismissFailedSave.tap();
    await expect(post.dismissFailedSave).toBeHidden();
    await expect(post.saveError).toBeVisible();
  });
