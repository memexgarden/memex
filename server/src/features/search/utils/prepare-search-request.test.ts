/**
 * Verifies deterministic relative date resolution alongside the real search
 * preparation and Jev classification workflow on an isolated backend.
 */
import { describe, expect, onTestFinished, test } from "vitest";
import { answerEmbeddings } from "../../../../../testing/e2e/fake-openrouter/embeddings";
import { createTestBackend } from "../../core/tests/api";
import { createTestSearchPreparationDeps } from "../../core/tests/test-search-deps";
import { createTestSearchOpenRouter } from "../../core/tests/test-search-open-router";
import type { SearchRewriteResult } from "../../open-router/types";
import type { TypeSafeQuestions } from "../../typesafe/services/types";
import { prepareSearchRequest } from "./prepare-search-request";
import type { SpeculativeSearchPrefetchSlot } from "./search-prefetch";

const NOW = new Date("2026-06-17T12:00:00.000Z");

type DecisionRequest = { state: unknown; questions: TypeSafeQuestions };

async function createPreparationSetup(
  rewriteSearchQuery: (query: string) => SearchRewriteResult = (query) => ({
    embeddingQuery: query,
    detectedContentTypes: [],
  }),
) {
  const backend = await createTestBackend();
  onTestFinished(() => backend.close(), 60_000);
  const user = await backend.createUser({ initialize: false });

  const rewriteQueries: string[] = [];
  const decisionQueries: string[] = [];
  const { openRouter, embed } = createTestSearchOpenRouter({
    answerEmbeddings,
    answerDecisions: ({ state, questions }: DecisionRequest) => {
      decisionQueries.push(String((state as { query?: unknown }).query ?? ""));
      const [key, question] = Object.entries(questions)[0]!;
      const criteriaKeys =
        question.type === "choice" ? Object.keys(question.criteria) : [];
      const chosen =
        key === "queryIntent"
          ? "broad-information-gathering"
          : key === "platform"
            ? "twitter"
            : "unspecified";
      return {
        id: "fake-decision",
        model: "jev-test",
        answers: {
          [key]: {
            type: "choice",
            choice: chosen,
            probabilities: Object.fromEntries(
              criteriaKeys.map((option) => [option, option === chosen ? 1 : 0]),
            ),
            confidence: 1,
          },
        },
        usage: { input_tokens: 1, output_tokens: 0 },
      };
    },
  });
  openRouter.setMockResponse("rewriteSearchQuery", (query) => {
    rewriteQueries.push(query);
    return rewriteSearchQuery(query);
  });
  const deps = createTestSearchPreparationDeps({
    backend,
    userId: user.id,
    openRouter,
  });

  return {
    deps,
    embed,
    embeddedTexts: openRouter.embeddingInputs,
    rewriteQueries,
    decisionQueries,
  };
}

describe("prepareSearchRequest", () => {
  test("resolves simple relative date queries deterministically without LLM rewrite or Jev", async () => {
    const { deps, embed, rewriteQueries, embeddedTexts, decisionQueries } =
      await createPreparationSetup();

    const prefetchSlot: SpeculativeSearchPrefetchSlot = {};
    const prepared = await prepareSearchRequest(
      { query: "sourdough last two weeks" },
      deps,
      {
        now: NOW,
        rewriteDecisionMode: "selective",
        speculativePrefetchSlot: prefetchSlot,
      },
    );

    expect(rewriteQueries).toEqual([]);
    expect(decisionQueries).toEqual([]);
    expect(prepared.searchParams.queryText).toBe("sourdough");
    expect(prepared.searchParams.compiledSearchPlan).toEqual({
      lexicalQueryText: "sourdough",
      lexicalQueryTextMatchMode: "OR",
      semanticQueryText: "sourdough",
      plannerApplied: false,
    });
    expect(prepared.searchParams.filters.timeRange).toEqual({
      start: Date.parse("2026-06-03T00:00:00.000Z"),
      end: Date.parse("2026-06-17T23:59:59.999Z"),
    });
    expect(
      prepared.searchParams.searchRewrite?.debug?.heuristicRewriteResult,
    ).toMatchObject({
      embeddingQuery: "sourdough",
      dateFilter: { from: "2026-06-03", to: "2026-06-17" },
    });
    expect(prefetchSlot.prefetch?.queryEmbedding?.normalizedQueryText).toBe(
      "sourdough",
    );
    const embeddingOutcome =
      await prefetchSlot.prefetch?.queryEmbedding?.promise;
    expect(embeddingOutcome).toMatchObject({
      ok: true,
      result: {
        requested: true,
        generated: true,
        embedding: embed("sourdough"),
      },
    });
    expect(embeddedTexts).toEqual(["sourdough"]);
  });

  test("applies deterministic dateFilter alongside compact LLM rewrite and real Jev classification", async () => {
    const { deps, rewriteQueries, decisionQueries } =
      await createPreparationSetup(() => ({
        embeddingQuery: "tweets I saved about sourdough",
        detectedContentTypes: [],
        requiredTerms: ["sourdough"],
        intentConfidence: "high",
      }));

    const prepared = await prepareSearchRequest(
      { query: "tweets I saved last week about sourdough" },
      deps,
      { now: NOW, rewriteDecisionMode: "selective" },
    );

    expect(rewriteQueries).toEqual(["tweets I saved about sourdough"]);
    expect(decisionQueries).toEqual([
      "tweets I saved about sourdough",
      "tweets I saved about sourdough",
      "tweets I saved about sourdough",
    ]);
    expect(prepared.searchParams.intentConfidence).toBe("high");
    expect(prepared.searchParams.strictIntentApplied).toBe(true);
    expect(prepared.searchParams.filters.contentTypes).toEqual(["twitter"]);
    expect(prepared.searchParams.filters.timeRange).toEqual({
      start: Date.parse("2026-06-08T00:00:00.000Z"),
      end: Date.parse("2026-06-17T23:59:59.999Z"),
    });
    expect(
      prepared.searchParams.searchRewrite?.debug?.heuristicRewriteResult,
    ).toMatchObject({
      intentConfidence: "high",
      dateFilter: { from: "2026-06-08", to: "2026-06-17" },
    });
  });

  test("routes unresolvable time frames to LLM rewrite and fails if neither resolves dateFilter", async () => {
    const { deps: resolvedDeps } = await createPreparationSetup(() => ({
      embeddingQuery: "sourdough meeting",
      detectedContentTypes: [],
      dateFilter: { from: "2026-06-16", to: "2026-06-16" },
    }));

    const resolved = await prepareSearchRequest(
      { query: "sourdough from yesterday's meeting" },
      resolvedDeps,
      { now: NOW, rewriteDecisionMode: "selective" },
    );

    expect(resolved.searchParams.filters.timeRange).toEqual({
      start: Date.parse("2026-06-16T00:00:00.000Z"),
      end: Date.parse("2026-06-16T23:59:59.999Z"),
    });

    const { deps: unresolvedDeps } = await createPreparationSetup(() => ({
      embeddingQuery: "sourdough meeting",
      detectedContentTypes: [],
    }));

    await expect(
      prepareSearchRequest(
        { query: "sourdough from yesterday's meeting" },
        unresolvedDeps,
        { now: NOW, rewriteDecisionMode: "selective" },
      ),
    ).rejects.toThrow(
      "Could not resolve the search time frame. Please select the dates in the date filter.",
    );
  });
});
