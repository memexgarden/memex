import { expect, test } from "vitest";
import { useSaveContentDatabase } from "../../page-interactions/logic/test-save-content-database";
import { enrichBookContent } from "./enrich-book-content";

const content = useSaveContentDatabase();
const KINDLE_ID = "kindle:amazon.com:B00EXAMPLE";
const ISBN_13 = "9780140390445";
const OTHER_ISBN_13 = "9780142437247";

/** Enriches a Kindle book for which the catalog finds these ISBNs. */
async function enrich(bookId: string, isbns: string[]) {
  const { deps } = content.createBackend();
  return enrichBookContent({ entity_id: bookId }, {
    ...deps,
    bookEnrichmentWorkflow: { enrichBook: async () => ({ isbn_13: isbns }) },
  } as never);
}

const addBook = async (externalId: string, alias = externalId) => {
  const id = await content.addContent({ type: "book", externalId });
  await content.query(
    `insert into public.content_identity_aliases (alias_key, content_id, alias_source)
     values ($1, $2, 'import')`,
    [alias, id],
  );
  return id;
};

const aliases = () =>
  content.query(
    "select alias_key, content_id from public.content_identity_aliases order by alias_key",
  );

test("a Kindle book that is stored by its ISBN already gives its ID to that book", async () => {
  const stored = await addBook(`isbn:${ISBN_13}`);
  const kindle = await addBook(KINDLE_ID);

  const { entity } = await enrich(kindle, [ISBN_13, OTHER_ISBN_13]);

  expect(entity).toMatchObject({ id: stored });
  expect(await aliases()).toEqual([
    { alias_key: `isbn:${ISBN_13}`, content_id: stored },
    { alias_key: `isbn:${OTHER_ISBN_13}`, content_id: stored },
    { alias_key: KINDLE_ID, content_id: stored },
  ]);
});

test("an ISBN of another stored book stays there, and the other IDs are kept", async () => {
  const other = await addBook(`isbn:${OTHER_ISBN_13}`);
  const kindle = await addBook(KINDLE_ID);

  await enrich(kindle, [ISBN_13, OTHER_ISBN_13]);

  expect(await aliases()).toEqual([
    { alias_key: `isbn:${ISBN_13}`, content_id: kindle },
    { alias_key: `isbn:${OTHER_ISBN_13}`, content_id: other },
    { alias_key: KINDLE_ID, content_id: kindle },
  ]);
});

test("an older server that merges a Kindle book during the release moves its ID too", async () => {
  const stored = await content.addContent({
    type: "book",
    externalId: `isbn:${ISBN_13}`,
  });
  const kindle = await content.addContent({
    type: "book",
    externalId: KINDLE_ID,
    metadata: { superseded_by_content_id: stored },
  });
  await content.query(
    `insert into public.book_identity_aliases (alias_key, book_content_id, alias_source)
     values ($1, $2, 'kindle')`,
    [KINDLE_ID, kindle],
  );

  await content.query(
    "update public.book_identity_aliases set book_content_id = $2 where alias_key = $1",
    [KINDLE_ID, stored],
  );

  expect(await aliases()).toEqual([
    { alias_key: KINDLE_ID, content_id: stored },
  ]);
});
