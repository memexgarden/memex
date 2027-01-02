/** The migration step that writes the text of notes, on the real database. */
import { randomUUID } from "node:crypto";
import { expect, it, onTestFinished } from "vitest";
import { pointBackendCodeAtNamespace } from "../../auto-tagging/testing/test-ai-prompt-rules";
import { setupDatabaseDeps } from "../live/setup-deps";
import { createTestBackend } from "./api";
import { createTestBackendServices } from "./test-services";

type MigrationState = {
  phase: string;
  cursors: { recreateAnnotationText?: string };
};
type MigrationStep = {
  stepRecreateAnnotationTextPhase(
    deps: unknown,
    state: MigrationState,
    userId: string,
    pageSize: number,
  ): Promise<void>;
};

// The test type check cannot read the `.ts` import paths of server/functions.
const loadStep = async (file: string): Promise<MigrationStep> =>
  import(`../../../../functions/migrate-user-data/${file}.ts`);
const { stepRecreateAnnotationTextPhase } = await loadStep(
  "step-annotation-text",
);

const CLOSED_PORT = "http://127.0.0.1:1";
const OLD_TEXT = "The text before the migration";

const NOTE_TEXT = "Feed the starter twice a day.";
const NOTE_CONTENT = {
  type: "doc",
  content: [
    { type: "paragraph", content: [{ type: "text", text: NOTE_TEXT }] },
  ],
};

/** A note with a stored reference to a page, and the step that rewrites it. */
async function setup() {
  const backend = await createTestBackend();
  onTestFinished(() => backend.close());
  pointBackendCodeAtNamespace(backend);
  const user = await backend.createUser({ initialize: false });
  const [page, note] = [randomUUID(), randomUUID()];
  const [pageEntry, noteEntry] = [randomUUID(), randomUUID()];
  await backend.db.query(
    `insert into public.content_entities (id, type, user_id, metadata)
     values ($1, 'web', $3, $4), ($2, 'annotation', $3, $5)`,
    [
      page,
      note,
      user.id,
      { title: "Sourdough", public_web_scope: "user-scoped-web" },
      { content: NOTE_CONTENT, text: OLD_TEXT },
    ],
  );
  await backend.db.query(
    `insert into public.user_content_entities (id, user_id, content_id)
     values ($1, $3, $4), ($2, $3, $5)`,
    [pageEntry, noteEntry, user.id, page, note],
  );
  await backend.db.query(
    `insert into public.user_content_entity_references
       (user_id, source_library_id, target_library_id) values ($1, $2, $3)`,
    [user.id, noteEntry, pageEntry],
  );

  const state: MigrationState = {
    phase: "recreateAnnotationText",
    cursors: {},
  };
  /** The connection is lost at the first read that matches. */
  const run = (isLost: (read: URL) => boolean = () => false) => {
    const { db } = setupDatabaseDeps({
      services: createTestBackendServices(),
      fetch: (input, init) => {
        const url = new URL(input instanceof Request ? input.url : input);
        return isLost(url) ? fetch(CLOSED_PORT, init) : fetch(input, init);
      },
    });
    return stepRecreateAnnotationTextPhase({ db }, state, user.id, 10);
  };
  const readText = async () => {
    const { rows } = await backend.db.query<{ text: string }>(
      `select metadata->>'text' as text from public.content_entities
        where id = $1`,
      [note],
    );
    return rows[0]?.text;
  };
  return { note, state, run, readText };
}

const readsTable = (url: URL, table: string) =>
  url.pathname.endsWith(`/${table}`);

it.each([
  {
    read: "source",
    message: "Failed to resolve annotation source library",
    isLost: (url: URL) =>
      readsTable(url, "user_content_entities") &&
      url.searchParams.get("content_id")?.startsWith("eq.") === true,
  },
  {
    read: "references",
    message: "Failed to fetch references",
    isLost: (url: URL) => readsTable(url, "user_content_entity_references"),
  },
  {
    read: "targets",
    message: "Failed to load annotation reference targets",
    isLost: (url: URL) =>
      readsTable(url, "user_content_entities") &&
      url.searchParams.get("select")?.includes("content_entities") === true,
  },
])(
  "keeps a note whose $read it cannot read, and writes it on the next run",
  async ({ message, isLost }) => {
    const { note, state, run, readText } = await setup();

    await expect(run(isLost)).rejects.toThrow(message);

    expect(await readText()).toBe(OLD_TEXT);
    expect(state).toEqual({ phase: "recreateAnnotationText", cursors: {} });

    await run();

    expect(await readText()).toBe(NOTE_TEXT);
    expect(state).toMatchObject({
      phase: "indexing",
      cursors: { recreateAnnotationText: note },
    });
  },
  60_000,
);
