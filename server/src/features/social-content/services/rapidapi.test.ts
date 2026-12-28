import { AsyncLocalStorage } from "node:async_hooks";
import { afterEach, expect, it, vi } from "vitest";
import { createSocialProvider } from "../../core/live/create-social-provider";
import { createTiktokService } from "../../core/live/create-social-services";
import { runBoundaryEffect } from "../../core/utils/boundary-effect";
import { loadRedditFixture } from "../../reddit/testing/fixtures";
import tiktok from "../../tiktok/testing/post-detail-7603570874620382478.json";
import { loadYoutubeTweetReferenceFixture } from "../../youtube/testing/fixtures";
import { resolveSocialContentProviderConfig } from "../utils/provider-config";
import { createProviderResponseTape } from "../utils/provider-response-tape";

function setup() {
  const environment: Record<string, string> = {
    MEMEX_SOCIAL_PROVIDER_MODE: "rapidapi",
    RAPIDAPI_KEY: "test-rapidapi",
  };
  const config = resolveSocialContentProviderConfig((key) => environment[key]);
  const tape = createProviderResponseTape(new AsyncLocalStorage());
  const provider = createSocialProvider(config, tape);
  const transport = vi
    .spyOn(globalThis, "fetch")
    .mockRejectedValue(new Error("Unexpected request"));
  return {
    config,
    tape,
    provider,
    acquire: provider.acquire.bind(provider),
    transport,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

it("preserves transcript timing across recording and replay without the key", async () => {
  const { config, provider, tape, transport } = setup();
  const { videoId, rawTranscriptBody, transcriptSegments } =
    loadYoutubeTweetReferenceFixture();
  transport.mockResolvedValueOnce(Response.json(rawTranscriptBody));
  const read = () => runBoundaryEffect(provider.fetchTranscript(videoId, "en"));
  const { result, recording } = await runBoundaryEffect(
    tape.recordProviderResponses(config.mode, read),
  );
  expect(result.slice(0, 3)).toEqual(transcriptSegments.slice(0, 3));
  expect(JSON.stringify(recording)).not.toContain(config.apiKey);
  const receiver = createSocialProvider(
    resolveSocialContentProviderConfig(() => undefined),
    tape,
  );
  expect(
    await tape.replayProviderResponses(recording, () =>
      runBoundaryEffect(receiver.fetchTranscript(videoId, "en")),
    ),
  ).toEqual(result);
  expect(transport).toHaveBeenCalledTimes(1);
});

it("preserves the captured TikTok author, video and caption", async () => {
  const { acquire, transport } = setup();
  transport.mockResolvedValueOnce(Response.json(tiktok));
  const post = tiktok.itemInfo.itemStruct;
  const result = await runBoundaryEffect(
    createTiktokService(acquire).fetchPostDetail(post.id),
  );
  expect(result).toMatchObject({
    itemInfo: {
      itemStruct: {
        id: post.id,
        desc: post.desc,
        author: post.author,
        video: { playAddr: post.video.playAddr },
      },
    },
  });
});

it("reports a rejected marketplace key without trying another provider", async () => {
  const { acquire, transport } = setup();
  const { postUrl } = loadRedditFixture();
  transport.mockResolvedValueOnce(new Response(null, { status: 403 }));
  await expect(
    runBoundaryEffect(acquire("reddit-post", { url: postUrl })),
  ).rejects.toMatchObject({ code: "authentication_failed" });
  expect(transport).toHaveBeenCalledTimes(1);
});
