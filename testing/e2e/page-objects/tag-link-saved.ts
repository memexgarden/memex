import type { Browser } from "@e2e-dev/web";

/** The answer to the next request that adds or removes a tag of an item. */
export function tagLinkSaved(browser: Browser) {
  return browser.waitForResponse("**/api/v1/rest/user_content_entity_tags?*");
}

/** The browser asks before it leaves, until the app handled that answer. */
export function canLeave(browser: Browser): Promise<boolean> {
  return browser.evaluate(() =>
    window.dispatchEvent(new Event("beforeunload", { cancelable: true })),
  );
}
