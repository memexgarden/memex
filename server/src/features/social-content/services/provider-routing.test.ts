import { Effect } from "effect";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { afterEach, expect, it, vi } from "vitest";
import { ReplayMemexGardenContentLogic } from "../../content-api/logic/replay-memex-garden-content-logic";
import { createSocialProvider } from "../../core/live/create-social-provider";
import { SafeOutboundRequestService } from "../../core/services/safe-outbound-request-service";
import {
  loadLinkedInXuelaiRobinWangQuoteHtmlFixture,
  LINKEDIN_XUELAI_ROBIN_WANG_QUOTE_POST_URL,
  LINKEDIN_XUELAI_ROBIN_WANG_QUOTED_POST_URL,
} from "../../linkedIn/testing/fixtures";
import {
  loadYoutubeChannelAboutFixture,
  loadYoutubeTweetReferenceFixture,
} from "../../youtube/testing/fixtures";
import {
  createTwitterService,
  createInstagramService,
} from "../../core/live/create-social-services";
import { runBoundaryEffect } from "../../core/utils/boundary-effect";
import { getSaveContentUrls } from "../../page-interactions/utils/get-save-content-urls";
import videoPost from "../../twitter/testing/tweet-2033205282717741395.json";
import capture from "../../twitter/testing/captures/x-api-post-1254848053070135297.json";
import { TWEET_FIXTURE_ID } from "../../twitter/testing/fixtures";
import { parseTweetPayload } from "../../twitter/utils/parse-tweet-payload";
import { toTwitterTweetPayload } from "../utils/x";
import { getSocialContentProviderCapabilities } from "../types";
import {
  resolveSocialContentProviderConfig,
  usesGarden,
} from "../utils/provider-config";
import { createProviderResponseTape } from "../utils/provider-response-tape";
import nasa from "../../instagram/testing/instagram-profile-nasa.derived-fixture.json";
import instagram from "./instagram-post-flat-neuranne.fixture.json";

const post = JSON.parse(capture.outcome.body);
const tweetId: string = post.data.id;
const url = "https://x.com/NASA/status/" + tweetId;
const profile = "https://x.com/NASA";
const instagramUrl = instagram.data.item.url;

function setup(env: Record<string, string> = {}) {
  const read = (key: string) => env[key];
  const config = resolveSocialContentProviderConfig(read);
  const tape = createProviderResponseTape(new AsyncLocalStorage());
  const service = createSocialProvider(config, tape);
  const twitter = createTwitterService(service.acquire.bind(service));
  const transport = vi
    .spyOn(globalThis, "fetch")
    .mockRejectedValue(new Error("Unexpected request"));
  return { read, config, tape, service, twitter, transport };
}
afterEach(() => {
  vi.restoreAllMocks();
});

it("skips prefetched and explicitly local X items during managed saves", () => {
  expect(
    getSaveContentUrls({
      items: [
        { data: { url }, prefetchedXPost: post },
        {
          data: { url: profile },
          prefetchedXProfile: post.includes.users[0],
        },
        { data: { url }, provider: "rapidapi" },
        { data: { url: instagramUrl }, provider: "rapidapi" },
      ],
    }),
  ).toEqual({ urls: [instagramUrl], hasLocalItems: true });
});

it("uses the same attachment metadata for a marketplace fetch and a migration", async () => {
  const { twitter, transport } = setup({
    MEMEX_SOCIAL_X_PROVIDER_MODE: "rapidapi",
    RAPIDAPI_KEY: randomUUID(),
  });
  const raw = gunzipSync(
    Buffer.from(
      readFileSync(
        new URL(
          "../../twitter/testing/twttrapi/tweet-2033205282717741395.json.gz.base64",
          import.meta.url,
        ),
        "utf8",
      ),
      "base64",
    ),
  ).toString();
  transport.mockImplementation(async () => new Response(raw));
  const ordinary = parseTweetPayload(
    await runBoundaryEffect(twitter.fetchTweet(TWEET_FIXTURE_ID)),
    TWEET_FIXTURE_ID,
  );
  const imported = parseTweetPayload(
    await runBoundaryEffect(
      twitter.fetchTweet(TWEET_FIXTURE_ID, { provider: "rapidapi" }),
    ),
    TWEET_FIXTURE_ID,
  );
  expect(ordinary.text).toBe(imported.text);
  expect(ordinary.links).toEqual(imported.links);
  expect(ordinary.media[0]?.type).toBe("video");
  expect(
    transport.mock.calls.map(([target]) => new URL(String(target)).host),
  ).toEqual(["twttrapi.p.rapidapi.com", "twttrapi.p.rapidapi.com"]);
});

it("keeps local X requests out of a mixed managed batch and records the actual mode", async () => {
  const { config, tape, service, twitter, transport } = setup();
  const key = randomUUID();
  const userId = randomUUID();
  const hasOwnXKeys = vi.fn(() => Effect.succeed(true));
  const { recording } = await runBoundaryEffect(
    tape.recordProviderResponses("memex", () =>
      runBoundaryEffect(
        tape.acquireThroughTape("instagram-post", { url: instagramUrl }, () =>
          Effect.succeed(instagram.data),
        ),
      ),
    ),
  );
  const requestContent = vi.fn(async () => ({
    version: 1 as const,
    url: instagramUrl,
    contentType: "instagram" as const,
    fetchedAt: new Date().toISOString(),
    entity: {},
    relatedEntities: [],
    storage: { bucket: "", path: "" },
    providerMode: recording.providerMode,
    providerResponses: recording.responses,
  }));
  const workflow = new ReplayMemexGardenContentLogic({
    usesGarden: (type) => usesGarden(config, type),
    hasOwnXKeys,
    responseTape: tape,
    readCredential: async () => ({
      kind: "instance-token",
      value: randomUUID(),
    }),
    requestContent,
  });
  transport.mockResolvedValueOnce(Response.json(post));
  const run = async () => {
    expect(
      await runBoundaryEffect(
        service.acquire("instagram-post", { url: instagramUrl }),
      ),
    ).toEqual(instagram.data);
    return runBoundaryEffect(
      tape.recordProviderResponses("memex", () =>
        runBoundaryEffect(twitter.fetchTweet(tweetId, { bearerToken: key })),
      ),
    );
  };
  const saved = await runBoundaryEffect(
    workflow.execute({
      userId,
      urls: [url, profile, instagramUrl, instagramUrl],
      signal: new AbortController().signal,
      run,
    }),
  );
  expect(hasOwnXKeys).toHaveBeenCalledExactlyOnceWith(userId);
  expect(requestContent).toHaveBeenCalledTimes(1);
  expect(requestContent).toHaveBeenCalledWith(
    expect.anything(),
    instagramUrl,
    expect.anything(),
  );
  expect(saved.recording.providerMode).toBe("x");
  expect(JSON.stringify(saved.recording)).not.toContain(key);
  expect(transport).toHaveBeenCalledTimes(1);
  expect(
    new Headers(transport.mock.calls[0][1]?.headers).get("authorization"),
  ).toBe("Bearer " + key);
  expect(String(transport.mock.calls[0][0])).toBe(capture.request.url);
});

it("does not charge a managed account when saved X credentials fail", async () => {
  const { config, tape } = setup();
  const readCredential = vi.fn(async () => null);
  const workflow = new ReplayMemexGardenContentLogic({
    usesGarden: (type) => usesGarden(config, type),
    hasOwnXKeys: () => Effect.fail(new Error("invalid saved key")),
    responseTape: tape,
    readCredential,
    requestContent: vi.fn(),
  });
  await expect(
    runBoundaryEffect(
      workflow.execute({
        userId: randomUUID(),
        urls: [url],
        signal: new AbortController().signal,
        run: vi.fn(),
      }),
    ),
  ).rejects.toThrow("invalid saved key");
  expect(readCredential).not.toHaveBeenCalled();
});

it("never sends user tokens to the marketplace or retries a refusal with server keys", async () => {
  const { twitter, transport } = setup({
    MEMEX_SOCIAL_PROVIDER_MODE: "rapidapi",
    RAPIDAPI_KEY: randomUUID(),
  });
  transport.mockResolvedValueOnce(new Response(null, { status: 401 }));
  await expect(
    runBoundaryEffect(
      twitter.fetchTweet(tweetId, {
        bearerToken: randomUUID(),
        provider: "rapidapi",
      }),
    ),
  ).rejects.toMatchObject({ code: "authentication_failed" });
  expect(transport).toHaveBeenCalledTimes(1);
  expect(String(transport.mock.calls[0][0])).toBe(capture.request.url);
});

it("advertises only the enabled platform operations and keeps secrets private", async () => {
  const key = randomUUID();
  const { read, config, service, transport } = setup({
    MEMEX_SOCIAL_PROVIDER_MODE: "disabled",
    MEMEX_SOCIAL_X_PROVIDER_MODE: "rapidapi",
    RAPIDAPI_KEY: key,
    MEMEX_SOCIAL_INSTAGRAM_PROVIDER_MODE: "socialcrawl",
    SOCIALCRAWL_API_KEY: randomUUID(),
    MEMEX_SOCIAL_PROVIDER_OPERATIONS: "x-post,instagram-profile,reddit-post",
  });
  const capabilities = getSocialContentProviderCapabilities(read);
  expect(capabilities.operations).toEqual(["x-post", "instagram-profile"]);
  expect(capabilities.configured).toBe(true);
  expect(capabilities.platforms).toEqual({
    x: "rapidapi",
    instagram: "socialcrawl",
  });
  expect(JSON.stringify(capabilities)).not.toContain(key);
  expect(usesGarden(config, "twitter")).toBe(false);
  await expect(
    runBoundaryEffect(
      service.acquire(
        "x-profile",
        { handle: "NASA" },
        { userBearerToken: key },
      ),
    ),
  ).rejects.toMatchObject({ code: "unsupported_operation" });
  await expect(
    runBoundaryEffect(service.acquire("reddit-post", {})),
  ).rejects.toMatchObject({ code: "not_configured" });
  expect(transport).not.toHaveBeenCalled();
});

it.each(["x", "rapidapi", "socialcrawl", "custom", "unknown"])(
  "rejects incomplete %s configuration before dispatch",
  (mode) => {
    expect(() =>
      resolveSocialContentProviderConfig((name) =>
        name === "MEMEX_SOCIAL_X_PROVIDER_MODE" ? mode : undefined,
      ),
    ).toThrow();
  },
);

it("rejects custom routing when only the managed endpoint has credentials", () => {
  const env: Record<string, string> = {
    MEMEX_SOCIAL_X_PROVIDER_MODE: "custom",
    MEMEX_SOCIAL_API_URL: "https://example.com",
    MEMEX_SOCIAL_API_KEY: randomUUID(),
  };
  expect(() => resolveSocialContentProviderConfig((name) => env[name])).toThrow(
    "MEMEX_SOCIAL_CUSTOM_URL and MEMEX_SOCIAL_CUSTOM_KEY",
  );
});

it("preserves YouTube video and channel identities through RapidAPI", async () => {
  const { service, transport } = setup({
    MEMEX_SOCIAL_PROVIDER_MODE: "rapidapi",
    RAPIDAPI_KEY: randomUUID(),
  });
  const { videoId, rawVideoInfoBody, videoInfo } =
    loadYoutubeTweetReferenceFixture();
  const { rawBody, channelInfo } = loadYoutubeChannelAboutFixture();
  transport
    .mockResolvedValueOnce(Response.json(rawVideoInfoBody))
    .mockResolvedValueOnce(Response.json(rawBody));
  expect(
    await runBoundaryEffect(service.fetchVideoInfo(videoId)),
  ).toMatchObject({
    id: videoId,
    title: videoInfo.title,
    channel_id: videoInfo.channel_id,
  });
  expect(
    await runBoundaryEffect(service.fetchChannelInfo(channelInfo.id)),
  ).toMatchObject({
    id: channelInfo.id,
    title: channelInfo.title,
    channelHandle: channelInfo.channelHandle,
  });
});

it("routes Instagram profiles to RapidAPI and stops on a refused key", async () => {
  const { service, transport } = setup({
    MEMEX_SOCIAL_INSTAGRAM_PROVIDER_MODE: "rapidapi",
    RAPIDAPI_KEY: randomUUID(),
  });
  const instagramService = createInstagramService(service.acquire);
  transport.mockResolvedValueOnce(new Response(null, { status: 403 }));
  await expect(
    runBoundaryEffect(instagramService.fetchProfile(nasa.owner.username)),
  ).rejects.toMatchObject({ code: "authentication_failed" });
  expect(transport).toHaveBeenCalledTimes(1);
  const target = new URL(String(transport.mock.calls[0][0]));
  expect(target.hostname).toBe(
    "instagram-downloader-v2-scraper-reels-igtv-posts-stories.p.rapidapi.com",
  );
  expect(target.searchParams.get("url")).toBe(
    `https://www.instagram.com/${nasa.owner.username}/`,
  );
});

it("extracts a quoted post from a public LinkedIn page with no provider key", async () => {
  const config = resolveSocialContentProviderConfig((key) =>
    key === "MEMEX_SOCIAL_PROVIDER_MODE" ? "public" : undefined,
  );
  const outbound = new SafeOutboundRequestService(
    async () => new Response(loadLinkedInXuelaiRobinWangQuoteHtmlFixture()),
    async () => ["93.184.216.34"],
  );
  const provider = createSocialProvider(
    config,
    createProviderResponseTape(new AsyncLocalStorage()),
    outbound,
  );
  expect(
    await runBoundaryEffect(
      provider.acquire("linkedin-post", {
        url: LINKEDIN_XUELAI_ROBIN_WANG_QUOTE_POST_URL,
      }),
    ),
  ).toMatchObject({
    quotedPostUrl: LINKEDIN_XUELAI_ROBIN_WANG_QUOTED_POST_URL,
  });
});

it("reports marketplace refusals without disclosing provider response bodies", async () => {
  const { twitter, transport } = setup({
    MEMEX_SOCIAL_X_PROVIDER_MODE: "rapidapi",
    RAPIDAPI_KEY: randomUUID(),
  });
  const privateText = randomUUID();
  transport.mockResolvedValueOnce(new Response(privateText, { status: 401 }));
  await expect(
    runBoundaryEffect(twitter.fetchTweet(tweetId)),
  ).rejects.toMatchObject({
    code: "authentication_failed",
    message: expect.not.stringContaining(privateText),
  });
  expect(transport.mock.calls[0][1]?.redirect).toBe("error");
});

it("preserves attachment metadata when normalizing a flat X post", () => {
  const { legacy } = videoPost.result.tweetResult.result;
  const video = legacy.entities.media[0];
  const saved = parseTweetPayload(
    toTwitterTweetPayload(legacy, TWEET_FIXTURE_ID),
    TWEET_FIXTURE_ID,
  );
  expect(saved.text).toBe(
    legacy.full_text
      .slice(legacy.display_text_range[0], legacy.display_text_range[1])
      .replaceAll("&amp;", "&"),
  );
  expect(saved.media[0]?.type).toBe("video");
  expect(saved.links).toContainEqual(
    expect.objectContaining({
      kind: "media",
      expanded_url: video.expanded_url,
    }),
  );
});

it("still fetches local X when managed content is offline in the same batch", async () => {
  const { config, tape, twitter, transport } = setup({
    MEMEX_SOCIAL_X_PROVIDER_MODE: "x",
    X_API_BEARER_TOKEN: randomUUID(),
  });
  const workflow = new ReplayMemexGardenContentLogic({
    usesGarden: (type) => usesGarden(config, type),
    hasOwnXKeys: vi.fn(),
    responseTape: tape,
    readCredential: async () => ({
      kind: "instance-token",
      value: randomUUID(),
    }),
    requestContent: async () => {
      throw new Error("offline");
    },
  });
  transport.mockResolvedValueOnce(Response.json(post));
  const result = await runBoundaryEffect(
    workflow.execute({
      userId: randomUUID(),
      urls: [instagramUrl, url],
      signal: new AbortController().signal,
      run: () => runBoundaryEffect(twitter.fetchTweet(tweetId)),
    }),
  );
  expect(parseTweetPayload(result, tweetId).author_name).toBe(
    post.includes.users[0].name,
  );
  expect(transport).toHaveBeenCalledTimes(1);
});

it("does not run a disabled channel search to resolve a YouTube handle", async () => {
  const { service, transport } = setup({
    MEMEX_SOCIAL_PROVIDER_MODE: "rapidapi",
    RAPIDAPI_KEY: randomUUID(),
    MEMEX_SOCIAL_PROVIDER_OPERATIONS: "youtube-channel",
  });
  await expect(
    runBoundaryEffect(service.fetchChannelInfo("@NASA")),
  ).rejects.toMatchObject({
    code: "unsupported_operation",
  });
  expect(transport).not.toHaveBeenCalled();
});
