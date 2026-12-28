/**
 * Direct Postgres reads for search tag hydration, social backlinks, and search
 * chunk text resolution, verified against real Postgres roles and RLS policies.
 */
import { randomUUID } from "node:crypto";
import { Effect } from "effect";
import type pg from "pg";
import { describe, expect, onTestFinished, test } from "vitest";
import type { BackendDatabaseClient } from "../../core/database/database";
import { createTestBackend } from "../../core/tests/api";
import {
  readRecordedPost,
  saveRecordedPost,
  saveRecordedQuote,
} from "../../core/tests/test-recorded-posts";
import type {
  DirectPgClient,
  DirectPgPool,
} from "../../core/utils/direct-pg-pool";
import quoteTweetCapture from "../../twitter/testing/preview-seeds/oli_tools/tweet-2031752742776222167.json";
import standaloneTweetCapture from "../../twitter/testing/preview-seeds/oli_tools/tweet-2035654211657240706.json";
import { createDirectSearchQueries } from "../utils/pg-direct";
import { SearchStorage } from "./search-storage";

// Recorded tweets from
// server/src/features/twitter/testing/preview-seeds/oli_tools/
// (tweet-2031752742776222167.json and tweet-2035654211657240706.json) with no
// external web links so setup makes zero outbound HTTP requests and stays
// isolated from social-backlinks.test.ts and other search tests.
const RECORDED_QUOTE_TWEET = quoteTweetCapture.result.tweetResult.result;
const RECORDED_STANDALONE_TWEET =
  standaloneTweetCapture.result.tweetResult.result;

function enableDirectDatabaseUrl(url: string): void {
  const previous = process.env.MEMEX_DIRECT_DATABASE_URL;
  process.env.MEMEX_DIRECT_DATABASE_URL = url;
  onTestFinished(() => {
    if (previous === undefined) {
      delete process.env.MEMEX_DIRECT_DATABASE_URL;
    } else {
      process.env.MEMEX_DIRECT_DATABASE_URL = previous;
    }
  });
}

type DirectRole =
  "memex_always_on_pg" | "memex_serverless_pg" | "memex_core_pg";

function createRoleScopedPool(db: pg.Pool, role: DirectRole): DirectPgPool {
  const pool: DirectPgPool = {
    connect: async () => {
      const client = await db.connect();
      const wrapped = {
        query: (async (sql: unknown, values?: unknown[]) => {
          const result = await client.query(sql as string, values);
          if (sql === "BEGIN") {
            await client.query(`SET LOCAL ROLE ${role}`);
          }
          return result;
        }) as DirectPgClient["query"],
        release: () => client.release(),
      } as DirectPgClient;
      return wrapped;
    },
    on: () => pool,
  };
  return pool;
}

function createDirectOnlySearchStorage(
  db: pg.Pool,
  role: DirectRole,
  maxRows = 1000,
) {
  const reported: Array<{ error: unknown; context: string }> = [];
  const unusedPostgrest = new Proxy(
    {},
    {
      get(_target, prop) {
        throw new Error(
          `Unexpected PostgREST call on direct-PG path: ${String(prop)}`,
        );
      },
    },
  ) as BackendDatabaseClient;
  const directQueries = createDirectSearchQueries(
    (error, context) => {
      reported.push({ error, context });
    },
    () => Effect.succeed(createRoleScopedPool(db, role)),
    { maxRows },
  );
  return {
    storage: new SearchStorage({ db: unusedPostgrest, directQueries }),
    reported,
  };
}

async function runAsRoleWithoutServiceRole<T>(
  db: pg.Pool,
  role: DirectRole,
  run: (client: pg.PoolClient) => Promise<T>,
): Promise<T> {
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    await client.query(`SET LOCAL ROLE ${role}`);
    return await run(client);
  } finally {
    await client.query("ROLLBACK").catch(() => undefined);
    client.release();
  }
}

describe("direct Postgres search reads", () => {
  test("reads ranked pages with own and shared-view tags while excluding unshared tags on the same page", async () => {
    const backend = await createTestBackend();
    onTestFinished(() => backend.close(), 60_000);
    enableDirectDatabaseUrl(backend.stack.databaseUrl);

    const alice = await backend.createUser();
    const bob = await backend.createUser();

    const pageId = await saveRecordedPost(
      backend,
      alice,
      readRecordedPost(RECORDED_STANDALONE_TWEET),
    );
    const savedBob = await backend.callFunction<{ isNew: boolean }>(
      "save-user-library-entry",
      {
        as: bob,
        body: { contentEntityId: pageId },
      },
    );
    expect(savedBob.status, JSON.stringify(savedBob.body).slice(0, 400)).toBe(
      200,
    );

    const aliceTagId = randomUUID();
    const bobSharedTagId = randomUUID();
    const bobPrivateTagId = randomUUID();

    await backend.db.query(
      `INSERT INTO public.user_tags (id, user_id, name)
       VALUES
         ($1, $4, 'alice-tag'),
         ($2, $5, 'bob-shared-tag'),
         ($3, $5, 'bob-private-tag')`,
      [aliceTagId, bobSharedTagId, bobPrivateTagId, alice.id, bob.id],
    );
    await backend.db.query(
      `INSERT INTO public.user_content_entity_tags (user_id, content_entity_id, tag_id)
       VALUES
         ($1, $2, $3),
         ($4, $2, $5),
         ($4, $2, $6)`,
      [alice.id, pageId, aliceTagId, bob.id, bobSharedTagId, bobPrivateTagId],
    );

    const viewResult = await backend.callFunction<{ view: { id: string } }>(
      "create-view",
      {
        as: bob,
        body: {
          title: "Bob shared tag view",
          scope: {
            version: 1,
            expression: { type: "tag", tagId: bobSharedTagId },
          },
        },
      },
    );
    expect(viewResult.status).toBe(200);
    const sharedResource = await backend.db.query<{ id: string }>(
      `INSERT INTO public.shared_resources
         (owner_user_id, resource_type, view_id, access_mode)
       VALUES ($1, 'view', $2, 'granted')
       RETURNING id`,
      [bob.id, viewResult.body.view.id],
    );
    await backend.db.query(
      `INSERT INTO public.shared_resource_grants
         (shared_resource_id, grantee_user_id, role)
       VALUES ($1, $2, 'viewer')`,
      [sharedResource.rows[0]!.id, alice.id],
    );

    const { storage } = createDirectOnlySearchStorage(
      backend.db,
      "memex_always_on_pg",
    );
    const entities = await Effect.runPromise(
      storage.getRankedPageEntities(alice.id, [pageId], true),
    );
    expect(entities).toHaveLength(1);
    expect(entities[0]).toMatchObject({ id: pageId });
    expect(entities[0]?.tag_ids).toEqual(
      expect.arrayContaining([aliceTagId, bobSharedTagId]),
    );
    expect(entities[0]?.tag_ids).not.toContain(bobPrivateTagId);
  });

  test("reads social backlinks over direct PG without PostgREST", async () => {
    const backend = await createTestBackend();
    onTestFinished(() => backend.close(), 60_000);
    enableDirectDatabaseUrl(backend.stack.databaseUrl);

    const alice = await backend.createUser();
    const { originalId, quoteId } = await saveRecordedQuote(
      backend,
      alice,
      RECORDED_QUOTE_TWEET,
    );

    const { storage } = createDirectOnlySearchStorage(
      backend.db,
      "memex_always_on_pg",
    );
    const result = await Effect.runPromise(
      storage.getSocialBacklinks(alice.id, new Map([[originalId, "result-1"]])),
    );

    expect(result.referencesByContentEntityId["result-1"]).toMatchObject({
      contentEntityIds: [{ id: quoteId, entityType: "twitter" }],
    });
    expect(result.referencedEntities.map((entity) => entity.id)).toContain(
      quoteId,
    );
  });

  test("reads stored and anchor-derived chunk texts with batching and enforces service_role", async () => {
    const backend = await createTestBackend();
    onTestFinished(() => backend.close(), 60_000);
    enableDirectDatabaseUrl(backend.stack.databaseUrl);

    const alice = await backend.createUser();
    const { originalId, quoteId } = await saveRecordedQuote(
      backend,
      alice,
      RECORDED_QUOTE_TWEET,
    );

    const indexedChunks = await backend.db.query<{ id: string; text: string }>(
      `SELECT id, public.chunk_text(c) AS text
         FROM public.content_search_chunks c
        WHERE content_entity_id = ANY($1::uuid[])
        ORDER BY content_entity_id, ordinal ASC
        LIMIT 2`,
      [[originalId, quoteId]],
    );
    expect(indexedChunks.rows.length).toBeGreaterThanOrEqual(2);
    const [firstChunk, secondChunk] = indexedChunks.rows;

    const selectorId = randomUUID();
    const anchoredChunkId = randomUUID();
    const brokenChunkId = randomUUID();
    const strategyKey = `direct-pg-anchor-test-${randomUUID()}`;
    const recordedQuote =
      "Great to see the hard work and focused pivot turning out well.";
    const contextPrefix = `${RECORDED_QUOTE_TWEET.core.user_results.result.core.screen_name}: `;

    onTestFinished(async () => {
      await backend.db.query(
        "DELETE FROM public.content_search_chunks WHERE id = ANY($1::uuid[])",
        [[anchoredChunkId, brokenChunkId]],
      );
    }, 60_000);

    await backend.db.query(
      `INSERT INTO public.content_entities (id, type, user_id, external_id, metadata)
       VALUES ($1, 'selector', $2, NULL, $3::jsonb)`,
      [selectorId, alice.id, JSON.stringify({ quote: recordedQuote })],
    );
    await backend.db.query(
      `INSERT INTO public.content_search_chunks
         (id, content_entity_id, strategy_key, strategy_version, chunk_type, ordinal, text, context_text, embedding_status)
       VALUES
         ($1, $3, $4, 1, 'highlight', 0, NULL, $5, 'completed'),
         ($2, $3, $4, 1, 'highlight', 1, NULL, $5, 'completed')`,
      [anchoredChunkId, brokenChunkId, quoteId, strategyKey, contextPrefix],
    );
    await backend.db.query(
      `INSERT INTO public.content_search_chunk_anchors
         (search_chunk_id, selector_content_entity_id, role, ordinal)
       VALUES ($1, $2, 'primary', 0)`,
      [anchoredChunkId, selectorId],
    );

    const { storage } = createDirectOnlySearchStorage(
      backend.db,
      "memex_always_on_pg",
      2,
    );
    const texts = await Effect.runPromise(
      storage.getSearchChunkTexts([
        firstChunk!.id,
        anchoredChunkId,
        firstChunk!.id,
        secondChunk!.id,
      ]),
    );
    expect(new Map(texts.map((row) => [row.id, row.text]))).toEqual(
      new Map([
        [firstChunk!.id, firstChunk!.text],
        [secondChunk!.id, secondChunk!.text],
        [anchoredChunkId, `${contextPrefix}${recordedQuote}`],
      ]),
    );

    const { storage: serverlessStorage } = createDirectOnlySearchStorage(
      backend.db,
      "memex_serverless_pg",
    );
    await expect(
      Effect.runPromise(
        serverlessStorage.getSearchChunkTexts([anchoredChunkId]),
      ),
    ).resolves.toEqual([
      { id: anchoredChunkId, text: `${contextPrefix}${recordedQuote}` },
    ]);

    await expect(
      Effect.runPromise(storage.getSearchChunkTexts([brokenChunkId])),
    ).rejects.toThrow(/missing|passage/i);

    for (const role of [
      "memex_always_on_pg",
      "memex_serverless_pg",
      "memex_core_pg",
    ] as const) {
      await expect(
        runAsRoleWithoutServiceRole(backend.db, role, (client) =>
          client.query(
            "SELECT * FROM public.memex_search_chunk_texts($1::uuid[])",
            [[firstChunk!.id]],
          ),
        ),
      ).rejects.toThrow(/service_role required/);

      await expect(
        runAsRoleWithoutServiceRole(backend.db, role, (client) =>
          client.query("SELECT text FROM public.content_search_chunks LIMIT 1"),
        ),
      ).rejects.toThrow(/permission denied/);
    }

    const idleCheck = await runAsRoleWithoutServiceRole(
      backend.db,
      "memex_core_pg",
      (client) =>
        client.query(
          "SELECT embedding_status, model_version, embedding_updated_at FROM public.content_search_chunks LIMIT 1",
        ),
    );
    expect(idleCheck.rows).toHaveLength(1);
  });
});
