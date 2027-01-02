/**
 * Verifies mid-stream replacement embedding starts before a slow rewrite tail
 * finishes and feeds actual Postgres + Qdrant retrieval on an isolated backend.
 */
import { MemoryLoggerService } from "@app/common/features/core/services/memory-logger-service";
import { expect, onTestFinished, test, vi } from "vitest";
import { answerDecisions } from "../../../../../testing/e2e/fake-openrouter/decisions";
import { answerEmbeddings } from "../../../../../testing/e2e/fake-openrouter/embeddings";
import { createTestBackend } from "../../core/tests/api";
import { generateTestApiKey } from "../../core/tests/test-app-paths";
import { startTestFunctionRuntime } from "../../core/tests/test-function-runtime";
import {
  readRecordedPost,
  saveRecordedPost,
} from "../../core/tests/test-recorded-posts";
import { createTestSearchOpenRouter } from "../../core/tests/test-search-open-router";
import type { OpenRouterServiceInterface } from "../../open-router/types";
import recordedTweetCapture from "../../twitter/testing/preview-seeds/oli_tools/tweet-2003467669782032737.json";

// Recorded standalone tweet from
// server/src/features/twitter/testing/preview-seeds/oli_tools/tweet-2003467669782032737.json
// with no external web links so indexing makes zero outbound web requests and
// stays isolated from other search integration tests.
const RECORDED_TWEET = readRecordedPost(
  recordedTweetCapture.result.tweetResult.result,
);

type StreamResultsEvent = {
  type: string;
  results?: Array<{ id: string }>;
  meta?: { searchRewriteStatus?: string };
};

async function createIndexedSearchSetup(
  rewriteSearchQuery: OpenRouterServiceInterface["rewriteSearchQuery"],
) {
  const backend = await createTestBackend();
  onTestFinished(() => backend.close(), 60_000);
  const user = await backend.createUser();

  const savedEntityId = await saveRecordedPost(backend, user, RECORDED_TWEET);
  const { openRouter } = createTestSearchOpenRouter({
    answerEmbeddings,
    answerDecisions,
  });
  openRouter.setMockResponse("rewriteSearchQuery", rewriteSearchQuery);

  const apiKey = await generateTestApiKey(user);
  const runtime = await startTestFunctionRuntime(backend.stack, {
    logger: new MemoryLoggerService(),
    openRouter,
  });
  onTestFinished(() => runtime.close(), 60_000);

  const runStreamSearch = async (query: string) => {
    const response = await fetch(`${runtime.functionsUrl}/stream-search`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": apiKey,
      },
      body: JSON.stringify({
        query,
        limit: 5,
        searchMode: "hybrid",
        enableRerank: false,
        includeNotes: false,
      }),
    });
    const rawBody = await response.text();
    await runtime.waitForBackgroundTasks();
    expect(response.status, rawBody.slice(0, 400)).toBe(200);
    const events = rawBody
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as StreamResultsEvent);
    const resultsEvent = events.find((event) => event.type === "results");
    expect(resultsEvent, rawBody.slice(0, 400)).toBeDefined();
    return resultsEvent!;
  };

  return {
    savedEntityId,
    embeddedTexts: openRouter.embeddingInputs,
    runStreamSearch,
  };
}

test("starts embedding the rewritten query mid-stream and reuses it for real retrieval", async () => {
  const rawQuery =
    "that shipmas post I saved about helping creators use their curations";
  const rewrittenQuery = "support creators capture valuable content curations";
  let releaseRewriteTail!: () => void;
  const rewriteTailGate = new Promise<void>((resolve) => {
    releaseRewriteTail = resolve;
  });
  let rewriteFinished = false;

  const { savedEntityId, embeddedTexts, runStreamSearch } =
    await createIndexedSearchSetup(async (_query, _billingContext, options) => {
      options?.onEmbeddingQuery?.(rewrittenQuery);
      await rewriteTailGate;
      rewriteFinished = true;
      return {
        embeddingQuery: rewrittenQuery,
        detectedContentTypes: [],
        requiredTerms: ["creators", "curations"],
        intentConfidence: "high",
      };
    });

  const pendingFlow = runStreamSearch(rawQuery);

  await vi.waitFor(() => {
    expect(embeddedTexts).toContain(rewrittenQuery);
  });
  expect(rewriteFinished).toBe(false);

  releaseRewriteTail();
  const output = await pendingFlow;

  expect(output.meta?.searchRewriteStatus).toBe("llm_succeeded");
  expect(embeddedTexts.filter((text) => text === rewrittenQuery)).toHaveLength(
    1,
  );
  expect(output.results?.map((item) => item.id)).toContain(savedEntityId);
});

test("does not start a duplicate embedding when the streamed query matches the raw query", async () => {
  const query = "how creators capture valuable content and curations";

  const { savedEntityId, embeddedTexts, runStreamSearch } =
    await createIndexedSearchSetup(async (_query, _billingContext, options) => {
      options?.onEmbeddingQuery?.(`  ${query}  `);
      return {
        embeddingQuery: query,
        detectedContentTypes: [],
      };
    });

  const output = await runStreamSearch(query);

  expect(embeddedTexts).toEqual([query]);
  expect(output.results?.map((item) => item.id)).toContain(savedEntityId);
});
