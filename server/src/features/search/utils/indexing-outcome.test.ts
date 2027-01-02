/**
 * The outcome that an indexing run records on its processing request. Logic,
 * Storage, the database and the search index are real. The doubles are the
 * model that makes the embeddings and the error reports.
 */
import { createHeldRequestId } from "../../core/tests/hold-processing-requests";
import { MemoryLoggerService } from "@app/common/features/core/services/memory-logger-service";
import { loadFacebookTomBilyeuPostFixture } from "@app/common/features/testing/utils/facebook-fixtures";
import { afterAll, beforeAll, expect, it, onTestFinished } from "vitest";
import { pointBackendCodeAtNamespace } from "../../auto-tagging/testing/test-ai-prompt-rules";
import { setupDatabaseDeps } from "../../core/live/setup-deps";
import { createTestBackend, type TestBackend } from "../../core/tests/api";
import { runBoundaryEffect } from "../../core/utils/boundary-effect";
import { indexContentEffect } from "../handlers/index-content";
import { createTestContent } from "../logic/test-indexed-content";
import { resumeContentIndexingEffect } from "./resume-content-indexing";

/** A recorded post. Each paragraph becomes a passage. */
const { text: POST_TEXT } = loadFacebookTomBilyeuPostFixture().expected;

let backend: TestBackend;

beforeAll(async () => {
  backend = await createTestBackend();
  pointBackendCodeAtNamespace(backend);
});

afterAll(() => backend.close());

type TestContent = Awaited<ReturnType<typeof createTestContent>>;

/** The processing request of saved content that waits for its indexing. */
async function createRequest(
  { userId, contentId }: TestContent,
  type: string,
  stages: { indexing?: string; autoTagging?: string } = {},
) {
  const id = await createHeldRequestId(backend);
  await backend.db.query(
    `insert into public.content_processing_requests
       (id, user_id, content_entity_id, content_type, original_payload, current_stage,
        overall_status, fetch_status, enrichment_status, auto_tagging_status,
        indexing_status)
     values ($6, $1, $2, $3, '{}', 'indexing', 'running', 'completed', 'completed',
       $4, $5)`,
    [
      userId,
      contentId,
      type,
      stages.autoTagging ?? "skipped",
      stages.indexing ?? "pending",
      id,
    ],
  );
  onTestFinished(async () => {
    // A request stays after its account, and a recovery run could find it.
    await backend.db.query(
      "delete from public.content_processing_requests where id = $1",
      [id],
    );
  });
  return {
    id,
    async read() {
      const request = await backend.db.query(
        `select enrichment_status as enrichment, indexing_status as indexing,
           auto_tagging_status as "autoTagging", indexing_attempts as attempts,
           result_payload #>> '{indexing,outcome}' as outcome,
           result_payload #>> '{quotedContent,outcome}' as quote
         from public.content_processing_requests where id = $1`,
        [id],
      );
      return request.rows[0];
    },
  };
}

async function readLifecycleStatus(contentId: string) {
  const { rows } = await backend.db.query<{ status: string | null }>(
    "select lifecycle_status as status from public.content_entities where id = $1",
    [contentId],
  );
  return rows[0]?.status;
}

const deleteContent = (contentId: string) =>
  backend.db.query("delete from public.content_entities where id = $1", [
    contentId,
  ]);

it.each([
  ["done", "all", () => false],
  ["incomplete", "some", (request: number) => request === 1],
  ["incomplete", "none", () => true],
] as const)(
  "records %s indexing when %s of the embeddings work",
  async (outcome, _amount, isRefused) => {
    const post = await createTestContent(backend, "facebook", {
      text: POST_TEXT,
    });
    const request = await createRequest(post, "facebook");
    const { deps, embedded } = post.startProcess(async () => {
      if (isRefused(embedded.length)) throw new Error("Rate limited");
    });

    const result = await runBoundaryEffect(
      indexContentEffect(
        {
          content_entity_id: post.contentId,
          processing_request_id: request.id,
        },
        deps,
      ),
    );

    expect(result.success).toBe(true);
    expect(await request.read()).toMatchObject({
      indexing: "completed",
      attempts: 1,
      outcome,
    });
    const chunks = await post.readChunks();
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.filter(({ done }) => !done)).toHaveLength(
      embedded.filter((_text, index) => isRefused(index + 1)).length,
    );
    const status = await readLifecycleStatus(post.contentId);
    expect(status === "indexing-done").toBe(outcome === "done");
  },
  60_000,
);

it("skips the indexing of an item that was deleted before its run", async () => {
  const post = await createTestContent(backend, "facebook", {
    text: POST_TEXT,
  });
  const request = await createRequest(post, "facebook");
  await deleteContent(post.contentId);

  await expect(
    runBoundaryEffect(
      indexContentEffect(
        {
          content_entity_id: post.contentId,
          processing_request_id: request.id,
        },
        post.startProcess().deps,
      ),
    ),
  ).resolves.toMatchObject({ success: true, message: "Content not found" });

  expect(await request.read()).toMatchObject({
    indexing: "skipped",
    outcome: "skipped",
  });
}, 60_000);

it("a resume skips all open stages of a deleted item", async () => {
  const post = await createTestContent(backend, "facebook", {
    text: POST_TEXT,
  });
  const request = await createRequest(post, "facebook", {
    indexing: "running",
    autoTagging: "pending",
  });
  await deleteContent(post.contentId);

  await expect(
    runBoundaryEffect(
      resumeContentIndexingEffect({
        deps: post.startProcess().deps,
        processingRequestId: request.id,
      }),
    ),
  ).resolves.toBe(true);

  expect(await request.read()).toMatchObject({
    enrichment: "completed",
    indexing: "skipped",
    autoTagging: "skipped",
    outcome: "skipped",
  });
}, 60_000);

it.each([
  ["done", "stays", false],
  ["incomplete", "is deleted before the link", true],
])(
  "finishes a post and records its quote as %s when the quote %s",
  async (outcome, _case, isQuoteDeleted) => {
    const [quoteText, postText] = POST_TEXT.split("\n\n");
    const quote = await createTestContent(backend, "twitter", {
      text: quoteText,
    });
    await runBoundaryEffect(
      indexContentEffect(
        { content_entity_id: quote.contentId },
        quote.startProcess().deps,
      ),
    );
    const post = await createTestContent(backend, "twitter", {
      text: postText,
      quote_tweet: quote.contentId,
    });
    const request = await createRequest(post, "twitter");
    const process = post.startProcess();
    const reported: unknown[] = [];
    const tasks: Promise<unknown>[] = [];
    const logger = new MemoryLoggerService();
    const services = {
      ...process.deps.services,
      logger,
      backendSentry: Object.assign(
        Object.create(process.deps.services.backendSentry),
        { captureException: (error: unknown) => reported.push(error) },
      ),
    };
    const deps = {
      ...process.deps,
      ...setupDatabaseDeps({
        services,
        fetch: async (input, init) => {
          const { url, method } = new Request(input, init);
          if (
            isQuoteDeleted &&
            method === "POST" &&
            url.includes("/content_entities_relationships")
          )
            await deleteContent(quote.contentId);
          return fetch(input, init);
        },
      }),
      backgroundTaskTracker: {
        track: ({ promise }: { promise: Promise<unknown> }) => {
          tasks.push(promise);
        },
      },
    };

    await runBoundaryEffect(
      indexContentEffect(
        {
          content_entity_id: post.contentId,
          processing_request_id: request.id,
        },
        deps,
      ),
    );
    await Promise.all(tasks);

    expect(await request.read()).toMatchObject({
      indexing: "completed",
      quote: outcome,
    });
    const { rows } = await backend.db.query(
      `select target_id as target from public.content_entities_relationships
       where source_id = $1 and relationship_type = 'reference'`,
      [post.contentId],
    );
    expect(rows).toEqual(isQuoteDeleted ? [] : [{ target: quote.contentId }]);
    expect(reported).toHaveLength(isQuoteDeleted ? 1 : 0);
    // The database refuses a link to content that no longer exists.
    expect(
      logger.entries
        .filter(({ message }) => message.startsWith("Quoted content"))
        .map(({ fields }) => fields?.error),
    ).toMatchObject(isQuoteDeleted ? [{ code: "23503" }] : []);
  },
  60_000,
);
