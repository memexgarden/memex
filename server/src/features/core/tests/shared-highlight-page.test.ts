import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { mapUserTextSelectorContentIdDeterministic } from "@app/common/features/core/utils/content/content-id-policy";
import { expect, it, onTestFinished } from "vitest";
import { createTestBackend, type TestUser } from "./api";

const { expected } = JSON.parse(
  readFileSync(
    new URL(
      "../../page-interactions/testing/pdf-fixtures/2406.00693v2/recording.json",
      import.meta.url,
    ),
    "utf8",
  ),
);
const abstract: string = expected.contentEntities[0].metadata.abstract;
const quote = abstract.split(/(?<=\.) /)[1]!;
const PAPER_URL = "https://arxiv.org/abs/2406.00693v2";

async function highlightTheSamePassage() {
  const backend = await createTestBackend();
  onTestFinished(() => backend.close());
  const [first, second] = [
    await backend.createUser(),
    await backend.createUser(),
  ];
  const highlightId = await mapUserTextSelectorContentIdDeterministic({
    externalId: PAPER_URL,
    quote,
  });

  const highlight = async (as: TestUser) => {
    const pageId = randomUUID();
    await backend.db.query(
      `insert into public.content_entities (id, type, user_id, external_id, metadata)
       values ($1, 'web', $2, $3, $4)`,
      [
        pageId,
        as.id,
        PAPER_URL,
        { url: PAPER_URL, public_web_scope: "user-scoped-web" },
      ],
    );
    const added = await backend.callFunction("save-user-library-entry", {
      as,
      body: { contentEntityId: pageId },
    });
    expect(added.status).toBe(200);
    const noteId = randomUUID();
    const saved = await backend.callFunction("save-content-entity", {
      as,
      body: {
        data: {
          id: noteId,
          type: "annotation",
          content: {
            type: "doc",
            content: [
              {
                type: "memex-reference",
                attrs: { contentId: highlightId },
              },
            ],
          },
          tag_ids: [],
        },
        relatedContentIds: [highlightId, pageId],
        unsavedReferences: [
          {
            clientReferenceId: highlightId,
            entity: {
              id: highlightId,
              type: "selector",
              selector_type: "text_selector",
              external_id: PAPER_URL,
              quote,
              target_id: pageId,
            },
          },
        ],
      },
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    return { pageId, noteId };
  };
  const { pageId: firstPage } = await highlight(first);
  const { pageId: secondPage, noteId: secondNote } = await highlight(second);
  const share = async (id: string, reader: TestUser, owner = second) => {
    await backend.db.query(
      `with resource as (
         insert into public.shared_resources
           (owner_user_id, resource_type, resource_id, access_mode)
         values ($1, 'library_entry', $2, 'granted') returning id
       )
       insert into public.shared_resource_grants
         (shared_resource_id, grantee_user_id, role)
       select id, $3, 'viewer' from resource`,
      [owner.id, id, reader.id],
    );
  };
  return {
    backend,
    first,
    second,
    highlightId,
    firstPage,
    secondPage,
    secondNote,
    share,
  };
}

it.each([
  "get_content_entities",
  "get_content_entities_search_hydration",
] as const)(
  "%s returns each reader's own page for the same passage",
  async (read) => {
    const { first, second, highlightId, firstPage, secondPage } =
      await highlightTheSamePassage();

    for (const [reader, page] of [
      [first, firstPage],
      [second, secondPage],
    ] as const) {
      const { data, error } = await reader.client.rpc(read, {
        p_user_id: reader.id,
        p_entity_ids: [highlightId],
        p_include_selectors: true,
      });
      expect(error).toBeNull();
      const [row] = data ?? [];
      expect(row?.payload).toMatchObject({
        id: highlightId,
        target_id: page,
        target_entity: { id: page },
      });
    }
  },
);

it("omits a private page even if the shared metadata still names it", async () => {
  const { backend, second, highlightId, firstPage, secondPage } =
    await highlightTheSamePassage();
  // Older saves can have a page in metadata and no link in the reader's library.
  await backend.db.query(
    `update public.content_entities
        set metadata = metadata || jsonb_build_object('target_id', $2::uuid,
            'target_entity', jsonb_build_object('id', $2::uuid))
      where id = $1`,
    [highlightId, firstPage],
  );
  await backend.db.query(
    "delete from public.content_entities_relationships where source_id = $1 and target_id = $2",
    [highlightId, secondPage],
  );
  const { data, error } = await backend.serviceClient.rpc(
    "memex_build_lightweight_content_entity_payload",
    { p_user_id: second.id, p_content_entity_id: highlightId },
  );
  expect(error).toBeNull();
  expect(data).toMatchObject({ id: highlightId });
  expect(data).not.toHaveProperty("target_id");
  expect(data).not.toHaveProperty("target_entity");
});

it.each(["annotation", "web"])(
  "shows no page of the other account in a library list of %s",
  async (contentType) => {
    const { backend, first, second, highlightId, firstPage, secondPage } =
      await highlightTheSamePassage();

    const listed = await backend.callFunction("search", {
      as: second,
      body: {
        query: "",
        contentTypes: [contentType],
        responseMode: "full",
        includeNotes: { personal: true },
      },
    });

    expect(listed.status).toBe(200);
    const body = JSON.stringify(listed.body);
    expect(body).toContain(highlightId);
    expect(body).toContain(secondPage);
    expect(body).not.toContain(firstPage);
    expect(body).not.toContain(first.id);
  },
);

it("prefers the saved copy to an older public page", async () => {
  const { backend, first, firstPage, secondPage, second, highlightId } =
    await highlightTheSamePassage();
  await backend.db.query(
    `update public.content_entities set user_id = null,
       metadata = metadata - 'public_web_scope' where id = $1`,
    [firstPage],
  );
  try {
    const { data, error } = await backend.serviceClient.rpc(
      "memex_build_content_entity_payload",
      { p_user_id: second.id, p_content_entity_id: highlightId },
    );
    expect(error).toBeNull();
    expect(data).toMatchObject({
      target_id: secondPage,
      target_entity: { id: secondPage },
    });
  } finally {
    await backend.db.query(
      "update public.content_entities set user_id = $1 where id = $2",
      [first.id, firstPage],
    );
  }
});

it("uses the reader's page for a highlight in another person's note", async () => {
  const { first, firstPage, secondNote, secondPage, highlightId, share } =
    await highlightTheSamePassage();
  await share(secondNote, first);
  const { data, error } = await first.client.rpc(
    "get_annotation_relationship_context",
    {
      p_annotation_ids: [secondNote],
    },
  );
  expect(error).toBeNull();
  const link = data?.find((row) => row.referenced_content_id === highlightId);
  expect(link?.referenced_payload).toMatchObject({
    target_id: firstPage,
    target_entity: { id: firstPage },
  });
  expect(JSON.stringify(link?.referenced_payload)).not.toContain(secondPage);
});

it("links to a page explicitly included in a shared chat", async () => {
  const { backend, second, secondPage, highlightId, share } =
    await highlightTheSamePassage();
  const guest = await backend.createUser();
  const thread = randomUUID();
  await backend.db.query(
    "insert into public.content_entities (id, type, user_id, metadata) values ($1, 'chatThread', $2, '{}')",
    [thread, second.id],
  );
  await backend.db.query(
    `insert into public.content_entities_relationships (source_id, target_id, relationship_type)
     values ($1, $2, 'reference'), ($1, $3, 'reference')`,
    [thread, secondPage, highlightId],
  );
  await share(thread, guest);
  const { data, error } = await guest.client.rpc(
    "get_accessible_chat_thread_with_references",
    {
      p_thread_id: thread,
    },
  );
  expect(error).toBeNull();
  expect(data).toContainEqual({
    payload: expect.objectContaining({
      id: highlightId,
      target_id: secondPage,
    }),
  });
});

it("includes the shared page only while the note reader has access to it", async () => {
  const { backend, secondNote, secondPage, highlightId, share } =
    await highlightTheSamePassage();
  const guest = await backend.createUser();
  await share(secondNote, guest);
  const readHighlight = async () => {
    const { data, error } = await guest.client.rpc(
      "get_annotation_relationship_context",
      { p_annotation_ids: [secondNote] },
    );
    expect(error).toBeNull();
    const link = data?.find((row) => row.referenced_content_id === highlightId);
    expect(link?.referenced_payload).toMatchObject({ id: highlightId });
    return link?.referenced_payload;
  };
  expect(await readHighlight()).not.toHaveProperty("target_id");
  await share(secondPage, guest);
  expect(await readHighlight()).toMatchObject({
    target_id: secondPage,
    target_entity: { id: secondPage },
  });
  await backend.db.query(
    `update public.shared_resource_grants g set revoked_at = now()
     from public.shared_resources r where r.id = g.shared_resource_id
       and r.resource_id = $1 and g.grantee_user_id = $2`,
    [secondPage, guest.id],
  );
  expect(JSON.stringify(await readHighlight())).not.toContain(secondPage);
});

it("keeps a page grant private when the author shares a social note", async () => {
  const {
    backend,
    first,
    firstPage,
    second,
    secondNote,
    secondPage,
    highlightId,
    share,
  } = await highlightTheSamePassage();
  const reader = await backend.createUser();
  // Only the first person's page remains linked. The author of the second
  // note can still open that page through a grant.
  await backend.db.query(
    "delete from public.content_entities_relationships where source_id = $1 and target_id = $2",
    [highlightId, secondPage],
  );
  await share(firstPage, second, first);
  await share(secondNote, reader);
  const read = async () => {
    const { data, error } = await reader.client.rpc(
      "get_social_page_annotations",
      {
        p_content_entity_ids: [secondNote],
        p_include_relationships: true,
      },
    );
    expect(error).toBeNull();
    const items = (data ?? []).filter(
      (row) => row.content_entity_id === highlightId,
    );
    const references = (data ?? []).filter(
      (row) =>
        row.source_annotation_id === secondNote &&
        row.referenced_content_id === highlightId,
    );
    expect(items.length).toBeGreaterThan(0);
    expect(references.length).toBeGreaterThan(0);
    return [
      ...items.map((row) => row.payload),
      ...references.map((row) => row.referenced_payload),
    ];
  };
  for (const payload of await read()) {
    expect(payload).toMatchObject({ id: highlightId });
    expect(payload).not.toHaveProperty("target_id");
    expect(payload).not.toHaveProperty("target_entity");
  }
  await share(firstPage, reader, first);
  for (const payload of await read()) {
    expect(payload).toMatchObject({
      id: highlightId,
      target_id: firstPage,
      target_entity: { id: firstPage },
    });
  }
});
