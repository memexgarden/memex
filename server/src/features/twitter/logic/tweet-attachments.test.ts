import { Effect } from "effect";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createTwitterLogic } from "../../core/live/x-workflows";
import { createTestBackendServices } from "../../core/tests/test-services";
import { openIsolatedDatabase } from "../../core/tests/isolated-database";
import { createTestSaveContentBackend } from "../../page-interactions/logic/test-save-content-backend";
import capture from "../testing/tweet-2033205282717741395.json";
import { getTweetBody } from "@app/common/features/core/utils/social-media/twitter-media";
import { TWEET_FIXTURE_ID } from "../testing/fixtures";

let database: Awaited<ReturnType<typeof openIsolatedDatabase>>;
beforeAll(async () => {
  database = await openIsolatedDatabase();
}, 60000);
afterAll(() => database?.close());
const { legacy } = capture.result.tweetResult.result;
const video = legacy.entities.media[0];

const caption = legacy.full_text
  .slice(legacy.display_text_range[0], legacy.display_text_range[1])
  .replaceAll("&amp;", "&");

it("uses a media key without a kind even if URL expansion made the offsets stale", () => {
  const expanded = legacy.full_text.replace(video.url, video.expanded_url);
  const links = [
    {
      short_url: video.url,
      expanded_url: video.expanded_url,
      media_key: video.media_key,
      start: video.indices[0],
      end: video.indices[1],
    },
  ];
  expect(getTweetBody(expanded, links).replaceAll("&amp;", "&")).toBe(caption);
  expect(getTweetBody(expanded, [{ ...links[0], media_key: undefined }])).toBe(
    expanded,
  );
});

it("stores the captured video separately from its caption", async () => {
  await database.query(
    "delete from public.content_entities where type = 'twitter' and external_id = $1",
    [TWEET_FIXTURE_ID],
  );
  const userId = await database.createUser();
  const twitter = createTwitterLogic({
    storage: createTestSaveContentBackend({ database, userId }).deps.storage,
    services: createTestBackendServices({
      db: database.db,
      overrides: { twitter: { fetchTweet: async () => capture } },
    }),
  });
  const result = await Effect.runPromise(
    twitter.fetchTweet(TWEET_FIXTURE_ID, userId),
  );
  const [row] = await database.query<{ metadata: unknown }>(
    "select metadata from public.content_entities where type = 'twitter' and external_id = $1",
    [TWEET_FIXTURE_ID],
  );
  expect(row.metadata).toMatchObject({
    text: caption,
    media: [{ type: "video" }],
    links: [
      {
        kind: "media",
        short_url: video.url,
        expanded_url: video.expanded_url,
        media_key: video.media_key,
      },
    ],
  });
  expect(result.text).toBe(caption);
});
