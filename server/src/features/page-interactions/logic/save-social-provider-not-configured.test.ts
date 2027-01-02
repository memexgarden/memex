/** Real PostgreSQL storage and save workflows; only external HTTP is absent. */
import { ProviderCredentialStorage } from "@app/common/features/provider-credentials/storage/provider-credential-storage";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import {
  ProviderNotConfiguredError,
  SOCIAL_PROVIDER_NOT_CONFIGURED_ERROR_CODE,
} from "@app/common/features/self-hosting/types";
import type { FunctionHandlerDeps } from "../../core/handlers/types";
import { createBackendStorage } from "../../core/live/backend-storage";
import { providerResponseTape } from "../../core/live/provider-response-tape";
import { openIsolatedDatabase } from "../../core/tests/isolated-database";
import { createTestBackendServices } from "../../core/tests/test-services";
import { createTestWorkOwnership } from "../../core/tests/test-work-ownership";
import { createTestBackendWorkflows } from "../../core/tests/test-workflows";
import { QdrantSearchStorage } from "../../search/storage/qdrant-search-storage";
import { testQdrantHttp } from "../../search/utils/test-qdrant-http";
import { SocialContentProviderService } from "../../social-content/services/social-content-provider-service";
import { resolveSocialContentProviderConfig } from "../../social-content/utils/provider-config";
import capture from "../../twitter/testing/preview-seeds/oli_tools/tweet-2035654211657240706.json";
import { parseTweetPayload } from "../../twitter/utils/parse-tweet-payload";
import { XSyncStorage } from "../../x-sync/storage/x-sync-storage";
import { mapSharedContentIdDeterministic } from "../utils/save-content-entity-shared";
import { saveContentEntityFunction } from "./save-content-entity-logic";

const openQdrant = testQdrantHttp((config) => new QdrantSearchStorage(config));
const recordedPost = parseTweetPayload(capture, "2035654211657240706");

let database: Awaited<ReturnType<typeof openIsolatedDatabase>>;

beforeAll(async () => {
  database = await openIsolatedDatabase();
}, 60_000);

afterAll(() => database?.close());

async function createProviderDeps(mode: "disabled" | "public" = "disabled") {
  const { db } = database;
  const userId = await database.createUser();
  const storage = createBackendStorage({
    db,
    initDb: () => undefined,
    getServerTimestamp: Date.now,
    ...database.objects,
    xSync: new XSyncStorage({ db, encryptionKey: "" }),
    searchQdrant: openQdrant().storage,
  });
  const socialContent = new SocialContentProviderService({
    config: resolveSocialContentProviderConfig((key) =>
      key === "MEMEX_SOCIAL_PROVIDER_MODE" ? mode : undefined,
    ),
    responseTape: providerResponseTape,
  });
  const context = {
    db,
    services: {
      ...createTestBackendServices({
        db,
        overrides: { socialContent },
      }),
      workOwnership: createTestWorkOwnership(),
    },
    getServerTimestamp: Date.now,
    storage,
  } as unknown as Parameters<typeof createTestBackendWorkflows>[0];
  const tasks: Promise<unknown>[] = [];
  const deps = {
    ...context,
    ...createTestBackendWorkflows(context),
    userId,
    isServiceRequest: true,
    invokeRegisteredFunction: async () => ({ success: true }),
    backgroundTaskTracker: {
      track: ({ promise }: { promise: Promise<unknown> }) =>
        void tasks.push(promise),
    },
  } as unknown as FunctionHandlerDeps;
  const settle = async () => {
    while (tasks.length) await Promise.allSettled(tasks.splice(0));
  };
  return { userId, deps, settle };
}

async function countUserRows(userId: string) {
  const [requests, library, failures] = await Promise.all([
    database.query<{ count: string }>(
      "select count(*)::text as count from public.content_processing_requests where user_id = $1",
      [userId],
    ),
    database.query<{ count: string }>(
      "select count(*)::text as count from public.user_content_entities where user_id = $1",
      [userId],
    ),
    database.query<{ count: string }>(
      "select count(*)::text as count from public.user_failed_url_inbox where user_id = $1",
      [userId],
    ),
  ]);
  return {
    requests: Number(requests[0]?.count ?? 0),
    library: Number(library[0]?.count ?? 0),
    failures: Number(failures[0]?.count ?? 0),
  };
}

test.each([
  [
    "YouTube URL",
    {
      data: { url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ" },
      skipBilling: true,
    },
  ],
  [
    "X URL",
    {
      data: { url: "https://x.com/jack/status/999999999999999" },
      skipBilling: true,
    },
  ],
  [
    "receipt-mode YouTube save",
    {
      data: { type: "youtube", external_id: "dQw4w9WgXcQ" },
      responseMode: "receipt",
      skipBilling: true,
    },
  ],
])(
  "refuses %s without a social provider and keeps only its failed request",
  async (_label, payload) => {
    const { userId, deps, settle } = await createProviderDeps();

    const caught = await saveContentEntityFunction(
      payload as never,
      deps,
    ).catch((error) => error);
    await settle();

    if ("responseMode" in payload)
      expect(caught).toMatchObject({
        ok: true,
        processingRequestId: expect.any(String),
      });
    else {
      expect(caught).toBeInstanceOf(ProviderNotConfiguredError);
      expect(caught).toMatchObject({
        providerKind: "social",
        errorCode: SOCIAL_PROVIDER_NOT_CONFIGURED_ERROR_CODE,
        httpStatus: 409,
      });
    }
    expect(
      await database.query(
        "select original_payload,fetch_status from content_processing_requests where user_id=$1",
        [userId],
      ),
    ).toEqual([{ original_payload: payload, fetch_status: "failed" }]);
    expect(await countUserRows(userId)).toEqual({
      requests: 1,
      library: 0,
      failures: 0,
    });
  },
);

test("saves an already stored and complete X post without a social provider", async () => {
  const { userId, deps, settle } = await createProviderDeps();

  const postExternalId = "1254848053";
  const postId = randomUUID();
  const postUrl = `https://x.com/${recordedPost.author_handle}/status/${postExternalId}`;
  await database.query(
    `insert into public.content_entities
       (id, type, external_id, lifecycle_status, metadata)
     values ($1, 'twitter', $2, 'indexing-done', $3)`,
    [postId, postExternalId, { ...recordedPost, url: postUrl }],
  );

  const savedPost = await saveContentEntityFunction(
    {
      data: { url: postUrl },
      skipBilling: true,
    },
    deps,
  );
  await settle();

  expect(savedPost.entity.id).toBe(postId);
  const libraryRows = await database.query<{ content_id: string }>(
    "select content_id from public.user_content_entities where user_id = $1",
    [userId],
  );
  expect(libraryRows.map((row) => row.content_id)).toEqual([postId]);
});

test("saves an already stored and complete YouTube URL with tags without a social provider", async () => {
  const { userId, deps, settle } = await createProviderDeps();

  const videoExternalId = "DIa0MYJzM5I";
  const videoId = await mapSharedContentIdDeterministic({
    type: "youtube",
    externalId: videoExternalId,
  });
  const videoUrl = `https://www.youtube.com/watch?v=${videoExternalId}`;
  await database.query(
    `insert into public.content_entities
       (id, type, external_id, lifecycle_status, metadata)
     values ($1, 'youtube', $2, 'enrichment-done', $3)`,
    [
      videoId,
      videoExternalId,
      {
        title: "Stored Complete Video",
        url: videoUrl,
        channel_title: "Memex",
        description: "Already stored",
      },
    ],
  );

  const savedVideo = await saveContentEntityFunction(
    {
      data: { url: videoUrl },
      tags: ["research"],
      skipBilling: true,
    },
    deps,
  );
  await settle();

  expect(savedVideo.entity.id).toBe(videoId);
  const libraryRows = await database.query<{ content_id: string }>(
    "select content_id from public.user_content_entities where user_id = $1",
    [userId],
  );
  expect(libraryRows.map((row) => row.content_id)).toEqual([videoId]);
});

test.each(["disabled", "public"] as const)(
  "queues five unrelated URLs when the X item fails in %s mode",
  async (mode) => {
    const { userId, deps, settle } = await createProviderDeps(mode);
    if (mode === "public") {
      const credentials = new ProviderCredentialStorage({
        db: database.db,
        provider: "x",
      });
      const now = new Date().toISOString();
      await credentials.saveCredential({
        userId,
        encrypted: { ciphertext: "unused", iv: "unused" },
        keyHint: null,
        status: "invalid",
        validatedAt: null,
        invalidatedAt: now,
        errorMessage: "Revoked",
        updatedAt: now,
      });
      await expect(
        saveContentEntityFunction(
          {
            data: { url: "https://x.com/jack/status/20" },
            skipBilling: true,
          },
          deps,
        ),
      ).rejects.toThrow("Your X API keys stopped working");
      await settle();
      expect(await countUserRows(userId)).toEqual({
        requests: 1,
        library: 0,
        failures: 0,
      });
    }
    const accepted = Array.from({ length: 5 }, (_, index) => ({
      data: { url: `https://example.org/article/${index}` },
    }));
    const refused = { data: { url: "https://x.com/jack/status/20" } };
    const output = await saveContentEntityFunction(
      { items: [accepted[0], refused, ...accepted.slice(1)] },
      deps,
    );
    await settle();
    if (mode === "public") {
      expect(output.results[1]).toEqual({
        ok: false,
        processingRequestId: expect.any(String),
        error: expect.stringContaining("Your X API keys stopped working"),
      });
    } else {
      expect(output.results[1]).toMatchObject({
        ok: false,
        errorCode: SOCIAL_PROVIDER_NOT_CONFIGURED_ERROR_CODE,
      });
    }
    const queued = output.results.filter((_, index) => index !== 1);
    expect(queued).toHaveLength(5);
    for (const result of queued) {
      expect(result).toMatchObject({
        ok: true,
        queued: true,
        parentProcessingRequestId: output.bulkImport?.parentProcessingRequestId,
        processingRequestId: expect.any(String),
      });
    }
    expect(output.bulkImport?.processingRequestIds).toHaveLength(6);
    expect(await countUserRows(userId)).toEqual({
      requests: 7,
      library: 0,
      failures: 0,
    });
  },
);

test("refuses both copies of a link that an import has twice", async () => {
  const { userId, deps, settle } = await createProviderDeps();
  const refused = { data: { url: "https://x.com/jack/status/20" } };
  const articles = Array.from({ length: 4 }, (_, index) => ({
    data: { url: `https://example.org/article/${index}` },
  }));

  const { results } = await saveContentEntityFunction(
    { items: [refused, refused, ...articles] },
    deps,
  );
  await settle();

  const refusal = {
    ok: false,
    processingRequestId: expect.any(String),
    errorCode: SOCIAL_PROVIDER_NOT_CONFIGURED_ERROR_CODE,
  };
  expect(results.slice(0, 2)).toMatchObject([refusal, refusal]);
  expect(results.slice(2).every(({ ok }) => ok)).toBe(true);
  // The import, the four articles and the one request of the refused link.
  expect(await countUserRows(userId)).toMatchObject({ requests: 6 });
});

test("checks unreadable X credentials once and keeps the error private", async () => {
  const { userId, deps, settle } = await createProviderDeps("public");
  const credentials = new ProviderCredentialStorage({
    db: database.db,
    provider: "x",
  });
  const now = new Date().toISOString();
  // A stored row that cannot be decrypted, even with a configured test key.
  await credentials.saveCredential({
    userId,
    encrypted: { ciphertext: "damaged", iv: "damaged" },
    keyHint: null,
    status: "valid",
    validatedAt: now,
    invalidatedAt: null,
    errorMessage: null,
    updatedAt: now,
  });
  const resolveAccess = vi.spyOn(deps.twitterWorkflow, "resolveUserXApiAccess");
  const posts = Array.from({ length: 6 }, (_, index) => ({
    data: { url: "https://x.com/jack/status/" + (20 + index) },
  }));
  const output = await saveContentEntityFunction(
    { items: [...posts, { data: { url: "https://example.org/article/5" } }] },
    deps,
  );
  await settle();
  expect(output.results.slice(0, 6)).toEqual(
    posts.map(() => ({
      ok: false,
      processingRequestId: expect.any(String),
      error: "Could not check access to this item. Try again.",
    })),
  );
  expect(output.results[6]).toMatchObject({ ok: true, queued: true });
  expect(await countUserRows(userId)).toEqual({
    requests: 8,
    library: 0,
    failures: 0,
  });
  expect(resolveAccess).toHaveBeenCalledTimes(1);
});
