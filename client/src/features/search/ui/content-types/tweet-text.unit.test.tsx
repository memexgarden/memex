import { beforeAll, expect, it } from "vitest";
import { separateTweetAttachments } from "@app/common/features/core/utils/social-media/twitter-media";
import type { TweetContentEntity } from "@app/common/features/page-interactions/types";
import { createAppRuntimeConfig } from "@/features/core/live/create-app-runtime-config";
import { lazyMarkdownParser } from "@/features/core/live/ui/lazy-ui-modules";
import fixture from "@/features/testing/fixtures/content-types/x-post-image.json";
import { renderMarkup } from "../result-cards/test-render-markup";
import { SocialContent, getSocialPostDisplayText } from "./social-content";

const { legacy, core } = fixture.twitterPayload.result.tweetResult.result;
const photo = legacy.entities.media[0];
const caption = legacy.full_text.replace(photo.url, "").trim();
const tweet: TweetContentEntity = {
  id: fixture.tweetId,
  external_id: fixture.tweetId,
  type: "twitter",
  author_handle: core.user_results.result.core.screen_name,
  author_name: core.user_results.result.core.name,
  created_at: 0,
  updated_at: 0,
  text: legacy.full_text.replace(photo.url, photo.expanded_url),
  media: [{ type: "image", original_url: photo.media_url_https }],
  links: [
    { kind: "media", short_url: photo.url, expanded_url: photo.expanded_url },
  ],
};

beforeAll(async () => {
  await lazyMarkdownParser.load();
});

it.each(["grid", "list"] as const)(
  "omits the expanded photo link from the %s card",
  (viewMode) => {
    const markup = renderMarkup(
      <SocialContent
        entity={tweet}
        viewMode={viewMode}
        platformIcon="xLogo"
        runtimeConfig={createAppRuntimeConfig()}
      />,
    );
    expect(markup).toContain(caption);
    expect(markup).not.toContain(photo.expanded_url);
  },
);

it("hides a media attachment even when the status belongs to another account", () => {
  const quoted =
    fixture.twitterPayload.result.tweetResult.result.quoted_status_result
      .result;
  const attachment = quoted.legacy.entities.media[0];
  expect(quoted.core.user_results.result.core.screen_name).not.toBe(
    tweet.author_handle,
  );
  expect(
    getSocialPostDisplayText({
      ...tweet,
      text: caption + "\n" + attachment.expanded_url,
      media: [{ type: "image", original_url: attachment.media_url_https }],
      links: [
        {
          kind: "media",
          short_url: attachment.url,
          expanded_url: attachment.expanded_url,
        },
      ],
    }),
  ).toBe(caption);
});

it("removes only the attachment when both addresses are in the text", () => {
  const text = fixture.url + "\n" + photo.expanded_url;
  expect(getSocialPostDisplayText({ ...tweet, text })).toBe(fixture.url);
  expect(getSocialPostDisplayText({ ...tweet, text: photo.expanded_url })).toBe(
    "",
  );
});

it("preserves links to other posts and standalone media links", () => {
  expect(getSocialPostDisplayText({ ...tweet, text: fixture.url })).toBe(
    fixture.url,
  );
  expect(getSocialPostDisplayText({ ...tweet, links: [] })).toBe(tweet.text);
  expect(getSocialPostDisplayText({ ...tweet, text: legacy.full_text })).toBe(
    caption,
  );
});

it("respects the link kind when a photo URL is shared as a regular link", () => {
  const link = { short_url: photo.url, expanded_url: photo.expanded_url };
  expect(
    getSocialPostDisplayText({ ...tweet, links: [{ ...link, kind: "link" }] }),
  ).toBe(tweet.text);
  expect(
    getSocialPostDisplayText({
      ...tweet,
      text: legacy.full_text,
      links: [{ ...link, kind: "link" }],
    }),
  ).toBe(legacy.full_text);
});

it("consumes only one spelling of an attachment when its offsets are stale", () => {
  const attachment = {
    kind: "media" as const,
    short_url: photo.url,
    expanded_url: photo.expanded_url,
    start: 1,
    end: 2,
  };
  const text = photo.expanded_url + " " + photo.url;
  expect(
    getSocialPostDisplayText({ ...tweet, text, links: [attachment] }),
  ).toBe(photo.expanded_url);
  const links = [
    attachment,
    {
      kind: "link" as const,
      short_url: fixture.url,
      expanded_url: photo.expanded_url,
    },
  ];
  const body = getSocialPostDisplayText({ ...tweet, text, links });
  expect(body).toBe(photo.expanded_url);
  for (const ordinary of [fixture.url, photo.expanded_url]) {
    const text = ordinary + "\n" + photo.expanded_url;
    expect(getSocialPostDisplayText({ ...tweet, text, links })).toBe(ordinary);
  }
  expect(getSocialPostDisplayText({ ...tweet, text: body, links })).toBe(body);
});

it("keeps both ordinary occurrences when a saved caption is displayed again", () => {
  const ordinary = {
    kind: "link" as const,
    short_url: fixture.url,
    expanded_url: photo.expanded_url,
  };
  const repeated = [ordinary.expanded_url, ordinary.expanded_url].join("\n");
  const saved = separateTweetAttachments(repeated + "\n" + photo.url, [
    ordinary,
    { kind: "media", short_url: photo.url, expanded_url: photo.expanded_url },
  ]);
  expect(saved.text).toBe(repeated);
  expect(getSocialPostDisplayText({ ...tweet, ...saved })).toBe(repeated);
});
