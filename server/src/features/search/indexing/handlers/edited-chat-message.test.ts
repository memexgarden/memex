/**
 * The search text of a chat after a user edits one message. The only double is
 * the model that makes the embeddings.
 */
import { afterAll, beforeAll, expect, it } from "vitest";
import { pointBackendCodeAtNamespace } from "../../../auto-tagging/testing/test-ai-prompt-rules";
import { createTestBackend, type TestBackend } from "../../../core/tests/api";
import { runBoundaryEffect } from "../../../core/utils/boundary-effect";
import { loadYoutubeTweetReferenceFixture } from "../../../youtube/testing/fixtures";
import { indexContentEffect } from "../../handlers/index-content";
import { createTestChat } from "../../logic/test-indexed-content";
import type { QdrantFilter } from "../../types";
import { QDRANT_DENSE_VECTOR } from "../../utils/qdrant-search-types";

const { videoInfo, transcriptSegments } = loadYoutubeTweetReferenceFixture();
const title = videoInfo.title!;
/** Spoken sentences of a recorded video, which the user sends as messages. */
const [first, second, edited] = [
  ...new Set(transcriptSegments.map(({ text }) => text.trim())),
];

let backend: TestBackend;

beforeAll(async () => {
  backend = await createTestBackend();
  pointBackendCodeAtNamespace(backend);
});

afterAll(() => backend.close());

/** An indexed chat whose first message the user then edits. */
async function editIndexedChat() {
  const chat = await createTestChat(backend, title, [first, second]);
  const index = ({ deps }: ReturnType<typeof chat.startProcess>) =>
    runBoundaryEffect(
      indexContentEffect(
        { content_entity_id: chat.contentId, force: true },
        deps,
      ),
    );
  const readPassages = async () => {
    const { rows } = await backend.db.query<{
      id: string;
      ordinal: number;
      text: string;
      embedded: boolean;
    }>(
      `select c.id, c.ordinal, public.chunk_text(c) as text,
         c.model_version is not null as embedded
       from public.content_search_chunks c
       where c.content_entity_id = $1 and c.chunk_type <> 'title'
       order by c.ordinal`,
      [chat.contentId],
    );
    return rows;
  };
  await index(chat.startProcess());
  const before = await readPassages();
  expect(before).toMatchObject([
    { text: first, embedded: true },
    { text: second, embedded: true },
  ]);
  await backend.db.query(
    `update public.chat_thread_messages
     set content = jsonb_set(content, '{parts,0,text}', to_jsonb($2::text))
     where thread_id = $1 and id = 'message-1'`,
    [chat.contentId, edited],
  );
  return { ...chat, before, index, readPassages };
}

it("replaces the text of an edited message at its place and embeds only that message", async () => {
  const chat = await editIndexedChat();
  const countVectors = (searchChunkId: string) =>
    runBoundaryEffect(
      process.deps.storage.searchQdrant!.countPoints({
        must: [
          { has_id: [searchChunkId] },
          { has_vector: QDRANT_DENSE_VECTOR },
        ],
      } as QdrantFilter),
    );
  const vectorsDuringEmbedding: number[] = [];
  const process = chat.startProcess(async () => {
    vectorsDuringEmbedding.push(await countVectors(chat.before[0].id));
  });

  await chat.index(process);

  expect(await chat.readPassages()).toEqual([
    { ...chat.before[0], text: edited },
    chat.before[1],
  ]);
  expect(process.embedded).toEqual([edited]);
  // A search must not match the old text while the new vector is missing.
  expect(vectorsDuringEmbedding).toEqual([0]);
  expect(await countVectors(chat.before[0].id)).toBe(1);
}, 60_000);

it("reports a failed embedding once and leaves the message without one", async () => {
  const chat = await editIndexedChat();
  const error = new Error("Embedding service unavailable");
  const process = chat.startProcess(async () => {
    throw error;
  });
  const reported: unknown[] = [];
  process.deps.services.backendSentry.captureException = (reason) =>
    reported.push(reason);

  await chat.index(process);

  expect(await chat.readPassages()).toEqual([
    { ...chat.before[0], text: edited, embedded: false },
    chat.before[1],
  ]);
  expect(reported).toEqual([error]);
}, 60_000);
