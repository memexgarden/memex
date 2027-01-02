import { describe, expect, it } from "vitest";
import { buildPreparedSearchRequestBase } from "@app/common/features/search/utils/stream-search";
import {
  buildStreamSearchFunctionInput,
  isDirectClientSearch,
  shouldPrepareStreamSearchOnClient,
} from "./stream-search-request";

describe("shouldPrepareStreamSearchOnClient", () => {
  it("skips client preparation for AI and lexical queries, including #tag queries", () => {
    expect(
      shouldPrepareStreamSearchOnClient({
        query: "apple",
        searchMode: "hybrid",
      }),
    ).toBe(false);
    expect(
      shouldPrepareStreamSearchOnClient({
        query: "apple #talks",
        searchMode: "hybrid",
      }),
    ).toBe(false);
    expect(
      shouldPrepareStreamSearchOnClient({
        query: "#talks",
        searchMode: "hybrid",
      }),
    ).toBe(false);
    expect(shouldPrepareStreamSearchOnClient({ query: "#talks" })).toBe(false);
    expect(
      shouldPrepareStreamSearchOnClient({
        query: "apple",
        searchMode: "lexical",
      }),
    ).toBe(false);
    expect(
      shouldPrepareStreamSearchOnClient({
        query: "apple",
        publicToken: "shared",
      }),
    ).toBe(false);
  });

  it("skips client preparation for private library browse", () => {
    expect(shouldPrepareStreamSearchOnClient({})).toBe(false);
    expect(shouldPrepareStreamSearchOnClient({ query: "   " })).toBe(false);
    expect(
      shouldPrepareStreamSearchOnClient({
        tag: "talks",
        searchMode: "hybrid",
      }),
    ).toBe(false);
  });

  it("skips client preparation when backend-only view or keyword filters are present", () => {
    expect(
      shouldPrepareStreamSearchOnClient({
        tag: "talks",
        publicToken: "shared",
        viewIds: ["view-1"],
      }),
    ).toBe(false);
    expect(
      shouldPrepareStreamSearchOnClient({
        tag: "talks",
        publicToken: "shared",
        scopeExpression: { type: "query", text: "baking" },
      }),
    ).toBe(false);
  });

  it("allows client preparation for empty-query non-private-browse searches served directly", () => {
    const params = {
      tag: "talks",
      publicToken: "shared",
      searchMode: "hybrid" as const,
      scopeExpression: { type: "tag" as const, tagId: "tag-1" },
    };

    expect(shouldPrepareStreamSearchOnClient(params)).toBe(true);
    expect(
      isDirectClientSearch(
        buildPreparedSearchRequestBase(params, {
          userId: "user-1",
          resolvedTagIds: ["tag-1"],
          timeRange: {},
        }),
      ),
    ).toBe(true);
  });
});

describe("buildStreamSearchFunctionInput", () => {
  it("preserves explicit tagId and tagName filters alongside inline #tag queries", () => {
    const payload = buildStreamSearchFunctionInput({
      query: "#talks",
      tagId: "tag-2",
      tagName: "other",
      searchMode: "hybrid",
    });

    expect(payload).toMatchObject({
      query: "#talks",
      tagId: "tag-2",
      tagName: "other",
      searchMode: "hybrid",
    });
  });
});
