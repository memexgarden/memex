import { missingPostElements } from "../../../../page-objects/social-page-elements.ts";
import { expect } from "e2e";
import { test } from "../../../../extension/fixtures.ts";
import { ExtensionXPostPageObject } from "../../../../page-objects/extension-x-post-page-object.ts";

// X blocks HeadlessChrome; headless runs use a desktop Chrome user agent by
// default (override with E2E_EXTENSION_USER_AGENT). The test backend replays
// this post from the landing page sample library.
const POST_ID = "2089989746827407822";
const POST_URL = `https://x.com/i/status/${POST_ID}`;

// A request can be accepted and still fail before the post enters the library.
const BOOKMARK_SAVES_SQL = `
    select r.id
    from user_content_entity_tags link
    join user_content_entities library
      on library.user_id = link.user_id and library.content_id = link.content_entity_id
    join user_tags tag on tag.id = link.tag_id and tag.user_id = link.user_id
    join content_entities post on post.id = link.content_entity_id
    join content_processing_requests r
      on r.content_entity_id = post.id and r.user_id = link.user_id
    where r.overall_status = 'completed'
      and r.original_payload->'tag_ids' ? tag.id::text
      and link.user_id = $1 and tag.special_type = 'bookmark'
      and post.external_id = $2 and post.type = 'twitter'`;

test("a person bookmarks a post with X's own Bookmark button and Memex saves it with the Bookmark tag", async ({
  browser,
  screen,
  extension,
  signedInExtension,
  extensionDb,
}) => {
  const params = [signedInExtension.id, POST_ID];
  const before = await extensionDb.query(BOOKMARK_SAVES_SQL, params);

  await extension.openWebsite(browser, POST_URL);
  await expect(await missingPostElements(browser, "twitter")).toEqual([]);
  const post = new ExtensionXPostPageObject(screen, extension.inPage(browser));
  await post.bookmark.tap();

  await expect(post.savedNotification).toBeVisible({ timeout: 30_000 });
  await expect
    .poll(
      async () => (await extensionDb.query(BOOKMARK_SAVES_SQL, params)).length,
    )
    .toBe(before.length + 1);
});
