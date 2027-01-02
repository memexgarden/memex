import { randomUUID } from "node:crypto";
import { expect, it, onTestFinished } from "vitest";
import { loadRedditFixture } from "../../reddit/testing/fixtures";
import { SocialContentProviderService } from "../../social-content/services/social-content-provider-service";
import { resolveSocialContentProviderConfig } from "../../social-content/utils/provider-config";
import { createRedditService } from "../live/create-social-services";
import { providerResponseTape } from "../live/provider-response-tape";
import { BACKGROUND_WORKER_USER_ID_HEADER } from "../utils/background-worker-service-auth";
import { createExternalHttpReplay, createTestBackend } from "./api";
import { startTestFunctionRuntime } from "./test-function-runtime";

it("saves the Reddit post and comments from one request with the server's RapidAPI key", async () => {
  const { postUrl, rawBody, status, rateLimitHeaders } = loadRedditFixture();
  const host = "reddit3.p.rapidapi.com";
  const replay = createExternalHttpReplay([
    {
      provenance: {
        provider: "Reddit3",
        source:
          "reddit/testing/reddit3-post-1n7e3n9-response.json (first recorded in 1eac214856)",
        // The original fixture has no HTTP Date. Use the date it entered source control.
        capturedAt: "2026-03-27T15:19:16+07:00",
        redactions: ["request.headers.x-rapidapi-key"],
      },
      request: {
        method: "GET",
        url: `https://${host}/v1/reddit/post?url=${encodeURIComponent(postUrl)}`,
        headers: {
          "x-rapidapi-host": host,
          "x-rapidapi-key": "[REDACTED]",
        },
        body: null,
      },
      outcome: {
        type: "response",
        status,
        headers: rateLimitHeaders,
        body: JSON.stringify(rawBody),
      },
    },
  ]);
  const key = randomUUID();
  const requests: Request[] = [];
  const backend = await createTestBackend();
  onTestFinished(() => backend.close());
  const user = await backend.createUser();
  const runtime = await startTestFunctionRuntime(
    backend.stack,
    (environment) => {
      const config = resolveSocialContentProviderConfig(
        (name) => environment[name],
      );
      const provider = new SocialContentProviderService({
        config,
        responseTape: providerResponseTape,
        fetchRapidApi: (target, init) => {
          requests.push(new Request(target, init));
          return replay.fetch(target, init);
        },
      });
      return {
        reddit: createRedditService({ acquire: provider.acquire, config }),
      };
    },
    { rapidApi: { platforms: ["reddit"], key } },
  );
  onTestFinished(() => runtime.close());

  // A shared post cached by a previous run would bypass the provider entirely.
  const { post, post_comments } = rawBody.body;
  const externalId = `reddit:${post.subreddit}:${randomUUID()}`;
  const response = await fetch(`${runtime.functionsUrl}/save-content-entity`, {
    method: "POST",
    headers: {
      ...runtime.workerHeaders,
      [BACKGROUND_WORKER_USER_ID_HEADER]: user.id,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      data: {
        type: "reddit",
        permalink: post.permalink,
        external_id: externalId,
      },
      skipEnrichmentScheduling: true,
    }),
  });
  replay.assertExhausted();
  expect(response.status, await response.text()).toBe(200);
  expect(requests[0].redirect).toBe("error");
  expect(requests[0].headers.get("x-rapidapi-key")).toBe(key);

  const { rows } = await backend.db.query(
    `select e.metadata, r.fetch_status
     from public.content_processing_requests r
     join public.content_entities e on e.id = r.content_entity_id
     join public.user_content_entities l on l.content_id = e.id and l.user_id = r.user_id
     where r.user_id = $1 and e.type = 'reddit' and e.external_id = $2`,
    [user.id, externalId],
  );
  expect(rows).toMatchObject([
    {
      fetch_status: "completed",
      metadata: {
        title: post.title,
        author_name: post.author,
        subreddit_id: post.subreddit_id,
        comments: expect.arrayContaining([
          expect.objectContaining({ id: post_comments[0].id }),
        ]),
      },
    },
  ]);
}, 60000);
