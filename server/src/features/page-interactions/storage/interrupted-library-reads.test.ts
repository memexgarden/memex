/**
 * Reads of a saved page and a long PDF by the app of a user. The database is
 * real. Only one request of a read gets the answer of a server that is down.
 */
import { createClient } from "@supabase/supabase-js";
import {
  afterAll,
  beforeAll,
  beforeEach,
  expect,
  it,
  onTestFinished,
} from "vitest";
import { withMemexApiRequests } from "@app/common/features/core/utils/instance/api-client-fetch";
import { PageInteractionsStorage } from "@app/common/features/page-interactions/storage/page-interactions-storage";
import type { BackendDatabase } from "../../core/database/database";
import {
  createTestBackend,
  type TestBackend,
  type TestUser,
} from "../../core/tests/api";
import { failRequests } from "../../core/tests/failing-request";

const PDF_PAGES = 2100;

let backend: TestBackend;
let user: TestUser;
beforeAll(async () => {
  backend = await createTestBackend();
});
beforeEach(async () => {
  user = await backend.createUser();
});
afterAll(() => backend.close());

/** The storage in the app of the user. */
function openStorage(fetchImpl: typeof fetch = fetch) {
  const { baseUrl, publishableKey } = backend.stack;
  return new PageInteractionsStorage({
    storage: createClient<BackendDatabase>(baseUrl, publishableKey, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: {
        fetch: withMemexApiRequests(fetchImpl, [baseUrl]),
        headers: { Authorization: `Bearer ${user.accessToken}` },
      },
    }),
  });
}

async function saveContent(type: "youtube" | "pdf") {
  const externalId = `${type}-${crypto.randomUUID()}`;
  const { rows } = await backend.db.query<{ id: string }>(
    `insert into public.content_entities (type, external_id, metadata)
     values ($1, $2, '{}') returning id`,
    [type, externalId],
  );
  const { id } = rows[0]!;
  // Shared content does not go with the account.
  onTestFinished(async () => {
    await backend.db.query(
      "delete from public.content_entities where id = $1",
      [id],
    );
  });
  const library = await backend.db.query<{ id: string }>(
    `insert into public.user_content_entities (user_id, content_id)
     values ($1, $2) returning id`,
    [user.id, id],
  );
  return { id, externalId, libraryId: library.rows[0]!.id };
}

type Saved = Awaited<ReturnType<typeof saveContent>>;
type Read = (
  storage: PageInteractionsStorage,
  saved: Saved,
) => Promise<unknown>;

const readLatest: Read = (storage) =>
  storage.getLatestContentEntities(
    {
      limit: 10,
      filters: {
        contentTypes: ["youtube"],
        tag_ids: [],
        timeRange: {},
      },
    },
    user.id,
  );
const readByExternalId: Read = (storage, { externalId }) =>
  storage.getContentEntityByExternalId(externalId, user.id);
const readByLibraryId: Read = (storage, { libraryId }) =>
  storage.getContentEntityByUserLibraryId(libraryId, user.id);

const LIBRARY = /\/user_content_entities\?/;
const DETAILS = /\/rpc\/get_content_entities$/;

it.each<{ read: string; run: Read; failing: RegExp }>([
  {
    read: "the library",
    run: (storage) => storage.getContentEntities(user.id, {}),
    failing: LIBRARY,
  },
  { read: "the latest saves", run: readLatest, failing: LIBRARY },
  {
    read: "the content of the latest saves",
    run: readLatest,
    failing: DETAILS,
  },
  {
    read: "the ID of a page",
    run: readByExternalId,
    failing: /\/content_entities\?.*external_id=eq\./,
  },
  {
    read: "a page after its ID was found",
    run: readByExternalId,
    failing: /\/content_entities\?.*&id=eq\./,
  },
  { read: "a library entry", run: readByLibraryId, failing: LIBRARY },
  {
    read: "the content of a library entry",
    run: readByLibraryId,
    failing: DETAILS,
  },
  {
    read: "a transcript",
    run: (storage, { externalId }) =>
      storage.getYoutubeTranscriptByExternalId(user.id, externalId),
    failing: /\/content_entities\?/,
  },
])("fails when the database cannot read $read", async ({ run, failing }) => {
  const saved = await saveContent("youtube");
  const found = [await run(openStorage(), saved)].flat();
  expect(found).toEqual([expect.objectContaining({ id: saved.id })]);

  const interrupted = openStorage(failRequests(({ url }) => failing.test(url)));

  await expect(run(interrupted, saved)).rejects.toMatchObject({
    message: "The database is down",
  });
});

it("finds no entity for a library ID that is not a UUID", async () => {
  await expect(
    openStorage().getContentEntityByUserLibraryId(
      "https://example.com/a",
      user.id,
    ),
  ).resolves.toBeNull();
});

async function savePdf() {
  const { id } = await saveContent("pdf");
  await backend.db.query(
    `insert into public.pdf_document_pages (content_entity_id, page_number, text)
     select $1, page, 'Page ' || page from generate_series(1, $2::int) page`,
    [id, PDF_PAGES],
  );
  return id;
}

it("reads all pages of a PDF with more pages than one answer holds", async () => {
  const id = await savePdf();

  const { entity, pages } = await openStorage().getPdfDocumentData(id, {
    user_id: user.id,
  });

  expect(entity).toMatchObject({ id, type: "pdf" });
  const { rows } = await backend.db.query(
    `select page_number as "pageNumber", text from public.pdf_document_pages
      where content_entity_id = $1 order by page_number`,
    [id],
  );
  expect(rows).toHaveLength(PDF_PAGES);
  expect(pages).toEqual(rows);
});

it("fails when a later part of the pages of a PDF cannot be read", async () => {
  const id = await savePdf();
  const interrupted = openStorage(
    failRequests(({ url }) => url.includes("page_number=gt.1000")),
  );

  await expect(
    interrupted.getPdfDocumentData(id, { user_id: user.id }),
  ).rejects.toMatchObject({ message: "The database is down" });
});
