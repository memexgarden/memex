/** Backend entry: `save-content-entity` that updates a note with text chunks. */
import { randomUUID } from "node:crypto";
import { loadFacebookTomBilyeuPostFixture } from "@app/common/features/testing/utils/facebook-fixtures";
import { expect, it, onTestFinished } from "vitest";
import { createTestBackend } from "../../core/tests/api";

const [FIRST_TEXT, SECOND_TEXT, LATER_TEXT] =
  loadFacebookTomBilyeuPostFixture().expected.text.split("\n\n");

async function createNote() {
  const backend = await createTestBackend();
  onTestFinished(() => backend.close());
  const owner = await backend.createUser();
  const id = randomUUID();
  const save = (
    texts: unknown[],
    options: { relatedContentIds?: string[]; tag_ids?: string[] } = {},
  ) =>
    backend.callFunction("save-content-entity", {
      as: owner,
      body: {
        data: {
          id,
          type: "annotation",
          content: {
            type: "doc",
            content: texts.map((text) => ({
              type: "paragraph",
              content: [{ type: "text", text }],
            })),
          },
          tag_ids: options.tag_ids ?? [],
        },
        relatedContentIds: options.relatedContentIds,
      },
    });
  const readLinks = async (from: string, to: string) => {
    const { rows } = await backend.db.query<{ quote: string | null }>(
      `select e.metadata->>'quote' as quote
       from public.content_entities_relationships r
       join public.content_entities e on e.id = r.${from}
       where r.${to} = $1
         -- The search index links its own chunks, without a parent.
         and not (e.type = 'selector'
           and not e.metadata ? 'parent_content_entity_id')
       order by e.metadata->'index'`,
      [id],
    );
    return rows.map(({ quote }) => quote);
  };
  expect((await save([FIRST_TEXT, SECOND_TEXT])).status).toBe(200);
  return {
    save,
    readChunks: () => readLinks("source_id", "target_id"),
    readReferences: () => readLinks("target_id", "source_id"),
  };
}

it.each([
  ["a reference does not exist", { relatedContentIds: [randomUUID()] }, 403],
  ["the database refuses a tag", { tag_ids: [randomUUID()] }, 500],
])(
  "keeps the text chunks of a note when %s",
  async (_case, options, status) => {
    const note = await createNote();
    expect(await note.readChunks()).toEqual([FIRST_TEXT, SECOND_TEXT]);

    const failed = await note.save([LATER_TEXT], options);

    expect(failed.status, JSON.stringify(failed.body)).toBe(status);
    expect(await note.readChunks()).toEqual([FIRST_TEXT, SECOND_TEXT]);
  },
);

it("replaces the changed text chunks of a note", async () => {
  const note = await createNote();
  expect((await note.save([FIRST_TEXT, LATER_TEXT])).status).toBe(200);
  expect(await note.readChunks()).toEqual([FIRST_TEXT, LATER_TEXT]);
  // A reference to the note itself would add an entry without a quote.
  expect(await note.readReferences()).toEqual([FIRST_TEXT, LATER_TEXT]);
});
