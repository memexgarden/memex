import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, it, onTestFinished } from "vitest";
import { createExternalHttpReplay } from "~/features/core/tests/external-http-replay";
import capture from "../../twitter/testing/captures/x-api-post-1254848053070135297.json";
import { runBoundaryEffect } from "~/features/core/utils/boundary-effect";
import { resolveSocialContentProviderConfig } from "../utils/provider-config";
import { createProviderResponseTape } from "../utils/provider-response-tape";
import { socialApiPaths } from "../utils/requests";
import post from "./instagram-post-flat-neuranne.fixture.json";
import { SocialContentProviderService } from "./social-content-provider-service";
import { createStandaloneSocialHandler } from "../handlers/standalone-social";
import { StandaloneSocialLogic } from "../logic/standalone-social-logic";

const input = { url: post.data.item.url };
const path = `${socialApiPaths["instagram-post"]}?${new URLSearchParams(input)}`;

async function listen(server: Server) {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  onTestFinished(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

function provider(env: Record<string, string>, fetchX?: typeof fetch) {
  const config = resolveSocialContentProviderConfig((key) => env[key]);
  const service = new SocialContentProviderService({
    config,
    fetchX,
    responseTape: createProviderResponseTape(new AsyncLocalStorage()),
  });
  return { config, service };
}

function createStandaloneServer(
  local: ReturnType<typeof provider>,
  serverKey: string,
) {
  const { config, service } = local;
  const logic = new StandaloneSocialLogic({
    config,
    storage: {},
    services: { socialContent: service },
  });
  return createServer(
    createStandaloneSocialHandler({ config, serverKey, logic }),
  );
}

async function setup(options: { status?: number; mode?: string } = {}) {
  const providerKey = randomUUID();
  const serverKey = randomUUID();
  const upstream = createServer((request, response) => {
    const target = new URL(request.url ?? "", "http://localhost");
    if (
      target.pathname !== "/v1/instagram/post" ||
      target.searchParams.get("url") !== input.url ||
      request.headers["x-api-key"] !== providerKey ||
      request.headers.authorization !== undefined
    ) {
      response.writeHead(403);
      response.end();
      return;
    }
    response.writeHead(options.status ?? 200, { "retry-after": "60" });
    response.end(JSON.stringify(post));
  });
  const baseUrl = await listen(upstream);
  const local = provider({
    MEMEX_SOCIAL_PROVIDER_MODE: "public",
    MEMEX_SOCIAL_INSTAGRAM_PROVIDER_MODE: options.mode ?? "socialcrawl",
    MEMEX_SOCIAL_API_URL: baseUrl,
    MEMEX_SOCIAL_API_KEY: providerKey,
    MEMEX_SOCIAL_CUSTOM_URL: baseUrl,
    MEMEX_SOCIAL_CUSTOM_KEY: randomUUID(),
    SOCIALCRAWL_API_KEY: providerKey,
    SOCIALCRAWL_BASE_URL: baseUrl,
  });
  const origin = await listen(createStandaloneServer(local, serverKey));
  const remote = provider({
    MEMEX_SOCIAL_PROVIDER_MODE: "custom",
    MEMEX_SOCIAL_CUSTOM_URL: origin,
    MEMEX_SOCIAL_CUSTOM_KEY: serverKey,
  });
  return {
    acquire: () =>
      runBoundaryEffect(remote.service.acquire("instagram-post", input)),
    url: origin + path,
    headers: { authorization: `Bearer ${serverKey}` },
    upstream,
  };
}

it("returns the captured post through the custom client with distinct server and provider keys", async () => {
  const { acquire } = await setup();
  await expect(acquire()).resolves.toEqual(post.data);
});

it("keeps the caller's X app token local and returns the complete X post and expansions", async () => {
  const replay = createExternalHttpReplay([
    { ...capture, outcome: { ...capture.outcome, type: "response" } },
  ]);
  const serverKey = randomUUID();
  const providerKey = randomUUID();
  const local = provider(
    { MEMEX_SOCIAL_X_PROVIDER_MODE: "x", X_API_BEARER_TOKEN: providerKey },
    (url, init) => {
      expect(new Headers(init?.headers).get("authorization")).toBe(
        `Bearer ${providerKey}`,
      );
      return replay.fetch(url, init);
    },
  );
  const origin = await listen(createStandaloneServer(local, serverKey));
  const remote = provider({
    MEMEX_SOCIAL_PROVIDER_MODE: "custom",
    MEMEX_SOCIAL_CUSTOM_URL: origin,
    MEMEX_SOCIAL_CUSTOM_KEY: serverKey,
  });
  const expected = JSON.parse(capture.outcome.body);
  const url = `https://x.com/i/status/${expected.data.id}`;
  await expect(
    runBoundaryEffect(
      remote.service.acquire(
        "x-post",
        { url },
        { upstreamBearerToken: randomUUID() },
      ),
    ),
  ).resolves.toEqual(expected);
  replay.assertExhausted();
});

it("requires a dedicated server credential before opening a listener", () => {
  const local = provider({ MEMEX_SOCIAL_PROVIDER_MODE: "disabled" });
  expect(() => createStandaloneServer(local, " ")).toThrow(
    "MEMEX_SOCIAL_SERVER_KEY",
  );
});

it("will not start with the default managed provider alone", () => {
  const local = provider({});
  expect(() => createStandaloneServer(local, randomUUID())).toThrow(
    "local provider",
  );
});

it("rejects invalid credentials, upstream tokens and off-site targets before acquiring content", async () => {
  const { url, headers, upstream } = await setup();
  let requests = 0;
  upstream.on("request", () => requests++);
  expect((await fetch(url)).status).toBe(401);
  expect(
    (await fetch(url, { headers: { authorization: `Bearer ${randomUUID()}` } }))
      .status,
  ).toBe(401);
  expect(
    (
      await fetch(url, {
        headers: { ...headers, "x-upstream-bearer-token": randomUUID() },
      })
    ).status,
  ).toBe(400);
  const invalid = new URL(url);
  invalid.searchParams.set("url", "http://localhost/instagram.com");
  expect((await fetch(invalid, { headers })).status).toBe(400);
  expect(requests).toBe(0);
});

it.each(["memex", "custom", "disabled"])(
  "cannot proxy through %s",
  async (mode) => {
    const { url, headers, upstream } = await setup({ mode });
    let requests = 0;
    upstream.on("request", () => requests++);
    expect((await fetch(url, { headers })).status).toBe(422);
    expect(requests).toBe(0);
  },
);

it("returns a retry delay without exposing the upstream response", async () => {
  const { url, headers, acquire } = await setup({ status: 429 });
  const result = await fetch(url, { headers });
  expect(result.status).toBe(429);
  expect(await result.json()).toEqual({
    success: false,
    error: "rate_limited",
  });
  await expect(acquire()).rejects.toMatchObject({
    code: "rate_limited",
    retryAfterSeconds: 60,
  });
});
