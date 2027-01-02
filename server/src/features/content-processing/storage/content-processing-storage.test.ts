import { randomUUID } from "node:crypto";
import { Effect } from "effect";
import { expect, onTestFinished, test } from "vitest";
import { createTestBackend } from "../../core/tests/api";
import { createRequestHolder } from "../../core/tests/hold-processing-requests";
import { ContentProcessingStorage } from "./content-processing-storage";

type WaitingQuery = Parameters<
  ContentProcessingStorage["findWaitingRequest"]
>[0];

async function setUp() {
  const backend = await createTestBackend();
  onTestFinished(() => backend.close());
  const ids: string[] = [];
  onTestFinished(async () => {
    await backend.db.query(
      "delete from public.content_processing_requests where id = any($1::uuid[])",
      [ids],
    );
  });
  return { backend, ids };
}

test("only recent fetches and the tagging of PDFs are recovered", async () => {
  const { backend, ids } = await setUp();
  const hold = await createRequestHolder(backend);
  // Far in the future, so that requests of other tests stay out of the result.
  const recent = "2999-01-02T00:00:00Z";
  const insert = async (
    count: number,
    values: {
      source?: string;
      status?: string;
      fetchStatus?: string;
      enrichmentStatus?: string;
      indexingStatus?: string;
      updatedAt?: string;
      contentType?: string;
    } = {},
  ) => {
    const added = Array.from({ length: count }, () => randomUUID());
    ids.push(...added);
    // The workers of the test stack must not take the page.
    if (values.contentType) await hold(added[0]!);
    await backend.db.query(
      `insert into public.content_processing_requests
         (id, source, original_payload, overall_status, fetch_status, updated_at,
          enrichment_status, indexing_status, content_type)
       select id, $2, '{}'::jsonb, $3, $4, $5, $6, $7, $8
         from unnest($1::uuid[]) as id`,
      [
        added,
        values.source ?? "save-content-entity",
        values.status ?? "running",
        values.fetchStatus ?? "completed",
        values.updatedAt ?? recent,
        values.enrichmentStatus ?? "completed",
        values.indexingStatus ?? "completed",
        values.contentType ?? "pdf",
      ],
    );
    return added;
  };

  // More than one page of 500 rows.
  const expected = [
    ...(await insert(501)),
    ...(await insert(1, { source: "save-content-bulk-import-item" })),
    ...(await insert(1, {
      fetchStatus: "running",
      enrichmentStatus: "pending",
      indexingStatus: "pending",
    })),
  ];
  await insert(1, { updatedAt: "2998-12-31T00:00:00Z" });
  await insert(1, { status: "completed" });
  await insert(1, { source: "own-runner" });
  await insert(1, { source: "bulk-import" });
  await insert(1, { source: "memex-v1-migration" });
  await insert(1, {
    source: "save-content-bulk-import-item",
    fetchStatus: "running",
  });
  await insert(1, { contentType: "web" });
  // The queue does these. On hold, so that the workers leave them alone too.
  await insert(1, { status: "queued", enrichmentStatus: "pending" });

  const result = await Effect.runPromise(
    new ContentProcessingStorage({
      db: backend.serviceClient,
    }).listInterruptedRequests({
      updatedSince: "2999-01-01T00:00:00Z",
      excludedSources: ["own-runner", "bulk-import"],
    }),
  );

  expect(result.map(({ id }) => id).sort()).toEqual(expected.sort());
});

/** Requests in the queue. The test holds them, so the workers leave them alone. */
async function setUpQueue() {
  const { backend, ids } = await setUp();
  const user = await backend.createUser({ initialize: false });
  const hold = await createRequestHolder(backend);
  const names = new Map<string, string>();
  const insert = async (
    name: string,
    values: Record<string, unknown> = {},
    id: string = randomUUID(),
  ) => {
    await hold(id);
    ids.push(id);
    names.set(name, id);
    const row = {
      id,
      user_id: user.id,
      source: "save-content-entity",
      content_type: "web",
      original_payload: {},
      overall_status: "running",
      fetch_status: "completed",
      // Older than the requests of all other tests.
      created_at: new Date(names.size * 60_000).toISOString(),
      ...values,
    };
    const columns = Object.keys(row);
    await backend.db.query(
      `insert into public.content_processing_requests (${columns.join(", ")})
       values (${columns.map((_name, index) => `$${index + 1}`).join(", ")})`,
      Object.values(row),
    );
    return id;
  };
  const storage = new ContentProcessingStorage({ db: backend.serviceClient });
  return {
    backend,
    user,
    insert,
    idOf: (name: string) => names.get(name)!,
    find: async (query: Partial<WaitingQuery> = {}) => {
      const request = await Effect.runPromise(
        storage.findWaitingRequest({
          lane: { kind: "saves" },
          excludedSources: ["own-runner"],
          excludedRequestIds: [],
          excludedContentEntityIds: [],
          excludedUserIds: [],
          taggingUpdatedSince: "2026-01-02T00:00:00Z",
          ...query,
        }),
      );
      return [...names].find(([, id]) => id === request?.id)?.[0];
    },
  };
}

test("the queue finds only waiting requests, saves apart from imports", async () => {
  const { backend, find, idOf, insert, user } = await setUpQueue();
  const paused = await backend.createUser({ initialize: false });
  const { rows } = await backend.db.query<{ id: string }>(
    `insert into public.content_entities (type, user_id, metadata)
     values ('web', $1, '{}') returning id`,
    [user.id],
  );
  const contentEntityId = rows[0]!.id;
  const processed = {
    enrichment_status: "completed",
    indexing_status: "completed",
  };
  await insert("import", {
    source: "save-content-bulk-import",
    overall_status: "queued",
  });
  await insert("imported", {
    source: "save-content-bulk-import-item",
    parent_request_id: idOf("import"),
  });
  await insert("on hold", { overall_status: "queued" });
  await insert("still fetching", { fetch_status: "running" });
  await insert("v1", { source: "memex-v1-page" });
  await insert("excluded", { source: "own-runner" });
  await insert("pdf tags", { ...processed, content_type: "pdf" });
  await insert("page", { content_entity_id: contentEntityId });
  await insert("paused user", { user_id: paused.id });
  await insert("nobody", { user_id: null });
  await insert("old tags", { ...processed, updated_at: "2026-01-01" });
  await insert("tags", { ...processed, updated_at: "2026-01-03" });

  expect(await find()).toBe("page");
  expect(
    await find({
      excludedContentEntityIds: [contentEntityId],
      excludedUserIds: [paused.id],
    }),
  ).toBe("nobody");
  expect(
    await find({
      excludedRequestIds: ["page", "paused user", "nobody"].map(idOf),
    }),
  ).toBe("tags");
});

test("the queue goes through the imports one after the other", async () => {
  const { find, insert } = await setUpQueue();
  // The last IDs, after the imports of other tests.
  const lastId = (digit: string) =>
    `ffffffff-ffff-4fff-8fff-${digit}${randomUUID().slice(-11)}`;
  const parent = {
    source: "save-content-bulk-import",
    overall_status: "queued",
  };
  const first = await insert("first import", parent, lastId("a"));
  const second = await insert("second import", parent, lastId("b"));
  const item = (importId: string) => ({
    source: "save-content-bulk-import-item",
    parent_request_id: importId,
  });
  await insert("other", item(second));
  await insert("older", item(first));
  await insert("newer", item(first));
  const findAfter = (afterImportId: string) =>
    find({ lane: { kind: "imports", afterImportId } });

  expect(await findAfter(lastId("0"))).toBe("older");
  expect(await findAfter(first)).toBe("other");
  expect(await findAfter(second)).toBeUndefined();
});

test("only saves that can bring a page are read for its note", async () => {
  const { backend, ids } = await setUp();
  const hold = await createRequestHolder(backend);
  const user = await backend.createUser();
  const page = {
    // A comma, brackets, quotes and a backslash must not change the filter.
    externalId: `example.com/a,b(c)"d"\\${randomUUID()}`,
    contentId: randomUUID(),
  };
  const names = new Map<string, string>();
  const insert = async (
    name: string,
    payload: object,
    { failed = false, source = "save-content-entity", userId = user.id } = {},
  ) => {
    const id = randomUUID();
    ids.push(id);
    names.set(id, name);
    await hold(id);
    await backend.db.query(
      `insert into public.content_processing_requests
         (id, source, user_id, original_payload, original_payload_hash,
          overall_status, fetch_status)
       values ($1, $2, $3, $4, $6, $5, $5)`,
      [
        id,
        source,
        userId,
        JSON.stringify(payload),
        failed ? "failed" : "running",
        id,
      ],
    );
  };
  const list = async (failed: boolean) => {
    const rows = await Effect.runPromise(
      new ContentProcessingStorage({
        db: backend.serviceClient,
      }).listSourceSaves({ userId: user.id, page, failed, offset: 0 }),
    );
    return rows.map((row) => names.get(row.id)).sort();
  };
  const web = (entity: object) => ({ type: "web", ...entity });
  const samePage = { data: web({ external_id: page.externalId }) };
  const note = (entity: object) => ({
    data: { type: "annotation" },
    unsavedReferences: [{ entity: web({ external_id: "other" }) }, { entity }],
  });

  await insert("same address", samePage);
  await insert("same ID", { data: web({ id: page.contentId }) });
  await insert("link", { data: { url: "https://example.com" } });
  await insert("in a note", note(web({ external_id: page.externalId })));
  await insert("ID in a note", note(web({ id: page.contentId })));
  await insert("import", samePage, { source: "save-content-bulk-import-item" });
  await insert("failed", samePage, { failed: true });
  await insert("failed import", samePage, {
    failed: true,
    source: "save-content-bulk-import-item",
  });
  await insert("other page", {
    data: web({ external_id: "other", url: "https://example.com/other" }),
  });
  await insert("other note", note(web({ external_id: "another" })));
  const stranger = await backend.createUser();
  await insert("other account", samePage, { userId: stranger.id });

  expect(await list(false)).toEqual([
    "ID in a note",
    "import",
    "in a note",
    "link",
    "same ID",
    "same address",
  ]);
  expect(await list(true)).toEqual(["failed"]);
});
