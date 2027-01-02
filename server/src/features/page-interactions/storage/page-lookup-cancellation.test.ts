import { createClient } from "@supabase/supabase-js";
import { Cause, Effect, Exit } from "effect";
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  onTestFinished,
} from "vitest";
import type { CommonDatabase } from "@app/common/features/core/database/database-client-types";
import { withMemexApiRequests } from "@app/common/features/core/utils/instance/api-client-fetch";
import { PageInteractionsStorage } from "@app/common/features/page-interactions/storage/page-interactions-storage";
import {
  createTestBackend,
  type TestBackend,
  type TestUser,
} from "../../core/tests/api";
import { failRequests } from "../../core/tests/failing-request";

const PAGES = "content_entities";
const LIBRARY = "user_content_entities";
const TAGS = "get_accessible_content_entity_tags";
const ENTITIES = "get_content_entities";

let backend: TestBackend;
let user: TestUser;
const externalId = `https://example.com/${crypto.randomUUID()}`;
let pageId: string;
let libraryId: string;

beforeAll(async () => {
  backend = await createTestBackend();
  user = await backend.createUser();
  const pages = await backend.db.query<{ id: string }>(
    "insert into public.content_entities (user_id, type, external_id, metadata) values ($1, 'web', $2, jsonb_build_object('url', $2::text)) returning id",
    [user.id, externalId],
  );
  pageId = pages.rows[0]!.id;
  const library = await backend.db.query<{ id: string }>(
    "insert into public.user_content_entities (user_id, content_id) values ($1, $2) returning id",
    [user.id, pageId],
  );
  libraryId = library.rows[0]!.id;
}, 60_000);
afterAll(() => backend?.close());

/** Real reads of the account. The answer of read `number` to `path` waits. */
function openPages(
  held?: { path: string; number: number },
  send: typeof fetch = fetch,
) {
  const reads: string[] = [];
  const reached = Promise.withResolvers<AbortSignal | null | undefined>();
  const release = Promise.withResolvers<void>();
  onTestFinished(() => release.resolve());
  const request = withMemexApiRequests(send, [backend.stack.baseUrl]);
  const storage = createClient<CommonDatabase>(
    backend.stack.baseUrl,
    backend.stack.publishableKey,
    {
      accessToken: async () => user.accessToken,
      global: {
        fetch: async (input, init) => {
          const path = new URL(String(input)).pathname.split("/").at(-1)!;
          reads.push(path);
          const number = reads.filter((read) => read === path).length;
          if (path !== held?.path || number !== held.number) {
            return request(input, init);
          }
          // Hold a real response after the driver has lost the ability to cancel it.
          const response = await request(input, { ...init, signal: null });
          reached.resolve(init?.signal);
          await release.promise;
          return response;
        },
      },
    },
  );
  return {
    pages: new PageInteractionsStorage({ storage }),
    reads,
    reached: reached.promise,
    release: release.resolve,
  };
}

async function expectStop(
  held: { path: string; number: number },
  read: (pages: PageInteractionsStorage) => Effect.Effect<unknown>,
) {
  const { pages, reads, reached, release } = openPages(held);
  const owner = new AbortController();
  const result = Effect.runPromiseExit(read(pages), { signal: owner.signal });
  const driver = await reached;
  const sent = reads.length;
  owner.abort();
  const exit = await result;
  release();
  await new Promise((resolve) => setTimeout(resolve, 20));

  expect(Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)).toBe(
    true,
  );
  expect(driver?.aborted).toBe(true);
  expect(reads).toHaveLength(sent);
}

describe("saved page lookup by external ID", () => {
  const read = (id: string) => (pages: PageInteractionsStorage) =>
    pages.findContentInUserLibraryByExternalIdEffect(id, { user_id: user.id });

  it("returns the saved page", async () => {
    const { pages } = openPages();

    await expect(
      pages.findContentInUserLibraryByExternalId(externalId, {
        user_id: user.id,
      }),
    ).resolves.toMatchObject({ id: pageId, external_id: externalId });
  });

  it.each([
    { name: "page candidates", path: PAGES, number: 1 },
    { name: "first library row", path: LIBRARY, number: 1 },
    { name: "second library row", path: LIBRARY, number: 2 },
    { name: "tags", path: TAGS, number: 1 },
  ])("stops during the read of the $name", (held) =>
    expectStop(held, read(externalId)),
  );

  it("stops during the alias lookup of an unknown page", () =>
    expectStop({ path: PAGES, number: 2 }, read("https://example.com/none")));

  it.each([PAGES, LIBRARY, TAGS])(
    "fails when %s cannot be read",
    async (path) => {
      const { pages } = openPages(
        undefined,
        failRequests(({ url }) => new URL(url).pathname.endsWith(`/${path}`)),
      );

      await expect(
        pages.findContentInUserLibraryByExternalId(externalId, {
          user_id: user.id,
        }),
      ).rejects.toMatchObject({ message: "The database is down" });
    },
  );
});

describe("stored content lookup by external ID", () => {
  it("returns stored content, and null for unknown content", async () => {
    const { pages } = openPages();

    await expect(
      pages.getContentEntityByExternalId(externalId, user.id),
    ).resolves.toMatchObject({ id: pageId, external_id: externalId });
    await expect(
      pages.getContentEntityByExternalId("https://example.com/none", user.id),
    ).resolves.toBeNull();
  });

  it("fails when the row of stored content cannot be read", async () => {
    const { pages, reads } = openPages(
      undefined,
      failRequests(({ url }) => new URL(url).searchParams.has("id")),
    );

    await expect(
      pages.getContentEntityByExternalId(externalId, user.id),
    ).rejects.toMatchObject({ message: "The database is down" });
    expect(reads).toEqual([PAGES, PAGES]);
  });
});

describe("page lookup by normalized URL", () => {
  const read = (pages: PageInteractionsStorage) =>
    pages.getPageInfoEffect(externalId, { user_id: user.id });

  it("keeps the Promise lookup for a saved page and a missing page", async () => {
    const { pages } = openPages();
    const options = { user_id: user.id };
    await expect(pages.getPageInfo(externalId, options)).resolves.toMatchObject(
      {
        id: pageId,
      },
    );
    await expect(
      pages.getPageInfo("https://example.com/none", options),
    ).resolves.toBeNull();
  });

  it("returns the page", async () => {
    await expect(
      Effect.runPromise(read(openPages().pages)),
    ).resolves.toMatchObject({ id: pageId, external_id: externalId });
  });

  it.each([
    { name: "lookup", path: PAGES, number: 1 },
    { name: "page read", path: ENTITIES, number: 1 },
    { name: "tag read", path: TAGS, number: 1 },
  ])("stops during the $name", (held) => expectStop(held, read));
});

describe("library entry lookup", () => {
  it("returns the library entry of a page", async () => {
    await expect(
      openPages().pages.findLibraryEntryId(pageId, user.id),
    ).resolves.toBe(libraryId);
  });

  it("still hides a refused lookup, and the raw lookup keeps its error", async () => {
    const { pages, reads } = openPages();

    await expect(
      pages.findLibraryEntryId(pageId, user.email),
    ).resolves.toBeUndefined();
    expect(reads).toEqual([LIBRARY]);
    await expect(
      pages.lookupUserLibraryRowByAnyId({
        userId: user.email,
        idOrContentId: pageId,
      }),
    ).rejects.toMatchObject({ code: "22P02" });
  });
});
