/** The filters and pages of a search over recorded items in the real index. */
import { hashSecretToken } from "@app/common/features/core/utils/secret-token";
import { expect, test } from "vitest";
import capture from "../../../../../testing/e2e/captures/web-pages-two-domains.json";
import { createTestBackend } from "../../core/tests/api";
import { createTestBackendServices } from "../../core/tests/test-services";
import {
  loadTweetVideoTranscriptFixture,
  loadTweetYoutubeReferenceFixture,
} from "../../twitter/testing/fixtures";
import photoPost from "../../twitter/testing/preview-seeds/oli_tools/tweet-2035654211657240706.json";
import { parseTweetPayload } from "../../twitter/utils/parse-tweet-payload";
import {
  createRecordedSearch,
  type RecordedItem,
} from "../utils/test-recorded-search";

const videoPost = loadTweetVideoTranscriptFixture();
const textPost = loadTweetYoutubeReferenceFixture();
const postOf = (payload: unknown, tweetId: string): RecordedItem => {
  const { text, media } = parseTweetPayload(payload, tweetId);
  return { type: "twitter", text: { text }, media };
};
/** An article of en.wikipedia.org, a page of developer.mozilla.org and posts. */
const items = [
  ...capture.pages.map(({ url, title, html }) => ({
    type: "web",
    text: { url, title, html },
  })),
  postOf(photoPost, "2035654211657240706"),
  postOf(videoPost.tweetPayload, videoPost.tweetId),
  postOf(textPost.tweetPayload, textPost.tweetId),
];

async function setup() {
  const backend = await createTestBackend();
  const world = await createRecordedSearch(backend, undefined, undefined, {
    items,
  });
  const [article, docs, photo, video, text] = world.library;
  const find = async (
    input: NonNullable<Parameters<typeof world.search>[1]>,
  ) => {
    const { results, error } = await world.search(undefined, input);
    expect(error).toBeUndefined();
    return results.map(({ id }) => id).toSorted();
  };
  return { ...world, backend, find, article, docs, photo, video, text };
}

test("a site filter returns the pages of the site and its subdomains", async () => {
  const { find, library, article, docs } = await setup();

  expect(await find({ query: "" })).toEqual(library.toSorted());
  expect(await find({ query: "", siteDomains: ["mozilla.org"] })).toEqual([
    docs,
  ]);
  // Both pages have this word.
  for (const searchMode of ["lexical", "hybrid"] as const) {
    const known = { query: "known", searchMode };
    expect(await find(known)).toEqual(
      expect.arrayContaining([article, docs].toSorted()),
    );
    expect(await find({ ...known, siteDomains: ["mozilla.org"] })).toEqual([
      docs,
    ]);
    expect(await find({ ...known, siteDomains: ["en.wikipedia.org"] })).toEqual(
      [article],
    );
  }
});

test("a media filter leaves out the X posts without that media", async () => {
  const { find, searchPage, article, docs, photo, video } = await setup();
  const [withPhoto, withVideo] = [
    { twitterHasImage: true },
    { twitterHasVideo: true },
  ];

  for (const [mediaIntent, posts] of [
    [withPhoto, [photo]],
    [withVideo, [video]],
    [{ ...withPhoto, ...withVideo }, []],
  ] as const)
    expect(await find({ query: "", mediaIntent })).toEqual(
      [article, docs, ...posts].toSorted(),
    );

  // Only the post with the photo has this word.
  for (const searchMode of ["lexical", "hybrid"] as const) {
    const input = { query: "onboarding", searchMode, limit: 10 };
    // A new process does not reuse its first search of a library.
    await searchPage(input);
    const { results } = await searchPage(input);
    expect(results.map(({ id }) => id)).toContain(photo);

    const page = async (mediaIntent: object) =>
      (await searchPage({ ...input, mediaIntent })).results.map(({ id }) => id);
    expect(await page(withPhoto)).toContain(photo);
    expect(await page(withVideo)).not.toContain(photo);
  }
});

test("a shared search returns the matching passages when the caller asks", async () => {
  const { backend, search, docs, userId } = await setup();
  const token = crypto.randomUUID();
  await backend.db.query(
    `insert into public.shared_resources
       (owner_user_id, resource_type, access_mode, public_token,
        public_token_hash, metadata)
     values ($1, 'search_scope', 'public_link', $2, $3, $4::jsonb)`,
    [
      userId,
      token,
      await hashSecretToken(createTestBackendServices().crypto, token),
      JSON.stringify({ query: "fractional" }),
    ],
  );
  const byToken = async (includeChunkContext?: boolean) =>
    search(undefined, {
      publicToken: token,
      searchMode: "lexical",
      includeChunkContext,
    });

  const { results, chunkMatchContextsByResultId } = await byToken(true);
  expect(results.map(({ id }) => id)).toEqual([docs]);
  expect(chunkMatchContextsByResultId).toMatchObject({
    [docs]: [
      { chunks: [{ text: expect.stringContaining("a fractional value") }] },
    ],
  });

  const omitted = await byToken();
  expect(omitted.results).toHaveLength(1);
  expect(omitted.chunkMatchContextsByResultId).toEqual({});
});
