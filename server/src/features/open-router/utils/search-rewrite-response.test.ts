import { describe, expect, it } from "vitest";
import { parseSearchRewriteResponse } from "./search-rewrite-response";

// Answers recorded from openai/gpt-6-luna with the current prompt.
const parse = (query: string, answer: string) =>
  parseSearchRewriteResponse(query, answer, { currentDateUTC: "2026-12-28" });

describe("parseSearchRewriteResponse", () => {
  it("expands each concept into the ranking signals", () => {
    const query = "cheaper alternatives to Vercel for hobby projects";
    expect(
      parse(
        query,
        '{"terms":{"alternatives":0.8,"Vercel":1,"cheaper":0.7,"hobby projects":0.6},"names":{"Vercel":"product reference"}}',
      ),
    ).toEqual({
      embeddingQuery: query,
      detectedContentTypes: [],
      requiredTerms: ["alternatives", "Vercel", "cheaper", "hobby projects"],
      intentConfidence: "high",
      anchorGroups: [
        { key: "alternatives", exactTerms: ["alternatives"], weight: 0.8 },
        { key: "Vercel", exactTerms: ["Vercel"], weight: 1 },
        { key: "cheaper", exactTerms: ["cheaper"], weight: 0.7 },
        { key: "hobby projects", exactTerms: ["hobby projects"], weight: 0.6 },
      ],
      phraseGroups: [{ phrase: "hobby projects", weight: 0.6 }],
      namedEntityMentions: [
        {
          key: "Vercel",
          text: "Vercel",
          kind: "product",
          certainty: "likely",
          role: "reference",
        },
      ],
    });
  });

  it("requires only terms above the limit of an optional anchor", () => {
    const result = parse(
      "I saved a tweet sometimes in the last 2 weeks, I think, about the power of writing your customers daily",
      '{"terms":{"writing":0.7,"customers":0.6,"daily":0.5},"when":["last 2 weeks","last 2 weeks"],"text":"about the power of writing your customers daily"}',
    );
    expect(result.requiredTerms).toEqual(["writing", "customers"]);
    expect(result.dateFilter).toEqual({ from: "2026-12-14", to: "2026-12-28" });
    expect(result.embeddingQuery).toBe(
      "about the power of writing your customers daily",
    );
  });

  it("keeps an excluded name out of the search text and the subjects", () => {
    const result = parse(
      "furniture assembly excluding IKEA",
      '{"text":"furniture assembly","terms":{"furniture assembly":1},"names":{"IKEA":"organization excluded"},"exclude":["IKEA"]}',
    );
    expect(result.embeddingQuery).toBe("furniture assembly");
    expect(result.anchorGroups?.map((group) => group.key)).toEqual([
      "furniture assembly",
    ]);
    expect(result.excludedTerms).toEqual(["IKEA"]);
    expect(result.namedEntityMentions).toMatchObject([
      { text: "IKEA", role: "excluded" },
    ]);
  });

  it("does not use a year of the topic as a save date", () => {
    const query = "1929 stock market crash explained";
    const result = parse(
      query,
      '{"terms":{"stock market crash":1,"1929":0.8,"explained":0.4},"when":[ "1929",{"from":"1929-01-01","to":"1929-12-31"}],"text":"1929 stock market crash explained"}',
    );
    expect(result.dateFilter).toBeUndefined();
    expect(result.embeddingQuery).toBe(query);
  });

  it("rejects an answer without a JSON object", () => {
    expect(() => parse("grep", "no object here")).toThrow(
      "returned no JSON object",
    );
  });
});
