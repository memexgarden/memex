import { describe, expect, test } from "vitest";
import { resolveSearchRewriteDecision } from "./search-rewrite-decision";

const NOW = new Date("2026-06-17T12:00:00.000Z");

const decide = (query: string) =>
  resolveSearchRewriteDecision({
    query,
    mode: "selective",
    legacyShouldRewrite: true,
    now: NOW,
  });

describe("resolveSearchRewriteDecision with deterministic date extraction", () => {
  test.each([
    ["sourdough last week", "safe_exact"],
    ["rust yesterday", "safe_exact"],
    ["sourdough today", "safe_exact"],
    ["sourdough this week", "safe_exact"],
    ["sourdough this month", "safe_exact"],
    ['"product-led growth" last month', "quoted_phrase"],
    ["yesterday", "safe_exact"],
    ["this week", "safe_exact"],
  ])(
    "skips LLM rewrite for simple deterministic date query %j (%s)",
    (query, expectedReason) => {
      expect(decide(query)).toMatchObject({
        classification: "skip",
        reason: expectedReason,
        effectiveAction: "skip",
      });
    },
  );

  test.each([
    ["that tweet I saved last week about sourdough", "memory_or_deictic"],
    ["sourdough notes from yesterday", "annotation_or_highlight"],
    ["youtube videos from last month", "content_format"],
    ["sourdough without yeast last week", "negation"],
  ])(
    "still rewrites complex query %j using remaining query reason %s",
    (query, expectedReason) => {
      expect(decide(query)).toMatchObject({
        classification: "rewrite",
        reason: expectedReason,
        effectiveAction: "rewrite",
      });
    },
  );

  test.each([
    "sourdough yesterday or last week",
    "sourdough from yesterday's meeting",
    "sourdough before yesterday",
    "notes until today",
    "sourdough from the last 2 weeks of 2024",
    "sourdough since 2024-06-01",
    "sourdough before 2025",
    "sourdough between 2022 and 2024",
    "sourdough last 0 days",
    "the last week of 2024 sourdough",
  ])(
    "routes unresolvable or calendar time-frame query %j to LLM rewrite as retrieval_time_frame",
    (query) => {
      expect(decide(query)).toMatchObject({
        classification: "rewrite",
        reason: "retrieval_time_frame",
        effectiveAction: "rewrite",
      });
    },
  );

  test.each([
    '"last week" sourdough',
    "“yesterday” sourdough",
    "films released in 2020",
    "elections in 2024",
    "made a film in three days",
    "startups going public by 2030",
    "talk to users every day",
  ])(
    "does not classify non-retrieval or topical-year query %j as retrieval_time_frame",
    (query) => {
      expect(decide(query).reason).not.toBe("retrieval_time_frame");
    },
  );
});
