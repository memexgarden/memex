/**
 * Indexing that stops in the middle, the run that continues it, and a passage
 * that another run removes meanwhile. Logic,
 * Storage, the database and the search index are real. The only double is the
 * model that makes the embeddings, because each embedding costs credits.
 */
import { createHeldRequestId } from "../../core/tests/hold-processing-requests";
import {
  readStateOfRequest,
  changePendingVectors,
  stopWithSlowWriter,
  killWriter,
  failVectorRead,
} from "./test-pending-vectors";
import { loadFacebookTomBilyeuPostFixture } from "@app/common/features/testing/utils/facebook-fixtures";
import { Client } from "pg";
import { afterAll, beforeAll, expect, it, onTestFinished, vi } from "vitest";
import { pointBackendCodeAtNamespace } from "../../auto-tagging/testing/test-ai-prompt-rules";
import {
  startChatThreadIndexing,
  resumeInterruptedChatThreadIndexing,
} from "../../core/live/chat-thread-indexing";
import { PostgresWorkOwnershipService } from "../../core/services/postgres-work-ownership-service";
import { createTestBackend, type TestBackend } from "../../core/tests/api";
import { runBoundaryEffect } from "../../core/utils/boundary-effect";
import { loadYoutubeTweetReferenceFixture } from "../../youtube/testing/fixtures";
import type { QdrantFilter } from "../types";
import { QDRANT_DENSE_VECTOR } from "../utils/qdrant-search-types";
import { indexContentEffect } from "../handlers/index-content";
import { syncAndEmbedContentEntityEffect } from "./content-entity-embedding-logic";
import { createTestChat, createTestContent } from "./test-indexed-content";
import { resumeContentIndexingEffect } from "../utils/resume-content-indexing";

let backend: TestBackend;

beforeAll(async () => {
  backend = await createTestBackend();
  pointBackendCodeAtNamespace(backend);
});

afterAll(() => backend.close());

const { videoInfo, transcriptSegments } = loadYoutubeTweetReferenceFixture();
/** Spoken sentences of a recorded video, which the user sends as messages. */
const MESSAGES = [
  ...new Set(transcriptSegments.map(({ text }) => text.trim())),
].slice(0, 30);
const TITLE = videoInfo.title!;
const [FIRST_TEXT, SECOND_TEXT] =
  loadFacebookTomBilyeuPostFixture().expected.text.split("\n\n");

it("keeps the embeddings of the running batch at a stop, and the next run makes only the others", async () => {
  const chat = await createTestChat(backend, TITLE, MESSAGES);
  const asked = Promise.withResolvers<void>();
  const answer = Promise.withResolvers<void>();
  const stopped = chat.startProcess(() => {
    asked.resolve();
    return answer.promise;
  });
  const controller = new AbortController();
  const payload = { content_entity_id: chat.contentId, force: true };

  const run = runBoundaryEffect(indexContentEffect(payload, stopped.deps), {
    signal: controller.signal,
  });
  const ended = expect(run).rejects.toThrow("Request cancelled");
  await asked.promise;
  controller.abort();
  answer.resolve();
  await ended;

  const paid = stopped.embedded;
  expect(paid.length).toBeLessThan(MESSAGES.length);
  const chunks = await chat.readChunks();
  expect(chunks).toHaveLength(MESSAGES.length + 1);
  expect(chunks.filter(({ done }) => done).map(({ text }) => text)).toEqual(
    expect.arrayContaining(paid),
  );
  expect(chunks.filter(({ done }) => done)).toHaveLength(paid.length);

  const next = chat.startProcess();
  await expect(
    runBoundaryEffect(indexContentEffect(payload, next.deps)),
  ).resolves.toMatchObject({ success: true, embeddingUpdated: true });

  expect([...paid, ...next.embedded].toSorted()).toEqual(
    [TITLE, ...MESSAGES].toSorted(),
  );
  expect((await chat.readChunks()).every(({ done }) => done)).toBe(true);
}, 60_000);

it.each([
  ["with their embeddings", false],
  ["and leaves their embeddings for later after a recent run", true],
])(
  "indexes hundreds of new messages of a chat at once, %s",
  async (_case, isRecentlyIndexed) => {
    // One query cannot name this many passages.
    const count = 850;
    const messages = Array.from(
      { length: count },
      (_, n) => `${MESSAGES[n % MESSAGES.length]} ${n}`,
    );
    const chat = await createTestChat(
      backend,
      TITLE,
      isRecentlyIndexed ? messages.slice(0, 1) : messages,
    );
    const { deps } = chat.startProcess(undefined, 8);
    const payload = { content_entity_id: chat.contentId };
    await runBoundaryEffect(indexContentEffect(payload, deps));
    if (isRecentlyIndexed) {
      await chat.addMessages(messages.slice(1));
      await runBoundaryEffect(indexContentEffect(payload, deps));
    }

    const chunks = await chat.readChunks();
    expect(chunks).toHaveLength(count + 1);
    expect(chunks.filter(({ done }) => done)).toHaveLength(
      isRecentlyIndexed ? 2 : count + 1,
    );
    const { rows } = await backend.db.query<{ deferred: number }>(
      `select count(*)::int as deferred from public.content_search_chunks
       where content_entity_id = $1 and embedding_next_retry_at > now()`,
      [chat.contentId],
    );
    expect(rows[0]!.deferred).toBe(isRecentlyIndexed ? count - 1 : 0);
    expect(
      await runBoundaryEffect(
        deps.storage.searchQdrant!.countPoints({
          must: [{ key: "content_id", match: { value: chat.contentId } }],
        }),
      ),
    ).toBe(count + 1);
  },
  60_000,
);

/** A chat whose second message loses its search point during the embedding. */
async function indexWhilePointIsRemoved(options: { deletesPassage: boolean }) {
  const messages = MESSAGES.slice(0, 3);
  const chat = await createTestChat(backend, TITLE, messages);
  const process = chat.startProcess(async () => {
    if (process.embedded.length > 1) return;
    const { rows } = await backend.db.query<{ id: string }>(
      `select c.id from public.content_search_chunks c
       where c.content_entity_id = $1 and public.chunk_text(c) = $2`,
      [chat.contentId, messages[1]],
    );
    await runBoundaryEffect(
      process.deps.storage.searchQdrant!.deletePoints([rows[0]!.id]),
    );
    if (options.deletesPassage)
      await backend.db.query(
        "delete from public.content_search_chunks where id = $1",
        [rows[0]!.id],
      );
  });
  const index = (deps: typeof process.deps) =>
    runBoundaryEffect(
      indexContentEffect(
        { content_entity_id: chat.contentId, force: true },
        deps,
      ),
    );
  return {
    chat,
    messages,
    index,
    run: index(process.deps),
    async readResult() {
      const { rows } = await backend.db.query<{ status: string | null }>(
        "select lifecycle_status as status from public.content_entities where id = $1",
        [chat.contentId],
      );
      return {
        status: rows[0]!.status,
        embedded: (await chat.readChunks())
          .filter(({ done }) => done)
          .map(({ text }) => text),
        vectors: await runBoundaryEffect(
          process.deps.storage.searchQdrant!.countPoints({
            must: [
              { key: "content_id", match: { value: chat.contentId } },
              { has_vector: QDRANT_DENSE_VECTOR },
            ],
          } as QdrantFilter),
        ),
      };
    },
  };
}

it("finishes a chat when a passage is deleted during the embedding", async () => {
  const { run, messages, readResult } = await indexWhilePointIsRemoved({
    deletesPassage: true,
  });

  await expect(run).resolves.toMatchObject({
    success: true,
    embeddingUpdated: true,
  });

  expect(await readResult()).toEqual({
    status: "indexing-done",
    embedded: [TITLE, messages[0], messages[2]],
    vectors: 3,
  });
}, 60_000);

it("leaves a chat unfinished when a passage only lost its search point, and the next run embeds it", async () => {
  const { chat, run, messages, index, readResult } =
    await indexWhilePointIsRemoved({ deletesPassage: false });

  await expect(run).rejects.toThrow("lost its search point");

  const unfinished = await readResult();
  expect(unfinished).toMatchObject({
    embedded: [TITLE, messages[0], messages[2]],
    vectors: 3,
  });
  expect(unfinished.status).not.toBe("indexing-done");

  const next = chat.startProcess();
  await expect(index(next.deps)).resolves.toMatchObject({ success: true });

  expect(next.embedded).toEqual([messages[1]]);
  expect(await readResult()).toEqual({
    status: "indexing-done",
    embedded: [TITLE, ...messages],
    vectors: 4,
  });
}, 60_000);

it("keeps the search points of messages that another run adds while a run reads the chat", async () => {
  const [first, second] = MESSAGES as [string, string];
  const chat = await createTestChat(backend, TITLE, [first]);
  const index = ({ deps }: ReturnType<typeof chat.startProcess>) =>
    runBoundaryEffect(
      indexContentEffect(
        { content_entity_id: chat.contentId, force: true },
        deps,
      ),
    );
  await index(chat.startProcess());
  const slow = chat.startProcess();
  const { search } = slow.deps.storage;
  const readChunks = search.getSearchChunks.bind(search);
  let isOvertaken = false;
  search.getSearchChunks = async (params) => {
    const chunks = await readChunks(params);
    if (!isOvertaken) {
      isOvertaken = true;
      await chat.addMessages([second]);
      await index(chat.startProcess());
    }
    return chunks;
  };

  await runBoundaryEffect(
    syncAndEmbedContentEntityEffect({
      deps: slow.deps,
      entityId: chat.contentId,
      embedPendingChunks: true,
    }),
  );

  expect(isOvertaken).toBe(true);
  expect(await chat.readChunks()).toEqual(
    [TITLE, first, second].map((text) => ({ text, done: true })),
  );
  const points = await backend.qdrantPoints({
    must: [{ key: "content_id", match: { value: chat.contentId } }],
  });
  expect(points).toHaveLength(3);
}, 60_000);

it("a stop ends the running chats and starts no other", async () => {
  // The resume starts with the oldest change of the last 24 hours.
  const oldest = Date.now() - 23 * 3_600_000;
  const chats = await Promise.all(
    [0, 1, 2, 3].map((n) =>
      createTestChat(
        backend,
        MESSAGES[2 * n]!,
        [MESSAGES[2 * n + 1]!],
        new Date(oldest + n * 1_000),
      ),
    ),
  );
  const chatIds = chats.map(({ contentId }) => contentId);
  onTestFinished(async () => {
    // A later run on this stack must not find these chats first.
    await backend.db.query(
      "delete from public.content_entities where id = any($1)",
      [chatIds],
    );
  });

  const answer = Promise.withResolvers<void>();
  const stopped = chats[0]!.startProcess(() => answer.promise, 8);
  stopped.deps.services.workOwnership = new PostgresWorkOwnershipService({
    createClient: async () =>
      new Client({ connectionString: backend.stack.databaseUrl }),
    onError: (error) => {
      throw error;
    },
  });
  const controller = new AbortController();
  const resume = runBoundaryEffect(
    resumeInterruptedChatThreadIndexing(stopped.deps),
    { signal: controller.signal },
  );
  const ended = expect(resume).rejects.toThrow("Request cancelled");
  const runningTexts = MESSAGES.slice(0, 4).toSorted();
  await vi.waitFor(
    () => expect(stopped.embedded.toSorted()).toEqual(runningTexts),
    20_000,
  );
  controller.abort();
  answer.resolve();
  await ended;

  expect(stopped.embedded.toSorted()).toEqual(runningTexts);
  const { rows } = await backend.db.query(
    `select e.lifecycle_status as status, count(c.id)::int as chunks
     from public.content_entities e
     left join public.content_search_chunks c
       on c.content_entity_id = e.id and c.model_version is not null
     where e.id = any($1) group by e.id
     order by array_position($1, e.id)`,
    [chatIds],
  );
  expect(rows).toEqual([
    { status: "indexing-done", chunks: 2 },
    { status: "indexing-done", chunks: 2 },
    { status: null, chunks: 0 },
    { status: null, chunks: 0 },
  ]);
}, 60_000);

it.each([
  ["no result", null],
  ["only the result of an earlier run", "2026-12-01T10:00:00.000Z"],
])(
  "indexes changed content again when the stopped run left %s",
  async (_case, checkpointStartedAt) => {
    const page = await createTestContent(backend, "facebook", {
      text: FIRST_TEXT,
    });
    const first = page.startProcess();
    await runBoundaryEffect(
      indexContentEffect({ content_entity_id: page.contentId }, first.deps),
    );
    expect(first.embedded).toContain(FIRST_TEXT);

    // The content changes, and its process stops before it writes a chunk.
    await backend.db.query(
      `update public.content_entities
       set metadata = metadata || jsonb_build_object('text', $2::text)
       where id = $1`,
      [page.contentId, SECOND_TEXT],
    );
    const requestId = await createHeldRequestId(backend);
    await backend.db.query(
      `insert into public.content_processing_requests
         (id, user_id, content_entity_id, content_type, original_payload, result_payload,
          current_stage, overall_status, fetch_status, enrichment_status,
          auto_tagging_status, indexing_status, indexing_attempts, indexing_started_at)
       values ($4, $1, $2, 'facebook', '{}', $3::jsonb, 'indexing', 'running', 'completed',
         'completed', 'skipped', 'running', 1, now())`,
      [
        page.userId,
        page.contentId,
        JSON.stringify(
          checkpointStartedAt
            ? {
                indexingCheckpoint: {
                  indexingStartedAt: checkpointStartedAt,
                  result: { success: true, embeddingUpdated: true },
                },
              }
            : {},
        ),
        requestId,
      ],
    );

    const next = page.startProcess();
    await expect(
      runBoundaryEffect(
        resumeContentIndexingEffect({
          deps: next.deps,
          processingRequestId: requestId,
        }),
      ),
    ).resolves.toBe(true);

    expect(next.embedded).toEqual([SECOND_TEXT]);
    const texts = (await page.readChunks()).map(({ text }) => text);
    expect(texts).toContain(SECOND_TEXT);
    expect(texts).not.toContain(FIRST_TEXT);
    const request = await backend.db.query(
      `select indexing_status, overall_status
       from public.content_processing_requests where id = $1`,
      [requestId],
    );
    expect(request.rows[0]).toEqual({
      indexing_status: "completed",
      overall_status: "completed",
    });
  },
  60_000,
);

it.each([
  "intact",
  "slow",
  "missing",
  "replaced",
  "stale",
  "ambiguous",
  "requestless",
  "twice",
  "changed twice",
  "unreachable",
])(
  "resumes a killed embedding batch with %s vectors",
  async (state) => {
    const messages = MESSAGES.slice(0, 3);
    const chat = await createTestChat(backend, TITLE, messages);
    const processingRequestId = await createHeldRequestId(backend);
    await backend.db.query(
      `insert into public.content_processing_requests
       (id, user_id, content_entity_id, content_type, original_payload, current_stage,
        overall_status, fetch_status, enrichment_status, auto_tagging_status, indexing_status)
     values ($3, $1, $2, 'chatThread', '{}', 'indexing', 'running', 'completed',
       'completed', 'skipped', 'pending')`,
      [chat.userId, chat.contentId, processingRequestId],
    );
    const next = chat.startProcess();
    onTestFinished(async () => {
      await runBoundaryEffect(
        next.deps.storage.searchQdrant!.deleteContentPoints(chat.contentId),
      );
      await backend.db.query(
        "delete from public.content_processing_requests where id = $1",
        [processingRequestId],
      );
    });
    const readState = () => readStateOfRequest(backend, processingRequestId);
    const countVectors = () =>
      runBoundaryEffect(
        next.deps.storage.searchQdrant!.countPoints({
          must: [
            { key: "content_id", match: { value: chat.contentId } },
            { has_vector: QDRANT_DENSE_VECTOR },
          ],
        } as QdrantFilter),
      );
    const inputs = [TITLE, ...messages].toSorted();
    const stop = (expected: string[], contentId = "") =>
      killWriter({
        processingRequestId,
        userId: chat.userId,
        contentId,
        inputs: expected,
      });
    const direct = state === "requestless";
    if (state === "slow")
      await stopWithSlowWriter({ backend, chat, stop: () => stop(inputs) });
    else await stop(inputs, direct ? chat.contentId : "");

    const interrupted = await readState();
    expect(interrupted).toMatchObject({
      indexing_status: direct ? "pending" : "running",
      overall_status: "running",
      checkpoint: false,
    });
    expect(interrupted.lifecycle_status).not.toBe("indexing-done");
    expect(await countVectors()).toBe(inputs.length);
    const chunks = await chat.readChunks();
    expect(chunks.filter(({ done }) => done)).toHaveLength(1);
    const pending = chunks.filter(({ done }) => !done).map(({ text }) => text);
    expect(pending).toHaveLength(inputs.length - 1);

    if (state === "twice") await stop([]);
    if (state === "unreachable") await failVectorRead(chat);
    if (direct) {
      const finished = Promise.withResolvers<unknown>();
      startChatThreadIndexing(
        {
          ...next.deps,
          userId: null,
          backgroundTaskTracker: {
            track: ({ promise }) => finished.resolve(promise),
          },
        },
        chat.contentId,
      );
      await finished.promise;
      expect((await readState()).lifecycle_status).toBe("indexing-done");
      expect(next.embedded).toEqual([]);
      expect((await chat.readChunks()).every(({ done }) => done)).toBe(true);
    }
    if (state === "changed twice")
      await killWriter({
        processingRequestId,
        userId: chat.userId,
        contentId: "",
        inputs: pending,
        changeRevision: chat.contentId,
      });
    const retry = await changePendingVectors({
      backend,
      state,
      pending,
      contentId: chat.contentId,
      qdrant: next.deps.storage.searchQdrant!,
    });

    expect(
      await runBoundaryEffect(
        resumeContentIndexingEffect({ deps: next.deps, processingRequestId }),
      ),
    ).toBe(true);
    expect(next.embedded.toSorted()).toEqual(retry.toSorted());
    expect(await chat.readChunks()).toEqual(
      chunks.map(({ text }) => ({ text, done: true })),
    );
    expect(await countVectors()).toBe(inputs.length);
    expect(await readState()).toMatchObject({
      indexing_status: "completed",
      overall_status: "completed",
      lifecycle_status: "indexing-done",
    });
  },
  // Up to two writers, which each may take 120 seconds to ask.
  300_000,
);
