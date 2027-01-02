import { loadFacebookReelFixture } from "@app/common/features/testing/utils/facebook-fixtures";
import { Effect } from "effect";
import { expect, it } from "vitest";
import { TestFacebookService } from "../../core/tests/test-facebook-service";
import { getFacebookPostData } from "./get-facebook-post-data";

it("keeps reel audio when Facebook omits the thumbnail", async () => {
  const { url, payload, expected } = loadFacebookReelFixture();
  delete payload.results.thumbnail_uri;
  const facebook = new TestFacebookService({ postsByUrl: { [url]: payload } });
  const post = await Effect.runPromise(
    getFacebookPostData({ sourceUrl: url, deps: { services: { facebook } } }),
  );
  const video = post.media.find((item) => item.type === "video");
  expect(expected.audioUrl).toBeTruthy();
  expect(video?.audio_url).toBe(expected.audioUrl);
  expect(video?.original_url).toBe(expected.audioUrl);
  expect(video?.thumbnail).toBeUndefined();
});
