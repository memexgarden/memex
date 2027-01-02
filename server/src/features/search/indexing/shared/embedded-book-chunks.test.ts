/** The passages of a book, and which of them get a paid embedding. */
import { afterAll, beforeAll, expect, it } from "vitest";
import { pointBackendCodeAtNamespace } from "../../../auto-tagging/testing/test-ai-prompt-rules";
import bookCapture from "../../../books/services/testing/fixtures/isbn-designing-data-intensive-applications.json";
import { createTestBackend, type TestBackend } from "../../../core/tests/api";
import { runBoundaryEffect } from "../../../core/utils/boundary-effect";
import { indexContentEffect } from "../../handlers/index-content";
import { createTestContent } from "../../logic/test-indexed-content";

const { title, authors, description, publisher, industryIdentifiers } =
  bookCapture.items[0]!.volumeInfo;

let backend: TestBackend;

beforeAll(async () => {
  backend = await createTestBackend();
  pointBackendCodeAtNamespace(backend);
});

afterAll(() => backend.close());

it.each(["book", "audiobook"])(
  "embeds only the title and the description of a %s",
  async (type) => {
    const book = await createTestContent(backend, type, {
      title,
      authors,
      description,
      publisher,
      // Amazon uses the ISBN-10 of a printed book as its ASIN.
      kindle: { asin: industryIdentifiers[0]!.identifier },
    });
    const { deps, embedded } = book.startProcess();

    await runBoundaryEffect(
      indexContentEffect({ content_entity_id: book.contentId }, deps),
    );

    const { rows } = await backend.db.query(
      `select metadata->>'chunk_role' as role, model_version is not null as embedded
       from public.content_search_chunks
       where content_entity_id = $1 order by ordinal`,
      [book.contentId],
    );
    expect(rows).toEqual([
      { role: "title", embedded: true },
      { role: "description", embedded: true },
      { role: "metadata", embedded: false },
      { role: "kindle", embedded: false },
    ]);
    expect(embedded).toHaveLength(2);
  },
  60_000,
);
