/**
 * The vectors of the chunks of one content entity. Storage, the database and
 * the search index are real. Two services are doubles: the model, because each
 * vector costs credits, and Sentry, which records the reports.
 *
 * The texts are from the recorded YouTube video DIa0MYJzM5I. The picture is one
 * that ingestion took from page 4 of "Attention Is All You Need".
 */
import { readFile } from "node:fs/promises";
import { createRuntimeConfig } from "@app/common/features/core/utils/runtime-config";
import { afterAll, beforeAll, expect, onTestFinished, test } from "vitest";
import {
  pointBackendCodeAtNamespace,
  RecordingSentryService,
} from "../../auto-tagging/testing/test-ai-prompt-rules";
import { openObjectStorage } from "../../core/live/object-storage";
import { createTestBackend, type TestBackend } from "../../core/tests/api";
import { createDeterministicEmbedding } from "../../core/tests/test-open-router-responses";
import { runBoundaryEffect } from "../../core/utils/boundary-effect";
import { loadYoutubeTweetReferenceFixture } from "../../youtube/testing/fixtures";
import { QDRANT_DENSE_VECTOR } from "../utils/qdrant-search-types";
import { syncAndEmbedContentEntityEffect } from "./content-entity-embedding-logic";
import { createTestContent } from "./test-indexed-content";

let backend: TestBackend;

beforeAll(async () => {
  backend = await createTestBackend();
  pointBackendCodeAtNamespace(backend);
});

afterAll(() => backend.close());

const { videoInfo, transcriptSegments } = loadYoutubeTweetReferenceFixture();
const TITLE = videoInfo.title;
const [SPOKEN, OTHER_SPOKEN] = transcriptSegments.map(({ text }) => text);
/** A text as chat writes it: with the mark of a source at its end. */
const WITH_REFERENCE = `${SPOKEN} {{ref-1}}`;
const PDF_PICTURE = new URL(
  "../../../../database/seed/object-storage/pdf-assets/0f31ca5d-9734-5273-ac4a-090d208e45dd/images/e3d862e2-4aaa-5b90-87dc-0e7f29636780",
  import.meta.url,
);
const PDF_PICTURE_TEXT =
  "Text: Concat, Scaled Dot-Product Attention, Linear, Q, K, V, h";

function isVectorOf(input: string, stored: number[]) {
  const vector = createDeterministicEmbedding(input);
  const product = (a: number[], b: number[]) =>
    a.reduce((sum, value, index) => sum + value * b[index]!, 0);
  return (
    product(vector, stored) /
      Math.sqrt(product(vector, vector) * product(stored, stored)) >
    0.9999
  );
}

async function createContent(
  chunks: { text: string; type?: string; status?: string }[],
  {
    type = "youtube",
    title = TITLE,
    withoutAnswer,
  }: { type?: string; title?: string; withoutAnswer?: string } = {},
) {
  const content = await createTestContent(backend, type, { title });
  await backend.db.query(
    `insert into public.content_search_chunks
       (content_entity_id, chunk_type, ordinal, text, embedding_status,
        strategy_key, strategy_version)
     select $1, type, n - 1, text, status, 'canonical-chunks', 1
     from unnest($2::text[], $3::text[], $4::text[])
       with ordinality as c(text, type, status, n)`,
    [
      content.contentId,
      chunks.map(({ text }) => text),
      chunks.map((chunk) => chunk.type ?? "text"),
      chunks.map(({ status }) => status ?? "pending"),
    ],
  );
  const { deps, embedded } = content.startProcess(async (input) => {
    if (input === withoutAnswer) throw new Error(`No answer for ${input}`);
  });
  const sentry = new RecordingSentryService();
  deps.services.backendSentry = sentry;
  deps.services.runtimeConfig = createRuntimeConfig({
    environment: {
      useEmulator: true,
      mode: "test",
      publicOrigin: backend.stack.baseUrl,
    },
    localPublicImageFunctionBaseUrl: backend.stack.baseUrl,
  });
  return {
    contentId: content.contentId,
    userId: content.userId,
    deps,
    embedded,
    reported: () => sentry.captured.map(({ options }) => options.context),
    run: (embedPendingChunks = true) =>
      runBoundaryEffect(
        syncAndEmbedContentEntityEffect({
          deps,
          entityId: content.contentId,
          embedPendingChunks,
        }),
      ),
    readChunks: async () => {
      const { rows } = await backend.db.query<{
        id: string;
        text: string;
        status: string;
        error: string | null;
      }>(
        `select id, text, embedding_status as status, embedding_last_error as error
         from public.content_search_chunks
         where content_entity_id = $1 order by ordinal`,
        [content.contentId],
      );
      const points = await backend.qdrantPoints(
        { must: [{ key: "content_id", match: { value: content.contentId } }] },
        [QDRANT_DENSE_VECTOR],
      );
      return rows.map(({ id, ...row }) => {
        const point = points.find((candidate) => candidate.id === id);
        const vector = point?.vector?.[QDRANT_DENSE_VECTOR] as
          number[] | undefined;
        return {
          ...row,
          isInIndex: point !== undefined,
          vectorOf: vector
            ? embedded.filter((input) => isVectorOf(input, vector))
            : null,
        };
      });
    },
  };
}

test("gives each pending chunk with text the vector of its text", async () => {
  const video = await createContent([
    { text: TITLE },
    { text: WITH_REFERENCE },
    { text: "{{ref-2}}" },
    { text: OTHER_SPOKEN!, status: "completed" },
  ]);

  await expect(video.run()).resolves.toEqual({ embeddingUpdated: true });

  expect(video.embedded.toSorted()).toEqual([TITLE, SPOKEN].toSorted());
  expect(await video.readChunks()).toEqual([
    {
      text: TITLE,
      status: "completed",
      error: null,
      isInIndex: true,
      vectorOf: [TITLE],
    },
    {
      text: WITH_REFERENCE,
      status: "completed",
      error: null,
      isInIndex: true,
      vectorOf: [SPOKEN],
    },
    {
      text: "{{ref-2}}",
      status: "skipped",
      error: "empty_embedding_input",
      isInIndex: true,
      vectorOf: null,
    },
    {
      text: OTHER_SPOKEN,
      status: "completed",
      error: null,
      isInIndex: true,
      vectorOf: null,
    },
  ]);
}, 60_000);

test("an image of a PDF gets the vector of its picture", async () => {
  const pdf = await createContent(
    [{ text: PDF_PICTURE_TEXT, type: "image_description" }],
    { type: "pdf", title: "Attention Is All You Need" },
  );
  const { rows } = await backend.db.query<{ id: string }>(
    `with selector as (
       insert into public.content_entities (type, user_id, external_id, metadata)
       values ('selector', $2, $1::text,
         '{"image_description_source": "extracted_pdf_image"}')
       returning id
     ), chunk as (
       update public.content_search_chunks c
       set metadata = jsonb_build_object('anchor_selector_content_id', selector.id)
       from selector where c.content_entity_id = $1::uuid
     ), anchor as (
       insert into public.content_search_chunk_anchors
         (search_chunk_id, selector_content_entity_id, role, ordinal)
       select c.id, selector.id, 'primary', 0
       from public.content_search_chunks c, selector
       where c.content_entity_id = $1::uuid
     )
     select id from selector`,
    [pdf.contentId, pdf.userId],
  );
  const { objectStorage } = openObjectStorage({
    publicOrigin: backend.stack.baseUrl,
    serviceKey: backend.stack.serviceRoleKey,
    fetch,
  });
  const path = `${pdf.contentId}/images/${rows[0]!.id}`;
  onTestFinished(async () => {
    const removed = await objectStorage.remove({
      bucket: "pdf-assets",
      paths: [path],
    });
    expect(removed.error).toBeNull();
  });
  const { error } = await objectStorage.upload({
    bucket: "pdf-assets",
    path,
    body: await readFile(PDF_PICTURE),
    contentType: "image/png",
  });
  expect(error).toBeNull();
  const picture =
    await pdf.deps.imageAnalysisWorkflow.downloadTransformedStorageImage({
      path: `pdf-assets/${path}`,
      profile: "analysis",
    });

  await expect(pdf.run()).resolves.toEqual({ embeddingUpdated: true });

  const pictureUrl = `data:${picture.mimeType};base64,${picture.bytesBase64}`;
  expect(pdf.embedded).toEqual([pictureUrl]);
  expect(await pdf.readChunks()).toEqual([
    {
      text: PDF_PICTURE_TEXT,
      status: "completed",
      error: null,
      isInIndex: true,
      vectorOf: [pictureUrl],
    },
  ]);
}, 60_000);

test("can send the chunks to the search index without vectors", async () => {
  const video = await createContent([{ text: TITLE }]);

  await expect(video.run(false)).resolves.toEqual({ embeddingUpdated: false });

  expect(video.embedded).toEqual([]);
  expect(await video.readChunks()).toEqual([
    {
      text: TITLE,
      status: "pending",
      error: null,
      isInIndex: true,
      vectorOf: null,
    },
  ]);
}, 60_000);

test("a chunk without an answer from the model fails alone", async () => {
  const video = await createContent(
    [{ text: TITLE }, { text: WITH_REFERENCE }],
    { withoutAnswer: SPOKEN },
  );

  await expect(video.run()).rejects.toThrow(`No answer for ${SPOKEN}`);

  expect(await video.readChunks()).toEqual([
    {
      text: TITLE,
      status: "completed",
      error: null,
      isInIndex: true,
      vectorOf: [TITLE],
    },
    {
      text: WITH_REFERENCE,
      status: "failed",
      error: `No answer for ${SPOKEN}`,
      isInIndex: true,
      vectorOf: null,
    },
  ]);
  // The report of the failed chunk is the only report.
  expect(video.reported()).toEqual(["content-embedding-generation"]);
}, 60_000);
