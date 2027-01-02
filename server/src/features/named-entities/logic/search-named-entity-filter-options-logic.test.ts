import { Effect } from "effect";
import { expect, it } from "vitest";
import { SearchNamedEntityFilterOptionsLogic } from "./search-named-entity-filter-options-logic";

it("reports missing Qdrant storage without assuming a URL was configured", async () => {
  const logic = new SearchNamedEntityFilterOptionsLogic({
    namedEntities: {
      getUserNamedEntityIds: () => Effect.succeed([]),
      getFilterOptions: () => Effect.succeed([]),
    },
  });
  await expect(
    Effect.runPromise(logic.execute({ userId: "reader", query: "Memex" })),
  ).rejects.toThrow("Qdrant storage is unavailable for named-entity search");
});
