import { missingPostElements } from "../../../../page-objects/social-page-elements.ts";
import { expect } from "e2e";
import { test } from "../../../../extension/fixtures.ts";
import { ExtensionRedditPageObject } from "../../../../page-objects/extension-reddit-page-object.ts";

// A real public Reddit post (the same post as the captured Reddit response in
// server/src/features/reddit/testing/reddit3-post-1n7e3n9-response.json). Its
// title is read from the offline page, never written here.
const POST_URL =
  "https://www.reddit.com/r/Supplements/comments/1n7e3n9/largest_summary_of_supplements_for_depression/";

const SAVED_SQL = `
    select ce.id, ce.type, ce.metadata->>'title' as title
    from user_content_entities uce
    join content_entities ce on ce.id = uce.content_id
    join content_processing_requests request on request.user_id = uce.user_id and request.content_entity_id = ce.id
    where uce.user_id = $1 and request.original_payload->'data'->>'url' = $2 and request.fetch_status = 'completed'`;

test('a person saves a Reddit post with the "Save to Memex" button in its action row', async ({
  browser,
  screen,
  extension,
  signedInExtension,
  extensionDb,
}) => {
  const params = [signedInExtension.id, POST_URL];
  expect(await extensionDb.query(SAVED_SQL, params)).toHaveLength(0);

  await extension.openWebsite(browser, POST_URL);
  await expect(await missingPostElements(browser, "reddit")).toEqual([]);
  const reddit = new ExtensionRedditPageObject(screen);
  if (await reddit.isBotCheck()) {
    // Source failure (not a product result): Reddit refuses the headless
    // test browser.
    throw new Error(
      "Reddit served a block page (bot check or network block) instead of the post",
    );
  }
  const pageTitle = (await browser.title()).replace(/\s*:\s*r\/\w+$/i, "");

  await reddit.saveToMemex.first().tap();

  // Visible: the button reports the save.
  await expect(reddit.savedToMemex.first()).toBeVisible({ timeout: 30_000 });
  await expect(reddit.saveError).toBeHidden();
  // Persisted: this click saved the post as a Reddit item with the title in the recording.
  await expect
    .poll(async () =>
      (
        await extensionDb.query<{ type: string; title: string }>(
          SAVED_SQL,
          params,
        )
      ).map((row) => [row.type, row.title]),
    )
    .toEqual([["reddit", pageTitle]]);
});
