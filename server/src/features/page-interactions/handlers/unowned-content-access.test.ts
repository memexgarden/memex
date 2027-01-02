/**
 * Backend entries and Postgres RLS: items without an owner follow the library
 * and shares. Two real accounts exercise direct table reads, direct inserts,
 * SQL RPCs, cloud functions, sharing paths, and the read-only demo.
 */
import { randomUUID } from "node:crypto";
import { expect, it, onTestFinished } from "vitest";
import type { Database } from "@app/common/features/core/database/database.types";
import { LANDING_DEMO_DEFAULT_SLUG } from "@app/common/features/demo-mode/types";
import { createDataClient } from "../../core/tests";
import { createTestBackend, type TestUser } from "../../core/tests/api";

type ContentType = Database["public"]["Enums"]["content_entity_type"];

const DENIED = {
  status: 403,
  body: { errorCode: "SAVE_CONTENT_NOT_ALLOWED" },
};

async function setup() {
  const backend = await createTestBackend();
  const createdContentIds: string[] = [];
  onTestFinished(async () => {
    try {
      if (createdContentIds.length > 0) {
        await backend.db.query(
          "delete from public.content_entities where id = any($1::uuid[])",
          [createdContentIds],
        );
      }
    } finally {
      await backend.close();
    }
  });
  const [owner, other] = await Promise.all([
    backend.createUser(),
    backend.createUser(),
  ]);

  const addUnowned = async (params: {
    type: ContentType;
    metadata?: Record<string, unknown>;
    saveFor?: TestUser[];
  }) => {
    const id = randomUUID();
    createdContentIds.push(id);
    await backend.db.query(
      `insert into public.content_entities (id, type, user_id, external_id, metadata)
       values ($1, $2, null, $3, $4)`,
      [
        id,
        params.type,
        `unowned-${params.type}-${id}`,
        JSON.stringify(params.metadata ?? {}),
      ],
    );
    for (const user of params.saveFor ?? [owner]) {
      await backend.db.query(
        `insert into public.user_content_entities (user_id, content_id, content_type)
         values ($1, $2, $3)`,
        [user.id, id, params.type],
      );
    }
    return id;
  };

  const addUnownedSelector = async (params: {
    targetId: string;
    selectorType: "text_selector" | "text_chunk";
    relationshipType?: "selector" | "chunks";
  }) => {
    const id = randomUUID();
    createdContentIds.push(id);
    await backend.db.query(
      `insert into public.content_entities (id, type, user_id, external_id, metadata)
       values ($1, 'selector', null, $2, $3)`,
      [
        id,
        `unowned-selector-${id}`,
        JSON.stringify({
          selector_type: params.selectorType,
          quote: "Shared passage",
        }),
      ],
    );
    await backend.db.query(
      `insert into public.content_entities_relationships (source_id, target_id, relationship_type)
       values ($1, $2, $3)`,
      [id, params.targetId, params.relationshipType ?? "selector"],
    );
    return id;
  };

  const libraryUsers = async (contentId: string) =>
    (
      await backend.db.query<{ user_id: string }>(
        `select user_id from public.user_content_entities
          where content_id = $1 order by user_id`,
        [contentId],
      )
    ).rows.map((row) => row.user_id);

  const accessibleIds = async (user: TestUser, ids: string[]) =>
    (
      await backend.db.query<{ id: string }>(
        `select unnest(public.memex_accessible_content_ids($1, $2::uuid[])) as id
         order by id`,
        [user.id, ids],
      )
    ).rows.map((row) => row.id);

  const grantItem = async (contentId: string) => {
    const share = await backend.callFunction<{ sharedResourceId: string }>(
      "ensure-shared-library-entry-link",
      {
        as: owner,
        body: { contentId, accessMode: "public_link_contribute" },
      },
    );
    expect(share.status).toBe(200);
    await backend.db.query(
      `insert into public.shared_resource_grants (shared_resource_id, grantee_user_id, role)
       values ($1, $2, 'viewer')`,
      [share.body.sharedResourceId, other.id],
    );
    return share.body.sharedResourceId;
  };

  const grantView = async (title: string, expression: object) => {
    const view = await backend.callFunction<{ view: { id: string } }>(
      "create-view",
      { as: owner, body: { title, scope: { version: 1, expression } } },
    );
    expect(view.status).toBe(200);
    await backend.db.query(
      `with resource as (
         insert into public.shared_resources (owner_user_id, resource_type, view_id, access_mode)
         values ($1, 'view', $2, 'granted') returning id
       )
       insert into public.shared_resource_grants (shared_resource_id, grantee_user_id, role)
       select id, $3, 'viewer' from resource`,
      [owner.id, view.body.view.id, other.id],
    );
  };

  return {
    backend,
    owner,
    other,
    addUnowned,
    addUnownedSelector,
    accessibleIds,
    grantItem,
    grantView,
    libraryUsers,
  };
}

const UNOWNED_TYPES: ReadonlyArray<
  readonly [string, ContentType, Record<string, unknown>]
> = [
  ["pdf", "pdf", { title: "Paper", page_count: 1 }],
  [
    "shared-public-web",
    "web",
    { title: "Article", public_web_scope: "shared-public-web" },
  ],
  ["web", "web", { title: "Plain web" }],
  ["youtube", "youtube", { title: "Video" }],
  ["twitter", "twitter", { text: "Post" }],
  ["linkedin", "linkedin", { text: "Update" }],
  ["reddit", "reddit", { title: "Thread" }],
  ["tiktok", "tiktok", { title: "Clip" }],
  ["substack", "substack", { title: "Issue" }],
  ["book", "book", { title: "Book" }],
  ["audiobook", "audiobook", { title: "Audiobook" }],
];

it.each(UNOWNED_TYPES)(
  "keeps an unowned %s item closed to an unrelated account",
  async (_label, type, metadata) => {
    const { backend, owner, other, addUnowned, libraryUsers } = await setup();
    const id = await addUnowned({ type, metadata, saveFor: [owner] });
    const otherNoteId = randomUUID();
    const otherTagId = randomUUID();
    await backend.db.query(
      `insert into public.content_entities (id, type, user_id, metadata)
       values ($1, 'annotation', $2, '{"text":"note"}')`,
      [otherNoteId, other.id],
    );
    await backend.db.query(
      `insert into public.user_tags (id, user_id, name) values ($1, $2, 'tag')`,
      [otherTagId, other.id],
    );

    const ownerRead = await owner.client
      .from("content_entities")
      .select("id")
      .eq("id", id);
    expect(ownerRead.error).toBeNull();
    expect(ownerRead.data).toEqual([{ id }]);

    const otherList = await other.client
      .from("content_entities")
      .select("id")
      .eq("type", type);
    expect(otherList.error).toBeNull();
    expect.soft(otherList.data?.map((row) => row.id) ?? []).not.toContain(id);

    const otherRead = await other.client
      .from("content_entities")
      .select("id")
      .eq("id", id);
    expect(otherRead.error).toBeNull();
    expect.soft(otherRead.data).toEqual([]);

    const accessible = await backend.db.query<{ id: string }>(
      "select unnest(public.memex_accessible_content_ids($1, array[$2::uuid])) as id",
      [other.id, id],
    );
    expect.soft(accessible.rows).toEqual([]);

    const nonPrivate = await other.client.rpc(
      "get_non_private_content_entities_by_ids",
      { p_user_id: other.id, p_entity_ids: [id] },
    );
    expect(nonPrivate.error).toBeNull();
    expect.soft(nonPrivate.data).toEqual([]);

    const fetched = await backend.callFunction("get-content-entities", {
      as: other,
      body: { contentIds: [id] },
    });
    expect(fetched.status).toBe(200);
    expect.soft(fetched.body).toEqual([]);

    const saveViaFunction = await backend.callFunction(
      "save-user-library-entry",
      {
        as: other,
        body: { contentEntityId: id },
      },
    );
    expect.soft(saveViaFunction).toMatchObject(DENIED);

    const directLibraryInsert = await other.client
      .from("user_content_entities")
      .insert({ user_id: other.id, content_id: id, content_type: type });
    expect.soft(directLibraryInsert.error?.code).toBe("42501");

    const directRelInsert = await other.client
      .from("content_entities_relationships")
      .insert({
        source_id: otherNoteId,
        target_id: id,
        relationship_type: "reference",
      });
    expect.soft(directRelInsert.error?.code).toBe("42501");

    const directTagInsert = await other.client
      .from("user_content_entity_tags")
      .insert({
        user_id: other.id,
        content_entity_id: id,
        tag_id: otherTagId,
      });
    expect.soft(directTagInsert.error?.code).toBe("42501");

    expect.soft(await libraryUsers(id)).toEqual([owner.id]);
  },
);

it("keeps an unowned selector closed unless its target is accessible", async () => {
  const { backend, owner, other, addUnowned, addUnownedSelector } =
    await setup();
  const pdfId = await addUnowned({
    type: "pdf",
    metadata: { title: "Paper", page_count: 1 },
    saveFor: [owner],
  });
  const highlightId = await addUnownedSelector({
    targetId: pdfId,
    selectorType: "text_selector",
    relationshipType: "selector",
  });
  const segmentId = await addUnownedSelector({
    targetId: pdfId,
    selectorType: "text_chunk",
    relationshipType: "chunks",
  });

  const ownerRead = await owner.client
    .from("content_entities")
    .select("id")
    .in("id", [highlightId, segmentId]);
  expect(ownerRead.error).toBeNull();
  expect(ownerRead.data?.map((row) => row.id).sort()).toEqual(
    [highlightId, segmentId].sort(),
  );

  for (const selectorId of [highlightId, segmentId]) {
    const otherRead = await other.client
      .from("content_entities")
      .select("id")
      .eq("id", selectorId);
    expect(otherRead.error).toBeNull();
    expect(otherRead.data).toEqual([]);

    const accessible = await backend.db.query<{ id: string }>(
      "select unnest(public.memex_accessible_content_ids($1, array[$2::uuid])) as id",
      [other.id, selectorId],
    );
    expect(accessible.rows).toEqual([]);

    const saved = await backend.callFunction("save-user-library-entry", {
      as: other,
      body: { contentEntityId: selectorId },
    });
    expect(saved).toMatchObject(DENIED);

    const directInsert = await other.client
      .from("user_content_entities")
      .insert({
        user_id: other.id,
        content_id: selectorId,
        content_type: "selector",
      });
    expect(directInsert.error?.code).toBe("42501");
  }
});

it("opens an unowned item and its selector through a direct grant and closes them when revoked", async () => {
  const {
    backend,
    owner,
    other,
    addUnowned,
    addUnownedSelector,
    accessibleIds,
    grantItem,
    libraryUsers,
  } = await setup();
  const pdfId = await addUnowned({
    type: "pdf",
    metadata: { title: "Shared PDF", page_count: 1 },
    saveFor: [owner],
  });
  const selectorId = await addUnownedSelector({
    targetId: pdfId,
    selectorType: "text_selector",
  });

  const sharedResourceId = await grantItem(pdfId);
  expect(await accessibleIds(other, [pdfId, selectorId])).toEqual(
    [pdfId, selectorId].sort(),
  );

  const fetched = await backend.callFunction<Array<{ id: string }>>(
    "get-content-entities",
    {
      as: other,
      body: { contentIds: [pdfId], sharedResourceId },
    },
  );
  expect(fetched.status).toBe(200);
  expect(fetched.body.map((item) => item.id)).toEqual([pdfId]);

  const saved = await backend.callFunction("save-user-library-entry", {
    as: other,
    body: { contentEntityId: pdfId },
  });
  expect(saved.status).toBe(200);
  expect(await libraryUsers(pdfId)).toEqual([owner.id, other.id].sort());

  await backend.db.query(
    "delete from public.user_content_entities where user_id = $1 and content_id = $2",
    [other.id, pdfId],
  );
  await backend.db.query(
    `update public.shared_resource_grants
        set revoked_at = now()
      where shared_resource_id = $1 and grantee_user_id = $2`,
    [sharedResourceId, other.id],
  );

  expect(await accessibleIds(other, [pdfId, selectorId])).toEqual([]);
  expect(
    await backend.callFunction("save-user-library-entry", {
      as: other,
      body: { contentEntityId: pdfId },
    }),
  ).toMatchObject(DENIED);
});

it("opens an unowned item through a public link and keeps it closed without the link", async () => {
  const { backend, owner, other, addUnowned, libraryUsers } = await setup();
  const pdfId = await addUnowned({
    type: "pdf",
    metadata: { title: "Linked PDF", page_count: 1 },
    saveFor: [owner],
  });

  const link = await backend.callFunction<{
    sharedResourceId: string;
    publicToken: string;
  }>("ensure-shared-library-entry-link", {
    as: owner,
    body: { contentId: pdfId, accessMode: "public_link" },
  });
  expect(link.status).toBe(200);
  const { publicToken } = link.body;
  expect(publicToken).toBeTruthy();

  expect(
    await backend.callFunction("save-user-library-entry", {
      as: other,
      body: { contentEntityId: pdfId },
    }),
  ).toMatchObject(DENIED);

  const fetched = await backend.callFunction<Array<{ id: string }>>(
    "get-content-entities",
    {
      as: other,
      body: { contentIds: [pdfId], publicToken },
    },
  );
  expect(fetched.status).toBe(200);
  expect(fetched.body.map((item) => item.id)).toEqual([pdfId]);

  const saved = await backend.callFunction("save-user-library-entry", {
    as: other,
    body: { contentEntityId: pdfId, publicToken },
  });
  expect(saved.status).toBe(200);
  expect(await libraryUsers(pdfId)).toEqual([owner.id, other.id].sort());
});

it("opens an unowned item and its selector through a shared view", async () => {
  const {
    backend,
    owner,
    other,
    addUnowned,
    addUnownedSelector,
    accessibleIds,
    grantView,
    libraryUsers,
  } = await setup();
  const pdfId = await addUnowned({
    type: "pdf",
    metadata: { title: "View PDF", page_count: 1 },
    saveFor: [owner],
  });
  const selectorId = await addUnownedSelector({
    targetId: pdfId,
    selectorType: "text_selector",
  });

  await grantView("Shared PDFs", { type: "contentType", contentType: "pdf" });
  expect(await accessibleIds(other, [pdfId, selectorId])).toEqual(
    [pdfId, selectorId].sort(),
  );

  const saved = await backend.callFunction("save-user-library-entry", {
    as: other,
    body: { contentEntityId: pdfId },
  });
  expect(saved.status).toBe(200);
  expect(await libraryUsers(pdfId)).toEqual([owner.id, other.id].sort());
});

it("keeps read-only demo items readable in the demo session and savable by signed-in users", async () => {
  const { backend, other } = await setup();
  const demoSession = await backend.callFunction<{
    session: { accessToken: string };
  }>("create-landing-demo-session", {
    body: { slug: LANDING_DEMO_DEFAULT_SLUG },
  });
  expect(demoSession.status, JSON.stringify(demoSession.body)).toBe(200);
  const demoClient = createDataClient(backend.stack, {
    key: backend.stack.publishableKey,
    accessToken: demoSession.body.session.accessToken,
  });

  const demoItems = await demoClient
    .from("content_entities")
    .select("id, type, user_id")
    .in("type", ["pdf", "youtube", "web"]);
  expect(demoItems.error).toBeNull();
  const types = new Set((demoItems.data ?? []).map((row) => row.type));
  expect(types.has("pdf")).toBe(true);
  expect(types.has("youtube")).toBe(true);
  expect(types.has("web")).toBe(true);

  const demoPdf = (demoItems.data ?? []).find((row) => row.type === "pdf")!;
  const demoPages = await demoClient
    .from("pdf_document_pages")
    .select("page_number")
    .eq("content_entity_id", demoPdf.id);
  expect(demoPages.error).toBeNull();
  expect((demoPages.data ?? []).length).toBeGreaterThan(0);

  const demoSelectors = await demoClient
    .from("content_entities")
    .select("id")
    .eq("type", "selector")
    .limit(5);
  expect(demoSelectors.error).toBeNull();
  expect((demoSelectors.data ?? []).length).toBeGreaterThan(0);

  const demoVideoId = "aa8974e1-936a-5f44-a8f3-c4b5c9df5dc8";
  const accessibleDemo = await backend.db.query<{ id: string }>(
    "select unnest(public.memex_accessible_content_ids($1, array[$2::uuid])) as id",
    [other.id, demoVideoId],
  );
  expect(accessibleDemo.rows).toEqual([{ id: demoVideoId }]);

  const savedDemo = await backend.callFunction<{ libraryId: string }>(
    "save-user-library-entry",
    {
      as: other,
      body: { contentEntityId: demoVideoId },
    },
  );
  expect(savedDemo.status, JSON.stringify(savedDemo.body)).toBe(200);
  const storedDemoRow = await backend.db.query<{
    id: string;
    user_id: string;
    content_id: string;
  }>(
    `select id, user_id, content_id from public.user_content_entities
      where user_id = $1 and content_id = $2`,
    [other.id, demoVideoId],
  );
  expect(storedDemoRow.rows).toEqual([
    {
      id: savedDemo.body.libraryId,
      user_id: other.id,
      content_id: demoVideoId,
    },
  ]);
});

it("keeps a moved unowned highlight closed to a reader of its earlier shared page", async () => {
  const {
    backend,
    owner,
    other,
    addUnowned,
    addUnownedSelector,
    accessibleIds,
    grantItem,
    grantView,
  } = await setup();
  const oldPageId = await addUnowned({
    type: "pdf",
    metadata: { title: "Earlier shared paper", page_count: 1 },
    saveFor: [owner, other],
  });
  const privatePageId = await addUnowned({
    type: "pdf",
    metadata: { title: "Private paper", page_count: 1 },
    saveFor: [owner],
  });
  const highlightId = await addUnownedSelector({
    targetId: privatePageId,
    selectorType: "text_selector",
    relationshipType: "selector",
  });
  // Moving a highlight keeps an earlier reference link to its previous page.
  await backend.db.query(
    `insert into public.content_entities_relationships (source_id, target_id, relationship_type)
     values ($1, $2, 'reference')`,
    [highlightId, oldPageId],
  );

  await grantItem(oldPageId);
  const tagId = randomUUID();
  await backend.db.query(
    "insert into public.user_tags (id, user_id, name) values ($1, $2, 'shared-old')",
    [tagId, owner.id],
  );
  await backend.db.query(
    `insert into public.user_content_entity_tags (user_id, content_entity_id, tag_id)
     values ($1, $2, $3)`,
    [owner.id, oldPageId, tagId],
  );
  await grantView("Old shared paper", { type: "tag", tagId });

  const ownerRead = await owner.client
    .from("content_entities")
    .select("id")
    .eq("id", highlightId);
  expect(ownerRead.error).toBeNull();
  expect(ownerRead.data).toEqual([{ id: highlightId }]);

  const otherRead = await other.client
    .from("content_entities")
    .select("id")
    .eq("id", highlightId);
  expect(otherRead.error).toBeNull();
  expect(otherRead.data).toEqual([]);
  expect(await accessibleIds(other, [highlightId])).toEqual([]);

  expect(
    await backend.callFunction("save-user-library-entry", {
      as: other,
      body: { contentEntityId: highlightId },
    }),
  ).toMatchObject(DENIED);

  expect(
    await backend.callFunction("save-content-entity", {
      as: other,
      body: {
        data: {
          id: randomUUID(),
          type: "annotation",
          content: {
            type: "doc",
            content: [
              { type: "memex-reference", attrs: { contentId: highlightId } },
              {
                type: "paragraph",
                content: [{ type: "text", text: "Note on moved highlight" }],
              },
            ],
          },
          tag_ids: [],
        },
        skipEnrichmentScheduling: true,
      },
    }),
  ).toMatchObject(DENIED);
});
