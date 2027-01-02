import { randomUUID } from "node:crypto";
import { expect, it, onTestFinished } from "vitest";
import { SocialContentProviderService } from "../../social-content/services/social-content-provider-service";
import { resolveSocialContentProviderConfig } from "../../social-content/utils/provider-config";
import fixture from "../../twitter/testing/captures/x-api-video.derived-fixture.json";
import { createTwitterService } from "../live/create-social-services";
import { providerResponseTape } from "../live/provider-response-tape";
import { createExternalHttpReplay, createTestBackend } from "./api";
import { startTestFunctionRuntime } from "./test-function-runtime";
import { BACKGROUND_WORKER_USER_ID_HEADER } from "../utils/background-worker-service-auth";
import { X_API_BASE_URL, X_POST_QUERY } from "../../social-content/utils/x-api";

it.each(["direct", "sync"])(
  "stores the caption and attached video on a %s X save",
  async (path) => {
    // A fresh redacted ID avoids reusing the shared content of an earlier save.
    const tweetId = BigInt(
      "0x" + randomUUID().replaceAll("-", "").slice(0, 15),
    ).toString();
    const post: typeof fixture.post = JSON.parse(
      JSON.stringify(fixture.post).replaceAll(fixture.post.data.id, tweetId),
    );
    const attachment = post.data.entities.urls[0];
    const video = post.includes.media[0];
    const expected = {
      text: Array.from(post.data.text)
        .slice(0, attachment.start)
        .join("")
        .trimEnd(),
      author_name: post.includes.users[0].name,
      links: [
        {
          kind: "media",
          removed_from_text: true,
          short_url: attachment.url,
          expanded_url: attachment.expanded_url,
          media_key: video.media_key,
        },
      ],
      media: [
        {
          type: "video",
          duration: video.duration_ms / 1000,
          thumbnail: { original_url: video.preview_image_url },
        },
      ],
    };
    const backend = await createTestBackend();
    onTestFinished(() => backend.close());
    const user = await backend.createUser();
    const token = randomUUID();
    const env: Record<string, string> = {
      MEMEX_SOCIAL_X_PROVIDER_MODE: "x",
      X_API_BEARER_TOKEN: token,
    };
    const replay =
      path === "sync"
        ? undefined
        : createExternalHttpReplay([
            {
              provenance: fixture.provenance,
              request: {
                method: "GET",
                url: `${X_API_BASE_URL}/2/tweets/${tweetId}?${new URLSearchParams(X_POST_QUERY)}`,
                headers: { authorization: "[REDACTED]" },
                body: null,
              },
              outcome: {
                type: "response",
                status: 200,
                headers: { "content-type": "application/json" },
                body: JSON.stringify(post),
              },
            },
          ]);
    const provider = new SocialContentProviderService({
      config: resolveSocialContentProviderConfig((key) => env[key]),
      responseTape: providerResponseTape,
      fetchX:
        replay?.fetch ??
        (async () => {
          throw new Error("Sync must use the prefetched post");
        }),
    });
    const runtime = await startTestFunctionRuntime(
      backend.stack,
      {
        twitter: createTwitterService(provider.acquire),
      },
      { xBearerToken: token },
    );
    onTestFinished(() => runtime.close());
    const response = await fetch(
      `${runtime.functionsUrl}/save-content-entity`,
      {
        method: "POST",
        headers: {
          ...runtime.workerHeaders,
          [BACKGROUND_WORKER_USER_ID_HEADER]: user.id,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          data: { type: "twitter", external_id: tweetId },
          ...(path === "sync" ? { prefetchedXPost: post } : {}),
          skipEnrichmentScheduling: true,
        }),
      },
    );
    expect(response.status, await response.text()).toBe(200);
    replay?.assertExhausted();
    const { rows } = await backend.db.query(
      `select e.metadata, r.fetch_status
     from public.content_processing_requests r
     join public.content_entities e on e.id = r.content_entity_id
     join public.user_content_entities l on l.content_id = e.id and l.user_id = r.user_id
     where r.user_id = $1 and e.type = 'twitter' and e.external_id = $2`,
      [user.id, tweetId],
    );
    expect(rows).toMatchObject([
      { fetch_status: "completed", metadata: expected },
    ]);
  },
  60000,
);
