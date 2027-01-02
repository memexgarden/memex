import { expect, test } from "vitest";
import { createTestBackend } from "../../core/tests/api";
import { answerAsJev } from "./test-jev-answers";
import {
  createRecordedSearch,
  parseEvents,
  type StreamEvent,
} from "./test-recorded-search";

test.each([
  { name: "a text search", input: { searchMode: "lexical", limit: 10 } },
  {
    name: "a reranked search",
    input: { enableRerank: true, limit: 3, rerankWindow: 3 },
  },
] as const)(
  "$name finds an item that was not in the index the first time",
  async ({ input }) => {
    const { service } = answerAsJev({
      judge: (documents) => documents.map(() => true),
    });
    const { indexItem, library, reported, searchPage } =
      await createRecordedSearch(
        await createTestBackend(),
        undefined,
        service,
        { isIndexed: false },
      );
    // The recorded post and video name Claude Code.
    const search = async () => {
      const { results } = await searchPage({ query: "Claude Code", ...input });
      return results.map(({ id }) => id);
    };
    // A new process does not reuse its first search of a library.
    expect(await search()).toEqual([]);
    expect(await search()).toEqual([]);

    await Promise.all(library.map(indexItem));

    expect(await search()).toEqual(expect.arrayContaining(library.slice(0, 2)));
    expect(reported).toEqual([]);
  },
);

test("a later page that names its session continues the list of that first page", async () => {
  const { indexItem, library, stream } = await createRecordedSearch(
    await createTestBackend(),
    undefined,
    undefined,
    { isIndexed: false },
  );
  // Each recorded item names Claude.
  const input = { query: "Claude", searchMode: "lexical", limit: 1 } as const;
  const read = async (page = {}) => {
    const response = await stream({ ...input, ...page });
    const events = parseEvents(await response.text());
    return events.find(({ type }) => type === "results")!;
  };
  /** As a pull to refresh does, this does not reuse an earlier list. */
  const open = () => read({ reuseSearchSession: false });
  /** The IDs of a first page and of all its later pages. */
  const follow = async ({ results, meta }: StreamEvent) => {
    const ids = results.map(({ id }) => id);
    let next = meta;
    while (next.hasMore) {
      const page = await read({
        offset: next.nextOffset,
        searchSessionId: meta.searchSessionId,
        reuseSearchSession: true,
      });
      expect(page.meta.searchSessionReused).toBe(true);
      ids.push(...page.results.map(({ id }) => id));
      next = page.meta;
    }
    return ids;
  };
  await Promise.all(library.slice(1).map(indexItem));
  // A new process does not reuse its first search of a library.
  await read();
  await read();

  const first = await open();
  const firstList = await follow(first);
  await indexItem(library[0]);
  const newer = await open();

  expect(newer.meta.searchSessionId).not.toBe(first.meta.searchSessionId);
  expect(firstList.toSorted()).toEqual(library.slice(1).toSorted());
  expect(await follow(first)).toEqual(firstList);
  expect((await follow(newer)).toSorted()).toEqual(library.toSorted());
});
