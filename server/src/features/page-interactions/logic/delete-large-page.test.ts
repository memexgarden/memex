/**
 * The delete of a page with more notes than one answer of the server holds, and
 * more IDs than one request can name.
 */
import { expect, it } from "vitest";
import { createTestBackend } from "../../core/tests/api";
import {
  addPage,
  backend,
  deleteContent,
  owner,
  quote,
  reader,
  useDeleteBackend,
} from "../../core/tests/test-page-interactions-backend";

useDeleteBackend(createTestBackend);

const NOTES = 1100;
const HIGHLIGHTS = 450;

async function addContent(type: string, userId: string, count: number) {
  const { rows } = await backend.db.query<{ id: string }>(
    `insert into public.content_entities (type, user_id, metadata)
     select $1, $2, $3::jsonb from generate_series(1, $4::int) returning id`,
    [
      type,
      userId,
      type === "selector" ? { selector_type: "text_selector", quote } : {},
      count,
    ],
  );
  return rows.map(({ id }) => id);
}

/** Links each source to the target at the same position. */
async function link(sources: string[], targets: string[], type: string) {
  await backend.db.query(
    `insert into public.content_entities_relationships
       (source_id, target_id, relationship_type)
     select source, target, $3::public.content_entity_relationship_type
       from unnest($1::uuid[], $2::uuid[]) as pair (source, target)`,
    [sources, targets, type],
  );
}

async function readSurvivors(ids: string[]) {
  const { rows } = await backend.db.query<{ id: string }>(
    "select id from public.content_entities where id = any($1)",
    [ids],
  );
  return rows.map(({ id }) => id).sort();
}

it("deletes all own notes and highlights of a large page and nothing else", async () => {
  const page = await addPage();
  const ownNotes = await addContent("annotation", owner.id, NOTES);
  const otherNotes = await addContent("annotation", reader.id, 300);
  const highlights = await addContent("selector", owner.id, HIGHLIGHTS);
  const notes = [...otherNotes, ...ownNotes];
  await link(
    notes,
    notes.map(() => page),
    "reference",
  );
  await link(ownNotes.slice(0, HIGHLIGHTS), highlights, "selector");
  // A note of the other account also uses the first highlight.
  await link([otherNotes[0]!], [highlights[0]!], "selector");

  const load = { now: 0, most: 0 };
  await deleteContent({ kind: "page", pageId: page }, { load });

  expect(await readSurvivors([...notes, ...highlights])).toEqual(
    [...otherNotes, highlights[0]!].sort(),
  );
  // A request for each note at once ends the database API for everyone.
  expect(load.most).toBeLessThanOrEqual(10);
}, 120_000);
