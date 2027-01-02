import { Effect } from "effect";
import { describe, expect, test } from "vitest";
import {
  mapPublicWebContentIdDeterministic,
  mapSelectorLibraryIdDeterministic,
  mapSharedSegmentContentIdDeterministic,
  mapUserOwnedContentIdDeterministic,
} from "@app/common/features/core/utils/content/content-id-policy";
import { getContentIdForUrl } from "@app/common/features/core/utils/content/content-entity-utils";
import { saveContentEntity } from "./save-content-entity-logic";
import type { createTestSaveContentBackend } from "./test-save-content-backend";
import { useSaveContentDatabase } from "./test-save-content-database";

const content = useSaveContentDatabase();
const PAGE_URL = "https://en.wikipedia.org/wiki/Sourdough";
const pageKey = getContentIdForUrl(PAGE_URL);
/** The ID of the copy of the page that all users share. */
const sharedPageId = await mapPublicWebContentIdDeterministic({
  externalId: pageKey,
});
const selectorId = "6c1d2e3f-4051-4b62-9c73-8d9e0f1a2b3c";
const page = { type: "web", url: PAGE_URL };
/** The server cannot fetch the page, so the save keeps the copy of the browser. */
const pageFromBrowser = {
  ...page,
  html: `<article><p>${"Feed the starter twice a day. ".repeat(20)}</p></article>`,
};
const refusedPage = {
  "services.pageInteractions.fetchPublicUrlResponse": async () => ({
    response: new Response(null, { status: 403 }),
    bytes: new Uint8Array(),
  }),
};
const addSharedPage = (inLibrary = false) =>
  content.addContent({
    id: sharedPageId,
    type: "web",
    externalId: pageKey,
    metadata: { url: PAGE_URL, public_web_scope: "shared-public-web" },
    inLibrary,
  });
const save = (
  backend: ReturnType<typeof createTestSaveContentBackend>,
  payload: object,
) => saveContentEntity(payload as never, backend.deps);

describe("the rows that a save writes", () => {
  test("needs a user, except for shared content that is not billed", async () => {
    const backend = content.createBackend({ userId: null });

    await expect(save(backend, { data: page })).rejects.toThrow(
      "Authentication required",
    );
    await expect(
      save(backend, { data: page, skipUserLibrary: true }),
    ).rejects.toThrow("Authentication required");
    expect(await content.readContent()).toEqual([]);
    await save(backend, {
      data: page,
      skipUserLibrary: true,
      skipBilling: true,
    });

    expect(await content.readContent()).toMatchObject([
      { id: sharedPageId, user_id: null },
    ]);
    expect(
      await content.query(
        "select id from public.user_content_entities where content_id = $1",
        [sharedPageId],
      ),
    ).toEqual([]);
  });

  test("does not charge or check credits for content in the library", async () => {
    const backend = content.createBackend({
      respond: {
        "workflow.saveBilling.resolveLibrarySaveChargeMicros": () =>
          Effect.succeed({ chargeMicros: 500 }),
      },
    });

    await addSharedPage(true);

    await save(backend, { data: page });

    expect(
      backend.inputsOf("workflow.saveBilling.assertCanStartSaveStep"),
    ).toEqual([]);
    expect(await content.readLibrary()).toMatchObject([
      { content_id: sharedPageId },
    ]);
  });

  test("gives a personal page copy its own ID and owner", async () => {
    const backend = content.createBackend({ respond: refusedPage });
    const personalId = await mapUserOwnedContentIdDeterministic({
      userId: content.userId,
      type: "web",
      externalId: pageKey,
    });

    const { entity } = await save(backend, { data: pageFromBrowser });

    expect(entity).toMatchObject({ contentEntityId: personalId });
    expect(await content.readContent()).toMatchObject([
      { id: personalId, type: "web", user_id: content.userId },
    ]);
    expect(await content.readFiles()).toEqual([
      {
        path: expect.stringContaining(`${personalId}/html/`),
        text: pageFromBrowser.html,
      },
    ]);
  });

  test("saves a chat that was stored twice to the entry in the library", async () => {
    const url = "https://chatgpt.com/c/5b0c1d2e-3f40-4a51-8b62-7c8d9e0f1a2b";
    const stored = {
      type: "chatgpt",
      externalId: getContentIdForUrl(url),
      owner: content.userId,
      metadata: { url, title: "Old" },
    };
    const other = await content.addContent(stored);
    const inLibrary = await content.addContent({ ...stored, inLibrary: true });

    await save(content.createBackend(), {
      data: { type: "chatgpt", url, title: "New" },
    });

    const rows = await content.readContent();
    expect(rows.map(({ id, metadata }) => [id, metadata.title])).toEqual([
      [other, "Old"],
      [inLibrary, "New"],
    ]);
    expect(await content.readLibrary()).toMatchObject([
      { content_id: inLibrary },
    ]);
  });

  test("stops when another user owns the personal page copy", async () => {
    const backend = content.createBackend({ respond: refusedPage });
    const owner = await content.createUser();
    await content.addContent({
      id: await mapUserOwnedContentIdDeterministic({
        userId: content.userId,
        type: "web",
        externalId: pageKey,
      }),
      type: "web",
      externalId: pageKey,
      owner,
      metadata: { public_web_scope: "user-scoped-web" },
    });

    await expect(save(backend, { data: pageFromBrowser })).rejects.toThrow(
      "This item cannot be saved to your account.",
    );
    expect(await content.readContent()).toMatchObject([{ user_id: owner }]);
    expect(await content.readLibrary()).toEqual([]);
  });

  test("saves a book under the ID of a known alias", async () => {
    const bookId = await content.addContent({ type: "book" });
    const isbn = "9780142437247";
    await content.query(
      `insert into public.book_identity_aliases
         (alias_key, book_content_id, alias_source)
       values ($1, $2, 'google_books')`,
      [`isbn:${isbn}`, bookId],
    );

    const { entity } = await save(content.createBackend(), {
      data: { type: "book", title: "Moby Dick", isbn_13: [isbn] },
    });

    expect(entity).toMatchObject({ contentEntityId: bookId });
    expect(await content.readContent()).toMatchObject([
      { id: bookId, metadata: { title: "Moby Dick" } },
    ]);
    expect(await content.readLibrary()).toMatchObject([{ content_id: bookId }]);
    expect(
      await content.query(
        "select content_id as book_content_id, alias_source from public.content_identity_aliases",
      ),
    ).toEqual([{ book_content_id: bookId, alias_source: "isbn" }]);
  });

  test("finds the ID of a TikTok short link and refuses other links", async () => {
    const backend = content.createBackend({
      respond: {
        "services.pageInteractions.fetchRedirectResponse": async () => ({
          url: "https://www.tiktok.com/@scout2015/video/6718335390845095173",
        }),
        "tiktok.getTiktokVideoCoreData": async () => ({
          type: "tiktok",
          external_id: "6718335390845095173",
        }),
      },
    });
    const video = (original_url: string) => ({
      data: { type: "tiktok", media: [{ type: "video", original_url }] },
    });

    await save(backend, video("https://vm.tiktok.com/ZMabc/"));
    await expect(save(backend, video("https://example.com/v"))).rejects.toThrow(
      "Only TikTok video URLs are supported",
    );

    expect(
      backend
        .inputsOf("tiktok.getTiktokVideoCoreData")
        .map((input) => input[0]),
    ).toEqual(["6718335390845095173"]);
    // The provider falls back to this address, so it must name the video.
    expect(
      backend.inputsOf("tiktok.getTiktokVideoCoreData")[0]![1],
    ).toMatchObject({
      existingEntity: {
        media: [
          {
            original_url:
              "https://www.tiktok.com/@scout2015/video/6718335390845095173",
          },
        ],
      },
    });
    expect(await content.readContent()).toMatchObject([
      { type: "tiktok", external_id: "6718335390845095173" },
    ]);
  });

  test("gives a transcript segment the same ID for each user", async () => {
    const segment = {
      type: "selector",
      selector_type: "text_chunk",
      external_id: "sourdough",
      position: 3,
      quote: "Sourdough is a type of bread",
    };
    const contentEntityId = await mapSharedSegmentContentIdDeterministic({
      externalId: "sourdough",
      fieldKey: "pageChunk",
      index: 3,
      text: segment.quote,
    });
    const backend = content.createBackend();

    await save(backend, { data: segment });
    await expect(
      save(backend, { data: { ...segment, id: selectorId } }),
    ).rejects.toThrow("Selector content ID mismatch");

    expect(await content.readContent()).toMatchObject([
      { id: contentEntityId, external_id: "sourdough" },
    ]);
    expect(await content.readLibrary()).toEqual([
      {
        id: await mapSelectorLibraryIdDeterministic({
          userId: content.userId,
          sharedContentId: contentEntityId,
        }),
        content_id: contentEntityId,
      },
    ]);
  });

  test("stores an internal selector without an owner and links it to its page", async () => {
    const backend = content.createBackend({ userId: null });
    const addPage = () => content.addContent({ type: "web" });
    const [earlierPage, currentPage] = [await addPage(), await addPage()];
    const internal = { skipUserLibrary: true, skipBilling: true };
    const data = {
      type: "selector",
      selector_type: "summary",
      external_id: "sourdough",
      id: selectorId,
    };

    for (const target_id of [earlierPage, currentPage]) {
      await save(backend, { data: { ...data, target_id }, ...internal });
    }

    const [selector] = (await content.readContent()).filter(
      ({ type }) => type === "selector",
    );
    expect(selector).toMatchObject({ id: selectorId, user_id: null });
    expect(
      await content.query(
        `select source_id, target_id, relationship_type
           from public.content_entities_relationships`,
      ),
    ).toEqual([
      {
        source_id: selectorId,
        target_id: currentPage,
        relationship_type: "chunks",
      },
    ]);
  });

  test("adds only the missing publish date to a stored page", async () => {
    const backend = content.createBackend();
    await addSharedPage(true);
    const [before] = await content.readContent();

    await save(backend, {
      data: { ...page, title: "Sourdough", published_at: 1_076_000_000_000 },
    });

    expect(await content.readContent()).toEqual([
      {
        ...before,
        metadata: { ...before.metadata, published_at: 1_076_000_000_000 },
      },
    ]);
  });
});
