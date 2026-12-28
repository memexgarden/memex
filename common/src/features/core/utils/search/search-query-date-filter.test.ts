import { describe, expect, test } from "vitest";
import {
  extractDeterministicSearchDateFilter,
  hasSearchQueryTimeFrame,
  intersectSearchDateFilter,
  parseSearchDateFilter,
} from "./search-query-date-filter";

const WED_2026_06_17 = new Date("2026-06-17T14:30:00.000Z");

describe("extractDeterministicSearchDateFilter", () => {
  test.each([
    [
      "sourdough today",
      { from: "2026-06-17", to: "2026-06-17" },
      "sourdough",
      "today",
    ],
    [
      "sourdough from today",
      { from: "2026-06-17", to: "2026-06-17" },
      "sourdough",
      "from today",
    ],
    [
      "sourdough yesterday",
      { from: "2026-06-16", to: "2026-06-16" },
      "sourdough",
      "yesterday",
    ],
    [
      "sourdough from yesterday",
      { from: "2026-06-16", to: "2026-06-16" },
      "sourdough",
      "from yesterday",
    ],
    [
      "sourdough last day",
      { from: "2026-06-16", to: "2026-06-17" },
      "sourdough",
      "last day",
    ],
    [
      "sourdough previous day",
      { from: "2026-06-16", to: "2026-06-16" },
      "sourdough",
      "previous day",
    ],
    [
      "sourdough last 3 days",
      { from: "2026-06-14", to: "2026-06-17" },
      "sourdough",
      "last 3 days",
    ],
    [
      "sourdough past five days",
      { from: "2026-06-12", to: "2026-06-17" },
      "sourdough",
      "past five days",
    ],
    [
      "sourdough last week",
      { from: "2026-06-08", to: "2026-06-17" },
      "sourdough",
      "last week",
    ],
    [
      "sourdough in the past week",
      { from: "2026-06-10", to: "2026-06-17" },
      "sourdough",
      "in the past week",
    ],
    [
      "sourdough last two weeks",
      { from: "2026-06-03", to: "2026-06-17" },
      "sourdough",
      "last two weeks",
    ],
    [
      "sourdough over the past 2 weeks",
      { from: "2026-06-03", to: "2026-06-17" },
      "sourdough",
      "over the past 2 weeks",
    ],
    [
      "sourdough last month",
      { from: "2026-05-01", to: "2026-05-31" },
      "sourdough",
      "last month",
    ],
    [
      "sourdough previous month",
      { from: "2026-05-01", to: "2026-05-31" },
      "sourdough",
      "previous month",
    ],
    [
      "sourdough in the past month",
      { from: "2026-05-17", to: "2026-06-17" },
      "sourdough",
      "in the past month",
    ],
    [
      "sourdough last 3 months",
      { from: "2026-03-17", to: "2026-06-17" },
      "sourdough",
      "last 3 months",
    ],
    [
      "sourdough last year",
      { from: "2025-01-01", to: "2025-12-31" },
      "sourdough",
      "last year",
    ],
    [
      "sourdough past year",
      { from: "2025-06-17", to: "2026-06-17" },
      "sourdough",
      "past year",
    ],
    [
      "sourdough last 2 years",
      { from: "2024-06-17", to: "2026-06-17" },
      "sourdough",
      "last 2 years",
    ],
    [
      "sourdough this week",
      { from: "2026-06-15", to: "2026-06-17" },
      "sourdough",
      "this week",
    ],
    [
      "sourdough this month",
      { from: "2026-06-01", to: "2026-06-17" },
      "sourdough",
      "this month",
    ],
    [
      "sourdough this year",
      { from: "2026-01-01", to: "2026-06-17" },
      "sourdough",
      "this year",
    ],
    [
      "yesterday sourdough",
      { from: "2026-06-16", to: "2026-06-16" },
      "sourdough",
      "yesterday",
    ],
    [
      "sourdough (last week)",
      { from: "2026-06-08", to: "2026-06-17" },
      "sourdough",
      "last week",
    ],
    [
      "notes from last week, sourdough",
      { from: "2026-06-08", to: "2026-06-17" },
      "notes, sourdough",
      "from last week",
    ],
    [
      'notes from "vector search" last week',
      { from: "2026-06-08", to: "2026-06-17" },
      'notes from "vector search"',
      "last week",
    ],
  ])(
    "parses %j deterministically",
    (query, expectedFilter, expectedCleaned, expectedMatched) => {
      expect(
        extractDeterministicSearchDateFilter(query, WED_2026_06_17),
      ).toEqual({
        dateFilter: expectedFilter,
        matchedText: expectedMatched,
        cleanedQuery: expectedCleaned,
        strippedDatePhrase: true,
      });
    },
  );

  test("keeps original query when the entire query is a relative date phrase", () => {
    expect(
      extractDeterministicSearchDateFilter("yesterday", WED_2026_06_17),
    ).toEqual({
      dateFilter: { from: "2026-06-16", to: "2026-06-16" },
      matchedText: "yesterday",
      cleanedQuery: "yesterday",
      strippedDatePhrase: false,
    });
    expect(
      extractDeterministicSearchDateFilter("last week", WED_2026_06_17),
    ).toEqual({
      dateFilter: { from: "2026-06-08", to: "2026-06-17" },
      matchedText: "last week",
      cleanedQuery: "last week",
      strippedDatePhrase: false,
    });
  });

  test("clamps month arithmetic at month-end and leap years", () => {
    const mar31 = new Date("2026-03-31T10:00:00.000Z");
    expect(
      extractDeterministicSearchDateFilter("notes past 1 month", mar31),
    ).toMatchObject({
      dateFilter: { from: "2026-02-28", to: "2026-03-31" },
      cleanedQuery: "notes",
    });

    const mar31Leap = new Date("2024-03-31T10:00:00.000Z");
    expect(
      extractDeterministicSearchDateFilter("notes past 1 month", mar31Leap),
    ).toMatchObject({
      dateFilter: { from: "2024-02-29", to: "2024-03-31" },
      cleanedQuery: "notes",
    });

    const sun = new Date("2026-06-21T10:00:00.000Z");
    expect(
      extractDeterministicSearchDateFilter("notes this week", sun),
    ).toMatchObject({
      dateFilter: { from: "2026-06-15", to: "2026-06-21" },
    });
    expect(
      extractDeterministicSearchDateFilter("notes past week", sun),
    ).toMatchObject({
      dateFilter: { from: "2026-06-14", to: "2026-06-21" },
    });
    expect(
      extractDeterministicSearchDateFilter("notes last week", sun),
    ).toMatchObject({
      dateFilter: { from: "2026-06-08", to: "2026-06-21" },
    });

    const jan10 = new Date("2026-01-10T10:00:00.000Z");
    expect(
      extractDeterministicSearchDateFilter("notes last month", jan10),
    ).toMatchObject({
      dateFilter: { from: "2025-12-01", to: "2025-12-31" },
    });
  });

  test.each([
    "sourdough recipe",
    "https://example.com/2024/today",
    "example.com/last-week",
    'sourdough "last week"',
    "sourdough “yesterday”",
    "sourdough yesterday or last week",
    "articles saved in 2024 or last week",
    "articles saved last week or in 2024",
    "notes from 2024 last week",
    "sourdough from yesterday's meeting",
    "sourdough before yesterday",
    "notes until today",
    "articles after last week",
    "sourdough since yesterday",
    "sourdough - yesterday",
    "sourdough last days",
    "sourdough last 0 days",
    "the last week of 2024 sourdough",
    "sourdough from the last 2 weeks of 2024",
    "the last 3 months of 2023 sourdough",
    "films released in 2020",
    "elections in 2024",
    "sourdough in 2024",
    "inflation before 2008",
    "sourdough since 2024-06-01",
    "sourdough after 2025-01-01",
    "sourdough between 2022 and 2024",
    "world war in 1945",
    "climate targets in 2030",
    "made a film in three days",
    "talk to users every day",
    "last week and this month sourdough",
  ])("returns null for non-deterministic or ambiguous query %j", (query) => {
    expect(
      extractDeterministicSearchDateFilter(query, WED_2026_06_17),
    ).toBeNull();
  });
});

describe("hasSearchQueryTimeFrame", () => {
  test("ignores quoted dates and detects unquoted relative or explicit ranges", () => {
    expect(hasSearchQueryTimeFrame('"last week" sourdough')).toBe(false);
    expect(hasSearchQueryTimeFrame("“yesterday” sourdough")).toBe(false);
    expect(hasSearchQueryTimeFrame("sourdough last 2 weeks")).toBe(true);
    expect(hasSearchQueryTimeFrame("sourdough before yesterday")).toBe(true);
    expect(hasSearchQueryTimeFrame("sourdough since 2024")).toBe(true);
    expect(hasSearchQueryTimeFrame("sourdough recipe")).toBe(false);
  });
});

describe("parseSearchDateFilter and intersectSearchDateFilter", () => {
  test("validates calendar dates and intersects with existing timeRange", () => {
    expect(
      parseSearchDateFilter({ from: "2026-06-01", to: "2026-06-17" }),
    ).toEqual({
      from: "2026-06-01",
      to: "2026-06-17",
    });
    expect(() =>
      parseSearchDateFilter({ from: "2026-02-30", to: "2026-03-01" }),
    ).toThrow("not a valid calendar date");

    const existingStart = Date.parse("2026-06-05T00:00:00.000Z");
    const intersected = intersectSearchDateFilter(
      { start: existingStart },
      { from: "2026-06-01", to: "2026-06-17" },
    );
    expect(intersected).toEqual({
      start: existingStart,
      end: Date.parse("2026-06-17T23:59:59.999Z"),
    });
  });
});
