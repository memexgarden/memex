import type { Browser } from "@e2e-dev/web";

/** The answer to the next request that adds or removes a tag of an item. */
export function tagLinkSaved(browser: Browser) {
  return browser.waitForResponse("**/api/v1/rest/user_content_entity_tags?*");
}
