/**
 * Backend entries: `get-content-entities` and `execute-action` with
 * `includeTranscript: true`. Outside-library reads follow library and share
 * access, while unowned public social video posts stay open for the unsaved
 * sidebar transcript flow.
 */
import { randomUUID } from "node:crypto";
import { expect, it, onTestFinished } from "vitest";
import { CONTENT_BODIES_STORAGE_BUCKET } from "@app/common/features/content-bodies/types";
import type { Database } from "@app/common/features/core/database/database.types";
import { ContentBodyStorage } from "../../content-bodies/storage/content-body-storage";
import {
  createTestBackend,
  openTestObjectStorage,
  type TestUser,
} from "../../core/tests/api";
import recordedVideoTweet from "../../twitter/testing/preview-seeds/oli_tools/tweet-2003467669782032737.json";
import recordedVideoTranscript from "../../twitter/testing/preview-seeds/oli_tools/tweet-2003467669782032737.cloudflare-transcription.json";

type ContentType = Database["public"]["Enums"]["content_entity_type"];

async function setup() {
  const backend = await createTestBackend();
  const objectAccess = openTestObjectStorage(backend.stack);
  const createdIds: string[] = [];
  const uploadedBodyPaths: string[] = [];
  onTestFinished(async () => {
    try {
      if (uploadedBodyPaths.length > 0) {
        await objectAccess.objectStorage.remove({
          bucket: CONTENT_BODIES_STORAGE_BUCKET,
          paths: uploadedBodyPaths,
        });
      }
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
  const [owner, other] = await Promise.all([
    backend.createUser(),
    backend.createUser(),
  ]);

  const addItem = async (params: {
    type: ContentType;
    ownerUserId?: string | null;
    metadata?: Record<string, unknown>;
    saveFor?: TestUser[];
  }) => {
    const id = randomUUID();
    createdIds.push(id);
    await backend.db.query(
      `insert into public.content_entities (id, type, user_id, external_id, metadata)
       values ($1, $2, $3, $4, $5)`,
      [
        id,
        params.type,
        params.ownerUserId ?? null,
        `transcript-${params.type}-${id}`,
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

  return {
    backend,
    objectAccess,
    uploadedBodyPaths,
    owner,
    other,
    createdIds,
    addItem,
  };
}

it("checks access before outside-library transcript reads and blocks closed types", async () => {
  const { backend, owner, other, addItem } = await setup();
  const pdfId = await addItem({
    type: "pdf",
    metadata: { title: "Private paper", page_count: 1 },
  });
  const bookId = await addItem({
    type: "book",
    metadata: { title: "Private book" },
  });
  const audiobookId = await addItem({
    type: "audiobook",
    metadata: { title: "Private audiobook" },
  });
  const webId = await addItem({
    type: "web",
    metadata: { title: "Private web", public_web_scope: "shared-public-web" },
  });
  const youtubeId = await addItem({
    type: "youtube",
    metadata: { title: "Unshared video" },
  });
  const ownedTweetId = await addItem({
    type: "twitter",
    ownerUserId: owner.id,
    metadata: { text: "Owned tweet" },
  });

  const closedIds = [
    pdfId,
    bookId,
    audiobookId,
    webId,
    youtubeId,
    ownedTweetId,
  ];

  const direct = await backend.callFunction<Array<{ id: string }>>(
    "get-content-entities",
    {
      as: other,
      body: { contentIds: closedIds, includeTranscript: true },
    },
  );
  expect(direct.status).toBe(200);
  expect(direct.body).toEqual([]);

  const agentEntities = await backend.callFunction<{
    output: Array<{ id: string }>;
  }>("execute-action", {
    as: other,
    body: {
      actionId: "library.get_entities",
      input: { contentIds: closedIds },
    },
  });
  expect(agentEntities.status, JSON.stringify(agentEntities.body)).toBe(200);
  expect(agentEntities.body.output).toEqual([]);

  for (const closedId of [pdfId, bookId, audiobookId, webId, youtubeId]) {
    const agentTranscript = await backend.callFunction<{ output: unknown }>(
      "execute-action",
      {
        as: other,
        body: {
          actionId: "library.get_transcript",
          input: { contentId: closedId },
        },
      },
    );
    expect(agentTranscript.status, JSON.stringify(agentTranscript.body)).toBe(
      200,
    );
    expect(agentTranscript.body.output).toBeNull();
  }

  // Granting access opens the shared items for transcript and agent reads.
  const share = await backend.callFunction<{ sharedResourceId: string }>(
    "ensure-shared-library-entry-link",
    {
      as: owner,
      body: { contentId: pdfId, accessMode: "public_link_contribute" },
    },
  );
  expect(share.status).toBe(200);
  await backend.db.query(
    `insert into public.shared_resource_grants (shared_resource_id, grantee_user_id, role)
     values ($1, $2, 'viewer')`,
    [share.body.sharedResourceId, other.id],
  );

  const view = await backend.callFunction<{ view: { id: string } }>(
    "create-view",
    {
      as: owner,
      body: {
        title: "Shared videos",
        scope: {
          version: 1,
          expression: { type: "contentType", contentType: "youtube" },
        },
      },
    },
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

  const afterShare = await backend.callFunction<Array<{ id: string }>>(
    "get-content-entities",
    {
      as: other,
      body: { contentIds: closedIds, includeTranscript: true },
    },
  );
  expect(afterShare.status).toBe(200);
  expect(afterShare.body.map((entity) => entity.id)).toEqual([
    pdfId,
    youtubeId,
  ]);

  const sharedTranscript = await backend.callFunction<{
    output: { id: string } | null;
  }>("execute-action", {
    as: other,
    body: {
      actionId: "library.get_transcript",
      input: { contentId: youtubeId },
    },
  });
  expect(sharedTranscript.status).toBe(200);
  expect(sharedTranscript.body.output?.id).toBe(youtubeId);
});

it("keeps unsaved unowned public social video posts open for sidebar transcript reads", async () => {
  const {
    backend,
    objectAccess,
    uploadedBodyPaths,
    other,
    createdIds,
    addItem,
  } = await setup();
  const socialTypes = [
    "twitter",
    "tiktok",
    "instagram",
    "facebook",
    "linkedin",
    "reddit",
  ] as const;
  const socialIds: string[] = [];
  for (const type of socialTypes) {
    socialIds.push(
      await addItem({
        type,
        metadata: { text: `Public ${type} post` },
      }),
    );
  }

  const read = await backend.callFunction<Array<{ id: string }>>(
    "get-content-entities",
    {
      as: other,
      body: { contentIds: socialIds, includeTranscript: true },
    },
  );
  expect(read.status).toBe(200);
  expect(read.body.map((entity) => entity.id)).toEqual(socialIds);

  const withHtml = await backend.callFunction<Array<{ id: string }>>(
    "get-content-entities",
    {
      as: other,
      body: {
        contentIds: socialIds,
        includeTranscript: true,
        includeHtml: true,
      },
    },
  );
  expect(withHtml.status).toBe(200);
  expect(withHtml.body).toEqual([]);

  // Real sidebar flow: save a recorded video post with skipUserLibrary: true,
  // store its offloaded transcript, then read the hydrated segments.
  const tweetText =
    recordedVideoTweet.result.tweetResult.result.legacy.full_text;
  const externalId = `${Date.now()}${Math.floor(Math.random() * 10000)}`;
  const savedPost = await backend.callFunction<{ entity: { id: string } }>(
    "save-content-entity",
    {
      as: other,
      body: {
        data: {
          type: "twitter",
          external_id: externalId,
          text: tweetText,
        },
        skipFetchHydration: true,
        skipUserLibrary: true,
        skipEnrichmentScheduling: true,
      },
    },
  );
  expect(savedPost.status, JSON.stringify(savedPost.body)).toBe(200);
  const savedPostId = savedPost.body.entity.id;
  createdIds.push(savedPostId);
  const libraryRows = await backend.db.query(
    `select id from public.user_content_entities
      where user_id = $1 and content_id = $2`,
    [other.id, savedPostId],
  );
  expect(libraryRows.rows).toEqual([]);

  const contentBodies = new ContentBodyStorage(objectAccess);
  const expectedSegments = recordedVideoTranscript.segments.map((segment) => ({
    start: segment.start,
    end: segment.end,
    text: segment.text,
    speakerId: segment.speakerId,
  }));
  const offloadedMetadata = await contentBodies.offloadMetadataBodies(
    savedPostId,
    {
      text: tweetText,
      media: [
        {
          type: "video",
          transcript: { en: expectedSegments },
        },
      ],
    },
  );
  const offloadedMedia = Array.isArray(offloadedMetadata.media)
    ? offloadedMetadata.media
    : [];
  for (const entry of offloadedMedia) {
    const refPath = (entry as { transcript_ref?: { path?: unknown } } | null)
      ?.transcript_ref?.path;
    if (typeof refPath === "string") uploadedBodyPaths.push(refPath);
  }
  expect(uploadedBodyPaths).toHaveLength(1);
  await backend.db.query(
    `update public.content_entities
        set metadata = metadata || $2::jsonb
      where id = $1`,
    [savedPostId, JSON.stringify(offloadedMetadata)],
  );

  const sidebarRead = await backend.callFunction<
    Array<{
      id: string;
      media?: Array<{
        type?: string;
        transcript?: { en?: typeof expectedSegments };
      }>;
    }>
  >("get-content-entities", {
    as: other,
    body: { contentIds: [savedPostId], includeTranscript: true },
  });
  expect(sidebarRead.status).toBe(200);
  expect(sidebarRead.body).toHaveLength(1);
  expect(sidebarRead.body[0]?.id).toBe(savedPostId);
  expect(sidebarRead.body[0]?.media?.[0]?.transcript?.en).toEqual(
    expectedSegments,
  );
});
