import { describe, expect, it } from "vitest";
import { mapHybridSearchRowsToContentEntities } from "./hybrid-search-row-mapping";

describe("mapHybridSearchRowsToContentEntities", () => {
  it("preserves hybrid search library membership unsaved flags for shared view results", () => {
    const { results, referencedEntities } =
      mapHybridSearchRowsToContentEntities([
        {
          payload: {
            id: "11111111-1111-4111-8111-111111111111",
            type: "web",
            url: "https://example.com/shared-only",
            title: "Shared view page outside library",
            unsaved: true,
          },
          fts_score: 0.9,
          vector_score: 0.8,
          matched_source_content_id: null,
          referenced_entity_payloads: [
            {
              id: "33333333-3333-4333-8333-333333333333",
              type: "web",
              url: "https://example.com/referenced-unsaved",
              title: "Referenced unsaved page",
              unsaved: true,
            },
          ],
        },
        {
          payload: {
            id: "22222222-2222-4222-8222-222222222222",
            type: "web",
            url: "https://example.com/in-library",
            title: "Saved library page",
            unsaved: false,
          },
          fts_score: 0.7,
          vector_score: 0.6,
          matched_source_content_id: null,
        },
      ]);

    expect(results).toHaveLength(2);
    expect(results[0]?.unsaved).toBe(true);
    expect(results[1]?.unsaved).toBe(false);
    expect(referencedEntities[0]?.unsaved).toBe(true);
  });
});
