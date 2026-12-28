import { expect, it, onTestFinished } from "vitest";
import { createTestBackend } from "./api";
import { AsyncLocalStorage } from "node:async_hooks";
import { TestInstagramService } from "./test-instagram-service";
import { SocialContentProviderService } from "../../social-content/services/social-content-provider-service";
import { wrapInstagramService } from "../../social-content/utils/instagram";
import { createProviderResponseTape } from "../../social-content/utils/provider-response-tape";
import { resolveSocialContentProviderConfig } from "../../social-content/utils/provider-config";
import { startTestFunctionRuntime } from "./test-function-runtime";
import { BACKGROUND_WORKER_USER_ID_HEADER } from "../utils/background-worker-service-auth";
import { loadRedditFixture } from "../../reddit/testing/fixtures";
import { mapReddit3PostToEntity } from "../../reddit/utils/reddit-post-mapping";
import video from "../../twitter/testing/captures/x-api-video.derived-fixture.json";
import capture from "../../twitter/testing/captures/x-api-post-1254848053070135297.json";
import instagram from "../../social-content/services/instagram-post-flat-neuranne.fixture.json";

async function setup(managedSocialPlatforms: string[]) {
  const backend = await createTestBackend();
  onTestFinished(() => backend.close());
  const user = await backend.createUser();
  const runtime = await startTestFunctionRuntime(
    backend.stack,
    (environment) => {
      // The default Instagram test service returns a post even when the
      // managed account is disconnected, starting unwanted enrichment.
      if (!managedSocialPlatforms.includes("instagram")) return {};
      const provider = new SocialContentProviderService({
        config: resolveSocialContentProviderConfig((name) => environment[name]),
        responseTape: createProviderResponseTape(new AsyncLocalStorage()),
      });
      return {
        instagram: wrapInstagramService({
          acquire: provider.acquire,
          direct: new TestInstagramService(),
        }),
      };
    },
    { managedSocialPlatforms },
  );
  onTestFinished(() => runtime.close());
  const save = async (items: unknown[]) => {
    const response = await fetch(
      `${runtime.functionsUrl}/save-content-entity`,
      {
        method: "POST",
        headers: {
          ...runtime.workerHeaders,
          [BACKGROUND_WORKER_USER_ID_HEADER]: user.id,
          "content-type": "application/json",
        },
        body: JSON.stringify({ items }),
      },
    );
    await runtime.waitForBackgroundTasks();
    return response;
  };

  return { backend, user, save };
}

it("saves a prefetched X item when the managed account is disconnected in a mixed save", async () => {
  const { backend, user, save } = await setup(["instagram"]);
  // An existing shared post would bypass the disconnected provider.
  const target = new URL(instagram.data.item.url);
  target.pathname = "/p/" + crypto.randomUUID().slice(0, 11) + "/";
  const managed = { data: { type: "instagram", url: target.href } };
  const disconnected = await save([managed]);
  expect(disconnected.status, await disconnected.text()).toBe(409);

  const post = JSON.parse(capture.outcome.body);
  const local = {
    data: { type: "twitter", external_id: post.data.id },
    prefetchedXPost: post,
    skipEnrichmentScheduling: true,
  };
  const response = await save([local, managed]);
  const body = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(200);
  expect(body.results).toHaveLength(2);
  expect(body.results[1]).toMatchObject({
    ok: false,
    error: expect.stringContaining("memex.garden"),
  });
  expect(body.results[0]).toMatchObject({
    ok: true,
    entity: { external_id: post.data.id },
  });
  const { rows } = await backend.db.query(
    `select e.metadata->>'author_name' as author, r.fetch_status
     from public.content_processing_requests r
     join public.content_entities e on e.id = r.content_entity_id
     where r.user_id = $1 and e.type = 'twitter' and e.external_id = $2`,
    [user.id, post.data.id],
  );
  expect(rows).toEqual([
    { author: post.includes.users[0].name, fetch_status: "completed" },
  ]);
}, 60000);

it("saves the local Reddit item and reports revoked X keys for the X item in a mixed save", async () => {
  const { backend, user, save } = await setup(["x"]);
  await backend.db.query(
    `insert into public.model_provider_credentials
       (user_id, provider, api_key_ciphertext, api_key_iv, status, invalidated_at, last_error_message)
     values ($1, 'x', gen_random_uuid()::text, gen_random_uuid()::text, 'invalid', now(), 'Revoked')`,
    [user.id],
  );
  const { rawBody } = loadRedditFixture();
  const { id: _sourceId, ...reddit } = mapReddit3PostToEntity(rawBody);
  const response = await save([
    {
      data: { url: video.post.data.entities.urls[0].expanded_url },
      skipEnrichmentScheduling: true,
    },
    { data: reddit, skipEnrichmentScheduling: true },
  ]);
  const body = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(200);
  expect(body.results).toMatchObject([
    {
      ok: false,
      error:
        "Your X API keys stopped working: Revoked. Update them in Settings.",
    },
    { ok: true, entity: { external_id: reddit.external_id } },
  ]);
  const { rows } = await backend.db.query(
    `select e.type, e.metadata->>'title' as title, r.fetch_status
     from public.user_content_entities l
     join public.content_entities e on e.id = l.content_id
     left join public.content_processing_requests r on r.content_entity_id = e.id and r.user_id = l.user_id
     where l.user_id = $1 and e.type in ('twitter', 'reddit')`,
    [user.id],
  );
  expect(rows).toEqual([
    {
      type: "reddit",
      title: rawBody.body.post.title,
      fetch_status: "completed",
    },
  ]);
}, 60000);
