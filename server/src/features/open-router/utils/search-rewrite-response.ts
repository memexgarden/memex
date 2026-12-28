import { normalizeNamedEntityQueryMentions } from "@app/common/features/core/utils/search/named-entity-query-mentions";
import type { SearchRewriteResult } from "../types";
import { extractJsonObject } from "./extract-json-object";
import { resolveSearchTimeFrame } from "./search-time-frame";

// Ranking lowers the weight of each optional anchor to this limit
// (MAX_SECONDARY_SEARCH_ANCHOR_WEIGHT), so only a required term can keep more.
const MAX_OPTIONAL_TERM_WEIGHT = 0.55;

class InvalidSearchRewriteResponseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidSearchRewriteResponseError";
  }
}

type SearchRewritePayload = {
  terms?: unknown;
  related?: unknown;
  text?: unknown;
  exclude?: unknown;
  when?: unknown;
  broad?: unknown;
  names?: unknown;
};

const readEntries = (value: unknown): Array<[string, unknown]> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? Object.entries(value)
        .map(([key, entry]): [string, unknown] => [key.trim(), entry])
        .filter(([key]) => key.length > 0)
    : [];

const readStrings = (value: unknown): string[] =>
  Array.isArray(value)
    ? Array.from(
        new Set(
          value
            .filter((entry): entry is string => typeof entry === "string")
            .map((entry) => entry.trim())
            .filter((entry) => entry.length > 0),
        ),
      )
    : [];

const normalizeWords = (value: string): string =>
  value.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();

/**
 * A wrong period hides the item that the user looks for. Accept only a period
 * whose time expression the model copied from the query. A year alone, as in
 * "1929 market crash", belongs to the topic.
 */
function readPeriod(query: string, value: unknown): unknown {
  if (!Array.isArray(value) || typeof value[0] !== "string") {
    return undefined;
  }
  const words = normalizeWords(value[0]);
  return words &&
    !/^\d{4}s?$/.test(words) &&
    normalizeWords(query).includes(words)
    ? value[1]
    : undefined;
}

/**
 * Expands the compact answer of the rewrite model. The model writes each
 * concept once, because every output token delays the search.
 * Bump SEARCH_REWRITE_PARSER_VERSION when the result for an answer changes.
 */
export function parseSearchRewriteResponse(
  query: string,
  content: string,
  options: { currentDateUTC: string },
): SearchRewriteResult {
  const jsonContent = extractJsonObject(content);
  if (!jsonContent) {
    throw new InvalidSearchRewriteResponseError(
      "Search rewrite provider returned no JSON object",
    );
  }

  try {
    const parsed = JSON.parse(jsonContent) as SearchRewritePayload;
    const terms = readEntries(parsed.terms).flatMap(([term, value]) => {
      const weight = Number(value);
      return Number.isFinite(weight) && weight > 0
        ? [{ term, weight: Math.min(weight, 1) }]
        : [];
    });
    const requiredTerms = terms
      .filter(({ weight }) => weight > MAX_OPTIONAL_TERM_WEIGHT)
      .map(({ term }) => term);
    const phrases = terms.filter(({ term }) => /\s/.test(term));
    const optionalTerms = readStrings(parsed.related);
    const excludedTerms = readStrings(parsed.exclude);
    const period = readPeriod(query, parsed.when);
    const dateFilter =
      period != null
        ? resolveSearchTimeFrame(period, options.currentDateUTC)
        : undefined;
    const text =
      typeof parsed.text === "string" &&
      (dateFilter || excludedTerms.length > 0)
        ? parsed.text.trim()
        : "";

    return {
      // The search can use the embedding that it requested early only when this
      // stays equal to the query.
      embeddingQuery: text || query.trim(),
      ...(dateFilter ? { dateFilter } : {}),
      detectedContentTypes: [],
      ...(requiredTerms.length > 0 ? { requiredTerms } : {}),
      ...(optionalTerms.length > 0 ? { optionalTerms } : {}),
      ...(excludedTerms.length > 0 ? { excludedTerms } : {}),
      intentConfidence:
        parsed.broad === true || terms.length === 0 ? "low" : "high",
      ...(terms.length > 0
        ? {
            anchorGroups: terms.map(({ term, weight }) => ({
              key: term,
              exactTerms: [term],
              weight,
            })),
          }
        : {}),
      ...(phrases.length > 0
        ? {
            phraseGroups: phrases.map(({ term, weight }) => ({
              phrase: term,
              weight,
            })),
          }
        : {}),
      namedEntityMentions: normalizeNamedEntityQueryMentions(
        readEntries(parsed.names).map(([name, value]) => {
          const labels = String(value)
            .toLowerCase()
            .split(/[^a-z]+/);
          return {
            key: name,
            text: name,
            kind: labels[0],
            certainty: labels.includes("uncertain") ? "uncertain" : "likely",
            role: labels.includes("excluded")
              ? "excluded"
              : labels.includes("reference")
                ? "reference"
                : "subject",
          };
        }),
      ),
    };
  } catch {
    throw new InvalidSearchRewriteResponseError(
      "Search rewrite provider returned a malformed answer",
    );
  }
}
