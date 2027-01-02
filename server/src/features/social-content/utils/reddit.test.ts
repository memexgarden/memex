import { Effect } from "effect";
import { expect, it } from "vitest";
import { createRedditService } from "../../core/live/create-social-services";
import { loadRedditVideoFixture } from "../../reddit/testing/fixtures";
import { resolveSocialContentProviderConfig } from "./provider-config";

const { postUrl, rawBody } = loadRedditVideoFixture();
const recordedPost = rawBody.body!.post!;
const recordedVideo = recordedPost.secure_media!.reddit_video!;
// Reddit escapes the address twice.
const streamUrl = recordedVideo.hls_url!.replaceAll("&amp;amp;", "&");

/** Reddit's own post record, as a provider passes it on. */
async function readPost(video: Partial<typeof recordedVideo>) {
  const { media: _media, ...post } = recordedPost;
  const reddit = createRedditService({
    config: resolveSocialContentProviderConfig(() => undefined),
    acquire: () =>
      Effect.succeed({
        post: { ...post, secure_media: { reddit_video: video } },
      }),
  });
  const { entity } = await Effect.runPromise(reddit.fetchPostByUrl(postUrl));
  return entity.media?.find((entry) => entry.type === "video");
}

it("keeps the video file and the audio stream of a native Reddit video", async () => {
  expect(await readPost(recordedVideo)).toMatchObject({
    original_url: recordedVideo.fallback_url,
    audio_url: streamUrl,
  });
});

it("keeps a native Reddit video that has only a stream", async () => {
  const { fallback_url: _file, ...stream } = recordedVideo;

  expect(await readPost(stream)).toMatchObject({
    original_url: streamUrl,
  });
});
