import { describe, expect, it } from "vitest";
import type { SearchStreamEvent } from "@app/common/features/cloud-functions/services/types";
import {
  TAG_ID,
  USER,
  collect,
  compactTag,
  createSearchBackgroundHarness,
  first,
  fromEvents,
  resultsEvent,
  second,
} from "./test-search-background-module";

describe("streamed search over RPC", () => {
  it("gives the stream request a signal that the caller of this RPC aborts", async () => {
    const { client, streamCalls } = await createSearchBackgroundHarness({
      stream: fromEvents([resultsEvent()]),
    });
    const caller = new AbortController();
    const otherCaller = new AbortController();
    const firstStream = client
      .search({ signal: caller.signal })
      .streamSearchContent({ query: "apple" });
    const otherStream = client
      .search({ signal: otherCaller.signal })
      .streamSearchContent({ query: "apple" });
    await firstStream.next();
    await otherStream.next();
    expect(streamCalls.map((call) => call.name)).toEqual([
      "stream-search",
      "stream-search",
    ]);
    caller.abort();
    expect(streamCalls[0].options.signal.aborted).toBe(true);
    expect(streamCalls[1].options.signal.aborted).toBe(false);
    await expect(firstStream.next()).rejects.toBe(caller.signal.reason);
    await collect(otherStream);
    expect(otherCaller.signal.aborted).toBe(false);
  });

  it("aborts the stream request when the module closes", async () => {
    const { client, logic, streamCalls } = await createSearchBackgroundHarness({
      stream: fromEvents([resultsEvent()]),
    });
    await collect(client.search.streamSearchContent({ query: "apple" }));
    await logic.cleanup();
    expect(streamCalls[0].options.signal.aborted).toBe(true);
  });

  it("sends no request when the caller aborts during the account lookup", async () => {
    const lookup = Promise.withResolvers<{ uid: string } | null>();
    const lookupStart = Promise.withResolvers<void>();
    let isInitialized = false;
    const { client, streamCalls, storageCalls } =
      await createSearchBackgroundHarness({
        getCurrentUser: () => {
          if (!isInitialized) {
            isInitialized = true;
            return Promise.resolve(USER);
          }
          lookupStart.resolve();
          return lookup.promise;
        },
      });
    const caller = new AbortController();
    const events = collect(
      client.search({ signal: caller.signal }).streamSearchContent({
        tag: "talks",
        publicToken: "shared",
      }),
    );
    await lookupStart.promise;
    caller.abort();
    lookup.resolve(USER);
    expect(await events).toEqual([]);
    await new Promise((resolve) => setTimeout(resolve));
    expect(streamCalls).toEqual([]);
    expect(storageCalls).toEqual([]);
  });

  it("sends no request when the caller aborts during the tag lookup", async () => {
    const caller = new AbortController();
    const { client, streamCalls, storageCalls } =
      await createSearchBackgroundHarness({
        storage: {
          "pageInteractions.getTagIdsByName": () => {
            caller.abort();
            return [{ id: TAG_ID, name: "talks" }];
          },
        },
      });
    expect(
      await collect(
        client
          .search({ signal: caller.signal })
          .streamSearchContent({ tag: "talks", publicToken: "shared" }),
      ),
    ).toEqual([]);
    expect(streamCalls).toEqual([]);
    expect(storageCalls.map((call) => call.name)).toEqual([
      "pageInteractions.getTagIdsByName",
    ]);
  });

  it("gives streamed tags the signed-in owner and passes other events through", async () => {
    const contexts: SearchStreamEvent = {
      type: "chunk_contexts",
      chunkContextsByResultId: {},
    };
    const { client } = await createSearchBackgroundHarness({
      stream: fromEvents([
        resultsEvent({ referencedTags: [compactTag] }),
        { type: "browse_tags", tags: [compactTag] },
        contexts,
      ]),
    });
    const [results, tags, passed] = await collect(
      client.search.streamSearchContent({ query: "apple" }),
    );
    expect(results).toMatchObject({
      type: "results",
      results: [{ id: first.id }, { id: second.id }],
      referencedTags: [{ id: TAG_ID, name: "talks", user_id: USER.uid }],
    });
    expect(tags).toMatchObject({
      type: "browse_tags",
      tags: [{ id: TAG_ID, user_id: USER.uid }],
    });
    expect(passed).toEqual(contexts);
  });

  it("asks the function without a session only for a demo library", async () => {
    const { client, streamCalls } = await createSearchBackgroundHarness({
      user: null,
    });
    await collect(
      client.search.streamSearchContent({ query: "apple", demoSlug: "demo" }),
    );
    await collect(client.search.streamSearchContent({ query: "apple" }));
    expect(streamCalls.map((call) => call.options.skipJwtCheck)).toEqual([
      true,
      false,
    ]);
  });

  it("sends the saved coverage ranking setting unless the request has its own", async () => {
    const { client, streamCalls } = await createSearchBackgroundHarness({
      user: null,
      coverageRanking: async () => true,
    });
    await collect(client.search.streamSearchContent({ query: "apple" }));
    await collect(
      client.search.streamSearchContent({
        query: "apple",
        enableExperimentalCoverageRanking: false,
      }),
    );
    expect(
      streamCalls.map((call) => call.input?.enableExperimentalCoverageRanking),
    ).toEqual([true, false]);
  });

  it.each([
    ["hybrid", "pageInteractions.hybridSearch"],
    ["lexical", "pageInteractions.lexicalSearch"],
  ] as const)(
    "reads a tag-only %s search directly from the database",
    async (searchMode, storageMethod) => {
      const { client, storageCalls, streamCalls } =
        await createSearchBackgroundHarness({
          storage: {
            "pageInteractions.getTagIdsByName": [{ id: TAG_ID, name: "talks" }],
            [storageMethod]: {
              results: [first],
              extraEntities: [],
              chunkMatches: [],
              nextLibraryBrowseCursor: "next",
            },
          },
        });
      const events = await collect(
        client.search.streamSearchContent({
          tag: "talks",
          publicToken: "shared",
          searchMode,
          includeNotes: true,
          libraryBrowseCursor: "cursor",
          limit: 10,
        }),
      );
      expect(streamCalls).toEqual([]);
      expect(storageCalls[0]).toEqual({
        name: "pageInteractions.getTagIdsByName",
        args: [USER.uid, ["talks"]],
      });
      expect(storageCalls).toHaveLength(2);
      expect(storageCalls[1]).toMatchObject({
        name: storageMethod,
        args: [
          { limit: 10, filters: { tag_ids: [TAG_ID] } },
          {
            user_id: USER.uid,
            includeExtraEntities: false,
            includeNotes: true,
            libraryBrowseCursor: "cursor",
          },
        ],
      });
      expect(events.map((event) => event.type)).toEqual([
        "results",
        "complete",
      ]);
      expect(events[0]).toMatchObject({
        results: [{ id: first.id }],
        meta: { returnedCount: 1, nextLibraryBrowseCursor: "next" },
      });
    },
  );

  it.each([
    { query: "apple #talks", searchMode: "hybrid" as const },
    { query: "#talks", searchMode: "hybrid" as const },
    { query: "apple #talks" },
    { query: "apple #talks", searchMode: "lexical" as const },
  ])(
    "streams $query ($searchMode) without client tag lookup or waiting on account lookup",
    async (params) => {
      const accountLookup = Promise.withResolvers<{ uid: string } | null>();
      let isInitialized = false;
      let accountCalls = 0;
      const { client, streamCalls, storageCalls } =
        await createSearchBackgroundHarness({
          getCurrentUser: () => {
            if (!isInitialized) {
              isInitialized = true;
              return Promise.resolve(USER);
            }
            accountCalls += 1;
            return accountLookup.promise;
          },
          storage: {
            "pageInteractions.getTagIdsByName": () => [],
          },
          stream: fromEvents([resultsEvent()]),
        });

      const events = await collect(client.search.streamSearchContent(params));

      expect(storageCalls).toEqual([]);
      expect(accountCalls).toBe(0);
      expect(streamCalls).toHaveLength(1);
      expect(streamCalls[0].name).toBe("stream-search");
      expect(streamCalls[0].input).toMatchObject({
        query: params.query,
        searchMode: params.searchMode,
      });
      expect(events).toHaveLength(1);
    },
  );

  it("opens stream-search before resolving the account and hydrates streamed tags once", async () => {
    const accountLookup = Promise.withResolvers<{ uid: string } | null>();
    const accountLookupStarted = Promise.withResolvers<void>();
    let isInitialized = false;
    let accountCalls = 0;
    const { client, streamCalls, storageCalls } =
      await createSearchBackgroundHarness({
        getCurrentUser: () => {
          if (!isInitialized) {
            isInitialized = true;
            return Promise.resolve(USER);
          }
          accountCalls += 1;
          accountLookupStarted.resolve();
          return accountLookup.promise;
        },
        stream: fromEvents([
          resultsEvent({ referencedTags: [compactTag] }),
          { type: "browse_tags", tags: [compactTag] },
        ]),
      });

    const eventsPromise = collect(
      client.search.streamSearchContent({
        query: "apple #talks",
        searchMode: "hybrid",
      }),
    );

    await accountLookupStarted.promise;
    // stream-search must already have been opened before the account lookup finishes.
    expect(streamCalls).toHaveLength(1);
    expect(streamCalls[0].name).toBe("stream-search");
    expect(storageCalls).toEqual([]);

    accountLookup.resolve(USER);
    const [results, tags] = await eventsPromise;

    expect(accountCalls).toBe(1);
    expect(results).toMatchObject({
      type: "results",
      referencedTags: [{ id: TAG_ID, name: "talks", user_id: USER.uid }],
    });
    expect(tags).toMatchObject({
      type: "browse_tags",
      tags: [{ id: TAG_ID, name: "talks", user_id: USER.uid }],
    });
  });

  it("skips account lookup when streamed tags already carry an owner", async () => {
    let isInitialized = false;
    let accountCalls = 0;
    const ownedTag = { id: TAG_ID, name: "talks", user_id: "owner-1" } as never;
    const { client, streamCalls } = await createSearchBackgroundHarness({
      getCurrentUser: () => {
        if (!isInitialized) {
          isInitialized = true;
          return Promise.resolve(USER);
        }
        accountCalls += 1;
        return Promise.resolve(USER);
      },
      stream: fromEvents([
        resultsEvent({ referencedTags: [ownedTag] }),
        { type: "browse_tags", tags: [ownedTag] },
      ]),
    });

    const [results, tags] = await collect(
      client.search.streamSearchContent({
        query: "apple",
        searchMode: "hybrid",
      }),
    );

    expect(streamCalls).toHaveLength(1);
    expect(accountCalls).toBe(0);
    expect(results).toMatchObject({
      type: "results",
      referencedTags: [{ id: TAG_ID, name: "talks", user_id: "owner-1" }],
    });
    expect(tags).toMatchObject({
      type: "browse_tags",
      tags: [{ id: TAG_ID, name: "talks", user_id: "owner-1" }],
    });
  });

  it("skips client tag lookup for backend-only view and keyword filters", async () => {
    const { client, streamCalls, storageCalls } =
      await createSearchBackgroundHarness({
        storage: {
          "pageInteractions.getTagIdsByName": () => [
            { id: TAG_ID, name: "talks" },
          ],
        },
        stream: fromEvents([resultsEvent()]),
      });

    await collect(
      client.search.streamSearchContent({
        tag: "talks",
        publicToken: "shared",
        viewIds: ["view-1"],
      }),
    );
    await collect(
      client.search.streamSearchContent({
        tag: "talks",
        publicToken: "shared",
        scopeExpression: { type: "query", text: "baking" },
      }),
    );

    expect(storageCalls).toEqual([]);
    expect(streamCalls.map((call) => call.name)).toEqual([
      "stream-search",
      "stream-search",
    ]);
  });

  it("skips coverage ranking, account lookup, and tag lookup for private library browse", async () => {
    let isInitialized = false;
    let accountCalls = 0;
    let coverageRankingCalls = 0;
    const { client, streamCalls, storageCalls } =
      await createSearchBackgroundHarness({
        getCurrentUser: () => {
          if (!isInitialized) {
            isInitialized = true;
            return Promise.resolve(USER);
          }
          accountCalls += 1;
          return Promise.resolve(USER);
        },
        coverageRanking: async () => {
          coverageRankingCalls += 1;
          return true;
        },
        stream: fromEvents([resultsEvent()]),
      });

    await collect(client.search.streamSearchContent({ tag: "talks" }));

    expect(storageCalls).toEqual([]);
    expect(accountCalls).toBe(0);
    expect(coverageRankingCalls).toBe(0);
    expect(streamCalls).toHaveLength(1);
    expect(streamCalls[0].input).toMatchObject({
      streamLibraryBrowse: true,
      tag: "talks",
    });
  });

  it("sends no stream-search request when the caller aborts while reading coverage ranking", async () => {
    const coverageRead = Promise.withResolvers<boolean>();
    const coverageReadStarted = Promise.withResolvers<void>();
    const { client, streamCalls, storageCalls } =
      await createSearchBackgroundHarness({
        coverageRanking: () => {
          coverageReadStarted.resolve();
          return coverageRead.promise;
        },
      });
    const caller = new AbortController();
    const events = collect(
      client.search({ signal: caller.signal }).streamSearchContent({
        query: "apple",
        searchMode: "hybrid",
      }),
    );

    await coverageReadStarted.promise;
    caller.abort();
    coverageRead.resolve(true);

    expect(await events).toEqual([]);
    await new Promise((resolve) => setTimeout(resolve));
    expect(streamCalls).toEqual([]);
    expect(storageCalls).toEqual([]);
  });

  it("stops hydrating streamed tags when the caller aborts during lazy account lookup", async () => {
    const accountLookup = Promise.withResolvers<{ uid: string } | null>();
    const accountLookupStarted = Promise.withResolvers<void>();
    let isInitialized = false;
    const { client, streamCalls } = await createSearchBackgroundHarness({
      getCurrentUser: () => {
        if (!isInitialized) {
          isInitialized = true;
          return Promise.resolve(USER);
        }
        accountLookupStarted.resolve();
        return accountLookup.promise;
      },
      stream: fromEvents([resultsEvent({ referencedTags: [compactTag] })]),
    });
    const caller = new AbortController();
    const stream = client
      .search({ signal: caller.signal })
      .streamSearchContent({ query: "apple", searchMode: "hybrid" });
    const nextEvent = stream.next();

    await accountLookupStarted.promise;
    expect(streamCalls).toHaveLength(1);
    caller.abort();
    accountLookup.resolve(USER);

    await expect(nextEvent).rejects.toBe(caller.signal.reason);
  });

  it("reuses the anonymous account check when an empty non-private search falls back to stream-search", async () => {
    let isInitialized = false;
    let accountCalls = 0;
    const { client, streamCalls, storageCalls } =
      await createSearchBackgroundHarness({
        getCurrentUser: () => {
          if (!isInitialized) {
            isInitialized = true;
            return Promise.resolve(null);
          }
          accountCalls += 1;
          return Promise.resolve(null);
        },
        stream: fromEvents([resultsEvent({ referencedTags: [compactTag] })]),
      });

    const [results] = await collect(
      client.search.streamSearchContent({
        tag: "talks",
        publicToken: "shared",
        searchMode: "hybrid",
      }),
    );

    expect(storageCalls).toEqual([]);
    expect(streamCalls).toHaveLength(1);
    expect(accountCalls).toBe(1);
    expect(results).toMatchObject({
      type: "results",
      referencedTags: [{ id: TAG_ID, name: "talks", user_id: undefined }],
    });
  });
});
