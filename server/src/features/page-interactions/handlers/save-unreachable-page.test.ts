/** A page that nobody can fetch is saved with what the save knows about it. */
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createTestBackend, type TestUser } from "../../core/tests/api";
import {
  NOTE_TEXT,
  PAGE_HTML,
  SITE_HTML,
  TIMEOUT_MS,
  TITLE,
  setupStoredPageSaves,
} from "./test-stored-page-saves";

const CREATED_AT = Date.UTC(2021, 4, 6);

async function setUp() {
  const backend = await createTestBackend();
  const test = await setupStoredPageSaves(backend);
  const user = await test.newUser();
  /** The pages in the library, with their tags. */
  const pages = async (owner: TestUser = user) =>
    (
      await backend.db.query<{
        id: string;
        metadata: Record<string, unknown>;
        owner: string | null;
        created_at: Date;
        tags: string[];
      }>(
        `select content.id, content.metadata, content.user_id as owner,
                entry.created_at,
                array(select tag.name
                        from public.user_content_entity_tags link
                        join public.user_tags tag on tag.id = link.tag_id
                       where link.content_entity_id = content.id
                         and tag.user_id = $1
                       order by tag.name) as tags
           from public.user_content_entities entry
           join public.content_entities content on content.id = entry.content_id
          where entry.user_id = $1 and content.type = 'web'`,
        [owner.id],
      )
    ).rows;
  const requests = async () =>
    (
      await backend.db.query(
        `select fetch_status, fetch_error, enrichment_status, result_payload
           from public.content_processing_requests
          where user_id = $1 and source = 'save-content-entity'
          order by created_at`,
        [user.id],
      )
    ).rows;
  return { ...test, backend, user, pages, requests };
}

describe("a page that does not exist", () => {
  it(
    "is saved with the title, the date and the tags of a save by address",
    async () => {
      const { web, saveUrl, user, url, pages, requests, credits } =
        await setUp();
      web.site = "missing";
      const before = await credits(user);

      await saveUrl(
        user,
        { tags: ["art"] },
        { title: TITLE, description: "An art style", created_at: CREATED_AT },
      );

      const saved = await pages();
      expect(saved).toEqual([
        expect.objectContaining({
          owner: user.id,
          tags: ["art"],
          metadata: expect.objectContaining({
            url,
            title: TITLE,
            description: "An art style",
            public_web_scope: "user-scoped-web",
          }),
        }),
      ]);
      expect(saved[0]!.created_at.getTime()).toBe(CREATED_AT);
      expect(saved[0]!.metadata).not.toHaveProperty("html_ref");
      expect(await requests()).toMatchObject([
        {
          fetch_status: "completed",
          fetch_error: null,
          result_payload: {
            webRetrieval: {
              winner: "metadata_only",
              originStatus: 404,
              fetchError: "Web fetch failed with status 404",
            },
          },
        },
      ]);
      expect(await credits(user)).toBeLessThan(before);
    },
    TIMEOUT_MS,
  );

  it.each(["saveUrl", "savePage"] as const)(
    "stays private when it is a Substack post (%s)",
    async (save) => {
      const { web, saveUrl, savePage, user, pages } = await setUp();
      const url = `https://example.substack.com/p/${randomUUID()}`;
      web.site = "missing";

      const data = { url, title: TITLE };
      await (save === "saveUrl"
        ? saveUrl(user, {}, data)
        : savePage(user, data));
      const saved = await pages();

      expect(saved).toMatchObject([
        {
          owner: user.id,
          metadata: { url, title: TITLE, public_web_scope: "user-scoped-web" },
        },
      ]);
      expect(JSON.stringify(saved)).not.toContain("Web fetch failed");
    },
    TIMEOUT_MS,
  );

  it(
    "gets its address as the title when the save has none",
    async () => {
      const { web, saveUrl, savePage, newUser, user, url, pages } =
        await setUp();
      web.site = "missing";
      const other = await newUser();

      await saveUrl(user);
      await savePage(other);

      for (const owner of [user, other]) {
        expect(await pages(owner)).toMatchObject([
          { owner: owner.id, metadata: { url, title: url } },
        ]);
      }
    },
    TIMEOUT_MS,
  );

  it(
    "takes the note of a person",
    async () => {
      const { web, savePage, saveNote, pagesOfNote, user, pages } =
        await setUp();
      web.site = "missing";
      const { entity } = await savePage(user, { title: TITLE });

      const note = await saveNote(user, entity.id);

      expect(await pagesOfNote(note.entity.id)).toEqual([entity.id]);
      expect(await pages()).toHaveLength(1);
    },
    TIMEOUT_MS,
  );
});

describe("a later save of a page without content", () => {
  it.each([
    ["by address", "saveUrl"],
    ["with its data", "savePage"],
  ] as const)(
    "%s fills in the item, also when another person has the shared page",
    async (_, save) => {
      const test = await setUp();
      const { web, user, pages, saveUrl, saveNote, pagesOfNote } = test;
      await test.savePage(await test.newUser());
      web.site = "forbidden";
      await saveUrl(
        user,
        { tags: ["art"] },
        { title: "My page", description: "Mine", created_at: CREATED_AT },
      );
      const [before] = await pages();
      const note = await saveNote(user, before!.id);
      const credits = await test.credits(user);

      web.site = "online";
      await test[save](user);

      const after = await pages();
      expect(after).toEqual([
        {
          ...before,
          metadata: expect.objectContaining({
            title: TITLE,
            description: "Mine",
            html_ref: expect.anything(),
            public_web_scope: "user-scoped-web",
          }),
        },
      ]);
      expect(await pagesOfNote(note.entity.id)).toEqual([before!.id]);
      expect(await test.credits(user)).toBe(credits);

      // The item now has its content, so the next save uses it.
      const again = await test.callsOf(() => test[save](user));
      expect(again.calls).toEqual([0, 0, 0]);
      expect(await pages()).toHaveLength(1);
    },
    TIMEOUT_MS,
  );

  it(
    "is processed after the first save, which can have read the empty page",
    async () => {
      const { web, saveUrl, user, pages, requests, backend } = await setUp();
      web.site = "missing";
      await saveUrl(user, {}, { title: TITLE });
      const [page] = await pages();
      const setIndexing = (status: string, overall: string) =>
        backend.db.query(
          `update public.content_processing_requests
              set indexing_status = $2, overall_status = $3
            where content_entity_id = $1 and source = 'save-content-entity'
              and created_at = (select min(created_at)
                                  from public.content_processing_requests
                                 where content_entity_id = $1)`,
          [page!.id, status, overall],
        );
      await setIndexing("running", "running");
      web.site = "online";

      const filled = saveUrl(user);
      await expect
        .poll(async () => (await pages())[0]!.metadata, { timeout: 30_000 })
        .toHaveProperty("html_ref");
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      expect((await requests()).at(-1)).toMatchObject({
        enrichment_status: "pending",
      });
      await setIndexing("completed", "completed");
      await filled;

      const last = (await requests()).at(-1)!;
      expect(last.enrichment_status).not.toBe("pending");
      expect(last.enrichment_status).not.toBe("skipped");
    },
    TIMEOUT_MS,
  );

  it(
    "keeps the item when the page still cannot be fetched",
    async () => {
      const { web, saveUrl, user, pages } = await setUp();
      web.site = "missing";
      await saveUrl(user, { tags: ["art"] }, { title: TITLE });
      const [before] = await pages();

      await saveUrl(user, { tags: ["history"] });

      expect(await pages()).toEqual([{ ...before, tags: ["art", "history"] }]);
    },
    TIMEOUT_MS,
  );
});

it.each(["saveUrl", "savePage"] as const)(
  "a page keeps its content when it cannot be fetched again (%s)",
  async (save) => {
    const test = await setUp();
    const { web, user, pages } = test;
    // A save does not reuse a copy with so little text, and fetches the page.
    web.html = SITE_HTML.replace(
      /<article>[\s\S]*<\/article>/,
      `<article><h1>${TITLE}</h1></article>`,
    );
    await test.savePage(user);
    const [stored] = await pages();
    web.site = "forbidden";

    const again = await test.callsOf(() =>
      test[save](user, {}, { title: "403 Forbidden" }),
    );

    expect(again.calls[0]).toBe(1);
    expect(stored!.metadata).toHaveProperty("html_ref");
    expect(await pages()).toEqual([stored]);
  },
  TIMEOUT_MS,
);

describe("the save fails", () => {
  it(
    "explains how to enable page checks without saving unverified HTML",
    async () => {
      const { web, saveUrl, user, pages, requests } = await setUp();
      web.site = "unconfigured";

      await expect(saveUrl(user)).rejects.toThrow(
        "Ask a server admin to set up AI search with OpenRouter or Memex credits",
      );

      expect(await pages()).toEqual([]);
      expect(web.scrapes).toBe(0);
      expect(await requests()).toMatchObject([
        {
          fetch_status: "failed",
          fetch_error: expect.stringContaining("OpenRouter"),
          result_payload: { webRetrieval: { originStatus: 200 } },
        },
      ]);
    },
    TIMEOUT_MS,
  );

  it(
    "when an image that the save waits for does not exist",
    async () => {
      const { web, saveUrl, user } = await setUp();
      web.site = "missing";

      await expect(
        saveUrl(
          user,
          { waitForFetch: true },
          { url: "https://example.com/bread.png" },
        ),
      ).rejects.toThrow("status 404");
    },
    TIMEOUT_MS,
  );

  it.each(["saveUrl", "savePage"] as const)(
    "when the server cannot check the page (%s)",
    async (save) => {
      const test = await setUp();
      test.web.site = "unchecked";

      await expect(test[save](test.user)).rejects.toThrow(
        "Page content validation is unavailable",
      );

      expect(await test.pages()).toEqual([]);
      expect(await test.requests()).toMatchObject([{ fetch_status: "failed" }]);
    },
    TIMEOUT_MS,
  );

  it.each([
    ["everybody can read it", { requireSharedWebPage: true }],
    ["it gets a share link", { requirePageContent: true }],
    ["it came with a share", { sharedResourceId: randomUUID() }],
    ["it is not for the library", { skipUserLibrary: true }],
    [
      "the note on it came with a share",
      {
        sharedResourceId: randomUUID(),
        data: { id: randomUUID(), type: "annotation", text: NOTE_TEXT },
        unsavedReferences: [
          {
            clientReferenceId: "page",
            entity: { type: "web", url: "https://example.com/refused" },
          },
        ],
      },
    ],
  ])(
    "when the save needs the page because %s",
    async (_, options) => {
      const { web, saveInternally, user, pages } = await setUp();
      web.site = "forbidden";

      await expect(saveInternally(user, options)).rejects.toThrow("status 403");

      expect(await pages()).toEqual([]);
    },
    TIMEOUT_MS,
  );
});

it(
  "a browser copy fills in the item",
  async () => {
    const { web, savePage, savePersonalPage, user, pages } = await setUp();
    web.site = "missing";
    const { entity } = await savePage(user, { title: TITLE });

    await savePersonalPage(user, PAGE_HTML);

    expect(await pages()).toEqual([
      expect.objectContaining({
        id: entity.id,
        metadata: expect.objectContaining({ html_ref: expect.anything() }),
      }),
    ]);
    // A later refusal does not empty it again.
    const filled = await pages();
    await savePage(user, { title: "403 Forbidden" });
    expect(await pages()).toEqual(filled);
  },
  TIMEOUT_MS,
);
