import { randomUUID } from "node:crypto";
import { expect, it, onTestFinished } from "vitest";
import { PageInteractionsStorage } from "@app/common/features/page-interactions/storage/page-interactions-storage";
import {
  createDataClient,
  createTestBackend,
  type TestBackend,
  type TestUser,
} from "../../core/tests/api";
import { saveRecordedPost } from "../../core/tests/test-recorded-posts";
import quoteCapture from "../../twitter/testing/preview-seeds/oli_tools/tweet-2032333039456670202.json";

const recordedQuote = quoteCapture.result.tweetResult.result;
const recordedOriginal = recordedQuote.quoted_status_result.result;

function uniquePostId(): string {
  return `${Date.now()}${Math.floor(Math.random() * 1_000_000)
    .toString()
    .padStart(6, "0")}`;
}

async function setup() {
  const backend = await createTestBackend();
  const createdIds: string[] = [];
  onTestFinished(async () => {
    try {
      if (createdIds.length > 0) {
        await backend.db.query(
          "delete from public.content_entities where id = any($1::uuid[])",
          [createdIds],
        );
      }
    } finally {
      await backend.close();
    }
  });
  return { backend, createdIds };
}

async function saveUnownedTweet(params: {
  backend: TestBackend;
  user: TestUser;
  text: string;
  quoteTweet?: string;
  waitForIndexing?: boolean;
}): Promise<string> {
  const saved = await params.backend.callFunction<{ entity: { id: string } }>(
    "save-content-entity",
    {
      as: params.user,
      body: {
        data: {
          type: "twitter",
          external_id: uniquePostId(),
          text: params.text,
          ...(params.quoteTweet ? { quote_tweet: params.quoteTweet } : {}),
        },
        skipFetchHydration: true,
        ...(params.waitForIndexing
          ? { waitForIndexing: true }
          : { skipEnrichmentScheduling: true }),
      },
    },
  );
  expect(saved.status, JSON.stringify(saved.body)).toBe(200);
  expect(saved.body.entity.id).toBeTruthy();
  return saved.body.entity.id;
}

async function grantSharedViewForContentType(params: {
  backend: TestBackend;
  owner: TestUser;
  viewer: TestUser;
  contentType: "twitter" | "linkedin";
}): Promise<void> {
  const view = await params.backend.callFunction<{ view: { id: string } }>(
    "create-view",
    {
      as: params.owner,
      body: {
        title: `Shared ${params.contentType} view`,
        scope: {
          version: 1,
          expression: {
            type: "contentType",
            contentType: params.contentType,
          },
        },
      },
    },
  );
  expect(view.status, JSON.stringify(view.body)).toBe(200);
  await params.backend.db.query(
    `with resource as (
       insert into public.shared_resources
         (owner_user_id, resource_type, view_id, access_mode)
       values ($1, 'view', $2, 'granted')
       returning id
     )
     insert into public.shared_resource_grants
       (shared_resource_id, grantee_user_id, role)
     select id, $3, 'viewer' from resource`,
    [params.owner.id, view.body.view.id, params.viewer.id],
  );
}

async function grantDirectLibraryShare(params: {
  backend: TestBackend;
  owner: TestUser;
  viewer: TestUser;
  contentId: string;
}): Promise<void> {
  await params.backend.db.query(
    `with resource as (
       insert into public.shared_resources
         (owner_user_id, resource_type, resource_id, access_mode)
       values ($1, 'library_entry', $2, 'granted')
       returning id
     )
     insert into public.shared_resource_grants
       (shared_resource_id, grantee_user_id, role)
     select id, $3, 'viewer' from resource`,
    [params.owner.id, params.contentId, params.viewer.id],
  );
}

async function readDirectAndNonPrivateIds(user: TestUser, ids: string[]) {
  const storage = new PageInteractionsStorage({ storage: user.client });
  const [direct, nonPrivate] = await Promise.all([
    storage.getDirectContentEntitiesByIds(ids, { user_id: user.id }),
    storage.getNonPrivateContentEntitiesByIds(ids, { user_id: user.id }),
  ]);
  return {
    directIds: direct.map((entity) => entity.id),
    nonPrivateIds: nonPrivate.map((entity) => entity.id),
  };
}

it("lets the saver and share readers read an unowned quoted tweet while hiding it from strangers", async () => {
  const { backend, createdIds } = await setup();
  const [alice, bob, carol, dave, publicReader] = await Promise.all([
    backend.createUser(),
    backend.createUser(),
    backend.createUser(),
    backend.createUser(),
    backend.createUser(),
  ]);

  const quotedId = await saveUnownedTweet({
    backend,
    user: alice,
    text: recordedOriginal.legacy.full_text,
  });
  createdIds.push(quotedId);

  const quotingId = await saveUnownedTweet({
    backend,
    user: alice,
    text: recordedQuote.legacy.full_text,
    quoteTweet: quotedId,
  });
  createdIds.push(quotingId);

  await backend.db.query(
    "delete from public.user_content_entities where user_id=$1 and content_id=$2",
    [alice.id, quotedId],
  );
  const stored = (
    await backend.db.query<{
      id: string;
      user_id: string | null;
      in_alice_library: boolean;
    }>(
      `select ce.id,
              ce.user_id,
              exists (
                select 1 from public.user_content_entities ul
                 where ul.user_id = $2 and ul.content_id = ce.id
              ) as in_alice_library
         from public.content_entities ce
        where ce.id = $1`,
      [quotedId, alice.id],
    )
  ).rows;
  expect(stored).toEqual([
    { id: quotedId, user_id: null, in_alice_library: false },
  ]);

  expect(await readDirectAndNonPrivateIds(alice, [quotedId])).toEqual({
    directIds: [quotedId],
    nonPrivateIds: [quotedId],
  });

  await grantDirectLibraryShare({
    backend,
    owner: alice,
    viewer: bob,
    contentId: quotingId,
  });
  await grantSharedViewForContentType({
    backend,
    owner: alice,
    viewer: carol,
    contentType: "twitter",
  });

  expect(await readDirectAndNonPrivateIds(bob, [quotedId])).toEqual({
    directIds: [quotedId],
    nonPrivateIds: [quotedId],
  });
  expect(await readDirectAndNonPrivateIds(carol, [quotedId])).toEqual({
    directIds: [quotedId],
    nonPrivateIds: [quotedId],
  });

  expect(await readDirectAndNonPrivateIds(dave, [quotedId])).toEqual({
    directIds: [],
    nonPrivateIds: [],
  });
  expect(
    (
      await dave.client
        .from("content_entities")
        .select("id")
        .eq("type", "twitter")
        .eq("id", quotedId)
    ).data,
  ).toEqual([]);
  const daveAccessible = await backend.db.query<{ ids: string[] }>(
    "select public.memex_accessible_content_ids($1::uuid, $2::uuid[]) as ids",
    [dave.id, [quotedId]],
  );
  expect(daveAccessible.rows[0]?.ids).toEqual([]);

  await backend.db.query(
    `insert into public.shared_resources
       (owner_user_id, resource_type, resource_id, access_mode)
     values ($1, 'library_entry', $2, 'public')`,
    [alice.id, quotingId],
  );
  expect(await readDirectAndNonPrivateIds(publicReader, [quotedId])).toEqual({
    directIds: [quotedId],
    nonPrivateIds: [quotedId],
  });
});

it("keeps quoted tweet access for share readers after indexing and after the saver removes the quoted post", async () => {
  const { backend, createdIds } = await setup();
  const [alice, bob, carol, dave] = await Promise.all([
    backend.createUser(),
    backend.createUser(),
    backend.createUser(),
    backend.createUser(),
  ]);

  const quotedId = await saveUnownedTweet({
    backend,
    user: alice,
    text: recordedOriginal.legacy.full_text,
    waitForIndexing: true,
  });
  createdIds.push(quotedId);

  const quotingId = await saveRecordedPost(backend, alice, {
    external_id: uniquePostId(),
    text: recordedQuote.legacy.full_text,
    quote_tweet: quotedId,
  });
  createdIds.push(quotingId);

  await grantDirectLibraryShare({
    backend,
    owner: alice,
    viewer: bob,
    contentId: quotingId,
  });
  await grantSharedViewForContentType({
    backend,
    owner: alice,
    viewer: carol,
    contentType: "twitter",
  });

  const removed = await backend.callFunction("delete-content-entity", {
    as: alice,
    body: { kind: "page", pageId: quotedId },
  });
  expect(removed.status, JSON.stringify(removed.body)).toBe(200);

  for (const reader of [alice, bob, carol]) {
    expect(await readDirectAndNonPrivateIds(reader, [quotedId])).toEqual({
      directIds: [quotedId],
      nonPrivateIds: [quotedId],
    });
  }
  expect(await readDirectAndNonPrivateIds(dave, [quotedId])).toEqual({
    directIds: [],
    nonPrivateIds: [],
  });
}, 120_000);

it("limits quote access to one level and handles quote cycles and owned targets safely", async () => {
  const { backend, createdIds } = await setup();
  const [alice, bob, dave] = await Promise.all([
    backend.createUser(),
    backend.createUser(),
    backend.createUser(),
  ]);

  const tweetA = randomUUID();
  const tweetB = randomUUID();
  const tweetC = randomUUID();
  const cycleX = randomUUID();
  const cycleY = randomUUID();
  const selfQuoted = randomUUID();
  const ownedTarget = randomUUID();
  const quotingOwned = randomUUID();
  createdIds.push(
    tweetA,
    tweetB,
    tweetC,
    cycleX,
    cycleY,
    selfQuoted,
    ownedTarget,
    quotingOwned,
  );

  await backend.db.query(
    `insert into public.content_entities (id, type, user_id, external_id, metadata)
     values
       ($1::uuid, 'twitter', null, $9, jsonb_build_object('text', 'C')),
       ($2::uuid, 'twitter', null, $10, jsonb_build_object('text', 'B', 'quote_tweet', $1::text)),
       ($3::uuid, 'twitter', null, $11, jsonb_build_object('text', 'A', 'quote_tweet', $2::text)),
       ($4::uuid, 'twitter', null, $12, jsonb_build_object('text', 'X', 'quote_tweet', $5::text)),
       ($5::uuid, 'twitter', null, $13, jsonb_build_object('text', 'Y', 'quote_tweet', $4::text)),
       ($6::uuid, 'twitter', null, $14, jsonb_build_object('text', 'Self', 'quote_tweet', $6::text)),
       ($7::uuid, 'twitter', $17::uuid, $15, jsonb_build_object('text', 'Owned target')),
       ($8::uuid, 'twitter', null, $16, jsonb_build_object('text', 'Quoting owned', 'quote_tweet', $7::text))`,
    [
      tweetC,
      tweetB,
      tweetA,
      cycleX,
      cycleY,
      selfQuoted,
      ownedTarget,
      quotingOwned,
      `chain-c-${tweetC}`,
      `chain-b-${tweetB}`,
      `chain-a-${tweetA}`,
      `cycle-x-${cycleX}`,
      `cycle-y-${cycleY}`,
      `self-${selfQuoted}`,
      `owned-${ownedTarget}`,
      `quoting-owned-${quotingOwned}`,
      alice.id,
    ],
  );
  await backend.db.query(
    `insert into public.user_content_entities (user_id, content_id, content_type)
     values ($1, $2, 'twitter'), ($3, $4, 'twitter')`,
    [alice.id, tweetA, bob.id, quotingOwned],
  );

  expect(await readDirectAndNonPrivateIds(alice, [tweetB, tweetC])).toEqual({
    directIds: [tweetB],
    nonPrivateIds: [tweetB],
  });
  expect(
    await readDirectAndNonPrivateIds(dave, [cycleX, cycleY, selfQuoted]),
  ).toEqual({
    directIds: [],
    nonPrivateIds: [],
  });
  expect(await readDirectAndNonPrivateIds(bob, [ownedTarget])).toEqual({
    directIds: [],
    nonPrivateIds: [],
  });
});

it("lets the saver and share readers read an unowned quoted LinkedIn post while hiding it from strangers", async () => {
  const { backend, createdIds } = await setup();
  const [alice, bob, carol, dave] = await Promise.all([
    backend.createUser(),
    backend.createUser(),
    backend.createUser(),
    backend.createUser(),
  ]);

  const quotedId = randomUUID();
  const quotingId = randomUUID();
  createdIds.push(quotedId, quotingId);
  await backend.db.query(
    `insert into public.content_entities (id, type, user_id, external_id, metadata)
     values
       ($1::uuid, 'linkedin', null, $3, jsonb_build_object('text', 'Original LinkedIn post text.')),
       ($2::uuid, 'linkedin', null, $4, jsonb_build_object(
         'text', 'Commentary quoting the LinkedIn post.',
         'quote_post', $1::text
       ))`,
    [
      quotedId,
      quotingId,
      `linkedIn:urn:li:activity:${uniquePostId()}`,
      `linkedIn:urn:li:activity:${uniquePostId()}`,
    ],
  );
  await backend.db.query(
    `insert into public.user_content_entities (user_id, content_id, content_type)
     values ($1, $2, 'linkedin')`,
    [alice.id, quotingId],
  );

  await grantDirectLibraryShare({
    backend,
    owner: alice,
    viewer: bob,
    contentId: quotingId,
  });
  await grantSharedViewForContentType({
    backend,
    owner: alice,
    viewer: carol,
    contentType: "linkedin",
  });

  for (const reader of [alice, bob, carol]) {
    expect(await readDirectAndNonPrivateIds(reader, [quotedId])).toEqual({
      directIds: [quotedId],
      nonPrivateIds: [quotedId],
    });
  }
  expect(await readDirectAndNonPrivateIds(dave, [quotedId])).toEqual({
    directIds: [],
    nonPrivateIds: [],
  });
});

it("keeps anonymous reads empty and lets library readers read unowned PDF image selectors", async () => {
  const { backend, createdIds } = await setup();
  const [alice, stranger] = await Promise.all([
    backend.createUser(),
    backend.createUser(),
  ]);

  const pdfId = randomUUID();
  const imageSelectorId = randomUUID();
  createdIds.push(pdfId, imageSelectorId);
  await backend.db.query(
    `insert into public.content_entities (id, type, user_id, external_id, metadata)
     values
       ($1, 'pdf', null, $3, '{"title":"Paper with figure","page_count":1}'),
       ($2, 'selector', null, $4, jsonb_build_object(
         'selector_type', 'image',
         'asset_type', 'extracted_raster',
         'target_id', $1::text
       ))`,
    [pdfId, imageSelectorId, `pdf-${pdfId}`, `pdf-img-${imageSelectorId}`],
  );
  await backend.db.query(
    `insert into public.content_entities_relationships (source_id, target_id, relationship_type)
     values ($1, $2, 'selector')`,
    [imageSelectorId, pdfId],
  );
  await backend.db.query(
    `insert into public.user_content_entities (user_id, content_id, content_type)
     values ($1, $2, 'pdf')`,
    [alice.id, pdfId],
  );

  const anonClient = createDataClient(backend.stack, {
    key: backend.stack.publishableKey,
  });
  const anonRead = await anonClient
    .from("content_entities")
    .select("id")
    .in("id", [pdfId, imageSelectorId]);
  expect(anonRead.error).toBeNull();
  expect(anonRead.data).toEqual([]);

  // Direct helper calls cannot ask about another user or invoke the private base helper.
  const helperMeta = await backend.db.query<{
    proname: string;
    arg_types: string;
    authenticated_exec: boolean;
    anon_exec: boolean;
  }>(
    `select p.proname,
            pg_get_function_identity_arguments(p.oid) as arg_types,
            has_function_privilege('authenticated', p.oid, 'execute') as authenticated_exec,
            has_function_privilege('anon', p.oid, 'execute') as anon_exec
       from pg_proc p
       join pg_namespace n on n.oid = p.pronamespace
      where (n.nspname = 'memex' and p.proname = 'can_read_quoted_post')
         or (n.nspname = 'private' and p.proname = 'memex_direct_accessible_content_ids')
      order by p.proname`,
  );
  expect(helperMeta.rows).toEqual([
    {
      proname: "can_read_quoted_post",
      arg_types: "p_content_id uuid, p_content_type content_entity_type",
      authenticated_exec: true,
      anon_exec: true,
    },
    {
      proname: "memex_direct_accessible_content_ids",
      arg_types:
        "p_user_id uuid, p_content_ids uuid[], p_include_library boolean",
      authenticated_exec: false,
      anon_exec: false,
    },
  ]);

  const aliceSelectors = await new PageInteractionsStorage({
    storage: alice.client,
  }).getSelectorsByEntityIds([pdfId], alice.id);
  expect(Object.keys(aliceSelectors[pdfId] ?? {})).toEqual([imageSelectorId]);

  const strangerSelectors = await new PageInteractionsStorage({
    storage: stranger.client,
  }).getSelectorsByEntityIds([pdfId], stranger.id);
  expect(Object.keys(strangerSelectors[pdfId] ?? {})).toEqual([]);
});

it("ignores owned rows that quote an unowned post and blocks direct foreign library or unowned-selector links", async () => {
  const { backend, createdIds } = await setup();
  const [owner, other] = await Promise.all([
    backend.createUser(),
    backend.createUser(),
  ]);
  function newId() {
    const id = randomUUID();
    createdIds.push(id);
    return id;
  }
  const insTweetTarget = newId();
  const insLiTarget = newId();
  const updTweetTarget = newId();
  const updLiTarget = newId();
  const unownedPdfId = newId();
  const unownedSelId = newId();
  const updOwnedTweet = newId();
  const updOwnedLi = newId();

  await backend.db.query(
    `insert into public.content_entities (id, type, user_id, external_id, metadata) values
      ($1::uuid,'twitter',null,$7,'{"text":"t1"}'), ($2::uuid,'linkedin',null,$8,'{"text":"l1"}'),
      ($3::uuid,'twitter',null,$9,'{"text":"t2"}'), ($4::uuid,'linkedin',null,$10,'{"text":"l2"}'),
      ($5::uuid,'pdf',null,$11,'{"title":"p","page_count":1}'),
      ($6::uuid,'selector',null,$12,jsonb_build_object('selector_type','text_selector','target_id',$5::text))`,
    [
      insTweetTarget,
      insLiTarget,
      updTweetTarget,
      updLiTarget,
      unownedPdfId,
      unownedSelId,
      `u1-${insTweetTarget}`,
      `u2-${insLiTarget}`,
      `u3-${updTweetTarget}`,
      `u4-${updLiTarget}`,
      `u5-${unownedPdfId}`,
      `u6-${unownedSelId}`,
    ],
  );
  await backend.db.query(
    `insert into public.user_content_entities (user_id, content_id, content_type)
     values ($1,$2,'twitter'),($1,$3,'linkedin'),($1,$4,'twitter'),($1,$5,'linkedin'),($1,$6,'pdf')`,
    [
      owner.id,
      insTweetTarget,
      insLiTarget,
      updTweetTarget,
      updLiTarget,
      unownedPdfId,
    ],
  );

  for (const [type, key, insertTarget, updateTarget, ownedId] of [
    ["twitter", "quote_tweet", insTweetTarget, updTweetTarget, updOwnedTweet],
    ["linkedin", "quote_post", insLiTarget, updLiTarget, updOwnedLi],
  ] as const) {
    const insertId = newId();
    const inserted = await other.client.from("content_entities").insert([
      {
        id: insertId,
        type,
        user_id: other.id,
        external_id: insertId,
        metadata: { [key]: insertTarget },
      },
      {
        id: ownedId,
        type,
        user_id: other.id,
        external_id: ownedId,
        metadata: {},
      },
    ]);
    expect(inserted.error).toBeNull();
    expect(await readDirectAndNonPrivateIds(other, [insertTarget])).toEqual({
      directIds: [],
      nonPrivateIds: [],
    });
    const updated = await other.client
      .from("content_entities")
      .update({ metadata: { [key]: updateTarget } })
      .eq("id", ownedId)
      .select("id");
    expect(updated.error).toBeNull();
    expect(updated.data).toEqual([{ id: ownedId }]);
  }

  const allTargets = [insTweetTarget, insLiTarget, updTweetTarget, updLiTarget];
  expect(await readDirectAndNonPrivateIds(other, allTargets)).toEqual({
    directIds: [],
    nonPrivateIds: [],
  });
  expect(
    (
      await backend.db.query<{ ids: string[] }>(
        "select public.memex_accessible_content_ids($1::uuid, $2::uuid[]) as ids",
        [other.id, allTargets],
      )
    ).rows[0]?.ids,
  ).toEqual([]);

  expect(
    (
      await other.client.from("user_content_entities").insert({
        user_id: other.id,
        content_id: unownedPdfId,
        content_type: "pdf",
      })
    ).error?.code,
  ).toBe("42501");
  expect(
    (
      await other.client.from("content_entities_relationships").insert({
        source_id: unownedSelId,
        target_id: updOwnedTweet,
        relationship_type: "selector",
      })
    ).error?.code,
  ).toBe("42501");
});
