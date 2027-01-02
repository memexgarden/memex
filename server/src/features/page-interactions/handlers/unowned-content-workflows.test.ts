/**
 * Backend entries and Postgres RLS: shared content workflows keep working
 * when items without an owner follow the library and shares.
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, it, onTestFinished, vi } from "vitest";
import { mapSharedContentIdDeterministic } from "@app/common/features/core/utils/content/content-id-policy";
import type { PreparePdfSourceUploadOutput } from "@app/common/features/page-interactions/handlers/types";
import {
  createTestBackend,
  openTestObjectStorage,
  requestJson,
  type TestBackend,
  type TestUser,
} from "../../core/tests/api";
import { saveRecordedPost } from "../../core/tests/test-recorded-posts";
import { setupStoredPageSaves, TIMEOUT_MS } from "./test-stored-page-saves";

const SAMPLE_PDF = readFileSync(
  new URL("../testing/pdf-fixtures/2406.00693v2/source.pdf", import.meta.url),
);

async function uploadPdfForUser(params: {
  backend: TestBackend;
  user: TestUser;
  bytes: Buffer;
  fileName: string;
}) {
  const prepared =
    await params.backend.callFunction<PreparePdfSourceUploadOutput>(
      "prepare-pdf-source-upload",
      {
        as: params.user,
        body: { sourceFileName: params.fileName },
      },
    );
  expect(prepared.status, JSON.stringify(prepared.body)).toBe(200);
  const { bucket, storagePath, signedUploadUrl } = prepared.body;

  const form = new FormData();
  form.append("cacheControl", "3600");
  form.append(
    "",
    new Blob([new Uint8Array(params.bytes)], { type: "application/pdf" }),
  );
  const uploaded = await requestJson<{ code?: string }>(signedUploadUrl, {
    method: "PUT",
    headers: { "x-upsert": "true" },
    body: form,
  });
  expect(uploaded.status, JSON.stringify(uploaded.body)).toBe(200);

  const saved = await params.backend.callFunction<{
    entity: { id: string; type: string };
  }>("save-content-entity", {
    as: params.user,
    body: {
      data: { type: "pdf", title: params.fileName },
      pdfSourceStorage: { bucket, storagePath },
      skipEnrichmentScheduling: true,
    },
  });
  expect(saved.status, JSON.stringify(saved.body)).toBe(200);
  return {
    contentId: saved.body.entity.id,
    bucket,
    storagePath,
  };
}

it(
  "reuses one PDF across two uploads, lets both read pages, and keeps it when the first removes it",
  async () => {
    const backend = await createTestBackend();
    const { objectStorage } = openTestObjectStorage(backend.stack);
    const uploadedTargets: Array<{ bucket: string; path: string }> = [];
    let createdPdfId: string | null = null;
    onTestFinished(async () => {
      try {
        if (createdPdfId) {
          await objectStorage.remove({
            bucket: "pdf-assets",
            paths: [
              `sources/${createdPdfId}.pdf`,
              `${createdPdfId}/${createdPdfId}.pdf`,
              `${createdPdfId}/cover.png`,
            ],
          });
          await backend.db.query(
            "delete from public.content_entities where id = $1",
            [createdPdfId],
          );
        }
        for (const target of uploadedTargets) {
          await objectStorage.remove({
            bucket: target.bucket,
            paths: [target.path],
          });
        }
      } finally {
        await backend.close();
      }
    });

    const [alice, bob, stranger] = await Promise.all([
      backend.createUser(),
      backend.createUser(),
      backend.createUser(),
    ]);
    const pdfBytes = Buffer.concat([
      SAMPLE_PDF,
      Buffer.from(`\n% memex-workflow-${randomUUID()}\n`, "utf8"),
    ]);

    const first = await uploadPdfForUser({
      backend,
      user: alice,
      bytes: pdfBytes,
      fileName: "shared-paper.pdf",
    });
    createdPdfId = first.contentId;
    uploadedTargets.push({ bucket: first.bucket, path: first.storagePath });

    const jobsAfterFirst = (
      await backend.db.query<{ id: string; source_storage_path: string }>(
        `select id, source_storage_path from public.pdf_ingestion_jobs
          where content_entity_id = $1 order by id`,
        [createdPdfId],
      )
    ).rows;
    expect(jobsAfterFirst).toHaveLength(1);
    const job = jobsAfterFirst[0]!;
    uploadedTargets.push({
      bucket: "pdf-assets",
      path: job.source_storage_path,
    });

    await vi.waitFor(
      async () => {
        const { rows } = await backend.db.query<{ status: string }>(
          "select status from public.pdf_ingestion_jobs where id = $1",
          [job.id],
        );
        expect(rows).toEqual([{ status: "completed" }]);
      },
      { timeout: 60_000, interval: 250 },
    );

    const second = await uploadPdfForUser({
      backend,
      user: bob,
      bytes: pdfBytes,
      fileName: "same-paper-copy.pdf",
    });
    uploadedTargets.push({ bucket: second.bucket, path: second.storagePath });
    expect(second.contentId).toBe(createdPdfId);

    const storedRows = (
      await backend.db.query<{ id: string; user_id: string | null }>(
        "select id, user_id from public.content_entities where id = $1",
        [createdPdfId],
      )
    ).rows;
    expect(storedRows).toEqual([{ id: createdPdfId, user_id: null }]);

    const jobsAfterSecond = (
      await backend.db.query<{ id: string; source_storage_path: string }>(
        `select id, source_storage_path from public.pdf_ingestion_jobs
          where content_entity_id = $1 order by id`,
        [createdPdfId],
      )
    ).rows;
    expect(jobsAfterSecond).toEqual(jobsAfterFirst);

    const aliceEntity = await alice.client
      .from("content_entities")
      .select("id")
      .eq("id", createdPdfId);
    expect(aliceEntity.error).toBeNull();
    expect(aliceEntity.data).toEqual([{ id: createdPdfId }]);

    const alicePages = await alice.client
      .from("pdf_document_pages")
      .select("page_number, text")
      .eq("content_entity_id", createdPdfId)
      .order("page_number", { ascending: true });
    expect(alicePages.error).toBeNull();
    const expectedPages = alicePages.data ?? [];
    expect(expectedPages.map((row) => row.page_number)).toEqual(
      Array.from({ length: 12 }, (_, index) => index + 1),
    );
    expect(
      expectedPages.every((row) => (row.text ?? "").trim().length > 0),
    ).toBe(true);

    const bobEntity = await bob.client
      .from("content_entities")
      .select("id")
      .eq("id", createdPdfId);
    expect(bobEntity.error).toBeNull();
    expect(bobEntity.data).toEqual([{ id: createdPdfId }]);

    const bobPages = await bob.client
      .from("pdf_document_pages")
      .select("page_number, text")
      .eq("content_entity_id", createdPdfId)
      .order("page_number", { ascending: true });
    expect(bobPages.error).toBeNull();
    expect(bobPages.data).toEqual(expectedPages);

    expect(
      (
        await stranger.client
          .from("content_entities")
          .select("id")
          .eq("id", createdPdfId)
      ).data,
    ).toEqual([]);
    expect(
      (
        await stranger.client
          .from("pdf_document_pages")
          .select("page_number")
          .eq("content_entity_id", createdPdfId)
      ).data,
    ).toEqual([]);

    const removed = await backend.callFunction("delete-content-entity", {
      as: alice,
      body: { kind: "page", pageId: createdPdfId },
    });
    expect(removed.status, JSON.stringify(removed.body)).toBe(200);

    expect(
      (
        await alice.client
          .from("content_entities")
          .select("id")
          .eq("id", createdPdfId)
      ).data,
    ).toEqual([]);
    expect(
      (
        await alice.client
          .from("pdf_document_pages")
          .select("page_number")
          .eq("content_entity_id", createdPdfId)
      ).data,
    ).toEqual([]);

    const bobEntityAfter = await bob.client
      .from("content_entities")
      .select("id")
      .eq("id", createdPdfId);
    expect(bobEntityAfter.error).toBeNull();
    expect(bobEntityAfter.data).toEqual([{ id: createdPdfId }]);

    const bobPagesAfter = await bob.client
      .from("pdf_document_pages")
      .select("page_number, text")
      .eq("content_entity_id", createdPdfId)
      .order("page_number", { ascending: true });
    expect(bobPagesAfter.error).toBeNull();
    expect(bobPagesAfter.data).toEqual(expectedPages);
  },
  TIMEOUT_MS,
);

it(
  "reuses a shared web page when a second account saves the same address",
  async () => {
    const backend = await createTestBackend();
    const test = await setupStoredPageSaves(backend);
    const [alice, bob, stranger] = await Promise.all([
      test.newUser(),
      test.newUser(),
      test.newUser(),
    ]);

    const first = await test.savePage(alice);
    const second = await test.savePage(bob);
    expect(second.entity.id).toBe(first.entity.id);

    const { rows } = await backend.db.query<{
      id: string;
      user_id: string | null;
    }>("select id, user_id from public.content_entities where id = $1", [
      first.entity.id,
    ]);
    expect(rows).toEqual([{ id: first.entity.id, user_id: null }]);

    for (const reader of [alice, bob]) {
      const read = await reader.client
        .from("content_entities")
        .select("id")
        .eq("id", first.entity.id);
      expect(read.error).toBeNull();
      expect(read.data).toEqual([{ id: first.entity.id }]);
    }
    expect(
      (
        await stranger.client
          .from("content_entities")
          .select("id")
          .eq("id", first.entity.id)
      ).data,
    ).toEqual([]);
  },
  TIMEOUT_MS,
);

it("reuses a video and a post saved by another account and supports highlights, notes, and tags", async () => {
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
  const [alice, bob, stranger] = await Promise.all([
    backend.createUser(),
    backend.createUser(),
    backend.createUser(),
  ]);

  const videoExternalId = `vid${randomUUID().replace(/-/g, "").slice(0, 8)}`;
  const videoId = await mapSharedContentIdDeterministic({
    type: "youtube",
    externalId: videoExternalId,
  });
  createdIds.push(videoId);
  await backend.db.query(
    `insert into public.content_entities
       (id, type, user_id, external_id, lifecycle_status, metadata)
     values ($1, 'youtube', null, $2, 'enrichment-done', $3)`,
    [
      videoId,
      videoExternalId,
      JSON.stringify({
        url: `https://www.youtube.com/watch?v=${videoExternalId}`,
        title: "Shared talk",
      }),
    ],
  );
  await backend.db.query(
    `insert into public.user_content_entities (user_id, content_id, content_type)
     values ($1, $2, 'youtube')`,
    [alice.id, videoId],
  );

  const videoB = await backend.callFunction<{ entity: { id: string } }>(
    "save-content-entity",
    {
      as: bob,
      body: {
        data: {
          type: "youtube",
          external_id: videoExternalId,
          url: `https://www.youtube.com/watch?v=${videoExternalId}`,
        },
        skipEnrichmentScheduling: true,
      },
    },
  );
  expect(videoB.status, JSON.stringify(videoB.body)).toBe(200);
  expect(videoB.body.entity.id).toBe(videoId);

  const postExternalId = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
  const post = {
    external_id: postExternalId,
    text: "Two accounts can save the same post cleanly.",
  };
  const postId = await saveRecordedPost(backend, alice, post);
  createdIds.push(postId);
  const postIdB = await saveRecordedPost(backend, bob, post);
  expect(postIdB).toBe(postId);

  for (const id of [videoId, postId]) {
    for (const reader of [alice, bob]) {
      const read = await reader.client
        .from("content_entities")
        .select("id")
        .eq("id", id);
      expect(read.error).toBeNull();
      expect(read.data).toEqual([{ id }]);
    }
    expect(
      (await stranger.client.from("content_entities").select("id").eq("id", id))
        .data,
    ).toEqual([]);
  }

  const highlightId = randomUUID();
  const noteId = randomUUID();
  const savedHighlight = await backend.callFunction<{
    entity: { id: string };
  }>("save-content-entity", {
    as: alice,
    body: {
      data: {
        id: highlightId,
        type: "selector",
        selector_type: "text_selector",
        external_id: postExternalId,
        quote: "Two accounts can save",
        target_id: postId,
      },
      skipEnrichmentScheduling: true,
    },
  });
  expect(savedHighlight.status, JSON.stringify(savedHighlight.body)).toBe(200);
  const storedHighlightId = savedHighlight.body.entity.id;
  createdIds.push(storedHighlightId);

  const savedNote = await backend.callFunction("save-content-entity", {
    as: alice,
    body: {
      data: {
        id: noteId,
        type: "annotation",
        text: "Key line",
        content: {
          type: "doc",
          content: [
            {
              type: "memex-reference",
              attrs: { contentId: storedHighlightId },
            },
          ],
        },
      },
      relatedContentIds: [storedHighlightId, postId],
      skipEnrichmentScheduling: true,
    },
  });
  expect(savedNote.status, JSON.stringify(savedNote.body)).toBe(200);

  const tagId = randomUUID();
  await backend.db.query(
    "insert into public.user_tags (id, user_id, name) values ($1, $2, 'reading')",
    [tagId, alice.id],
  );
  const tagInsert = await alice.client
    .from("user_content_entity_tags")
    .insert({ user_id: alice.id, content_entity_id: postId, tag_id: tagId });
  expect(tagInsert.error).toBeNull();

  const aliceHighlight = await alice.client
    .from("content_entities")
    .select("id")
    .eq("id", storedHighlightId);
  expect(aliceHighlight.error).toBeNull();
  expect(aliceHighlight.data).toEqual([{ id: storedHighlightId }]);

  const aliceNote = await alice.client
    .from("content_entities")
    .select("id")
    .eq("id", noteId);
  expect(aliceNote.error).toBeNull();
  expect(aliceNote.data).toEqual([{ id: noteId }]);

  const aliceTag = await alice.client
    .from("user_content_entity_tags")
    .select("tag_id")
    .eq("content_entity_id", postId);
  expect(aliceTag.error).toBeNull();
  expect(aliceTag.data).toEqual([{ tag_id: tagId }]);

  expect(
    (
      await stranger.client
        .from("content_entities")
        .select("id")
        .eq("id", storedHighlightId)
    ).data,
  ).toEqual([]);
});
