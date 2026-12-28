import { MemoryLoggerService } from "@app/common/features/core/services/memory-logger-service";
import { setupDatabaseDeps } from "../../core/live/setup-deps";
import type { TestBackend } from "../../core/tests/api";
import { createDeterministicEmbedding } from "../../core/tests/test-open-router-responses";
import { createTestBackendServices } from "../../core/tests/test-services";

export async function createTestContent(
  backend: TestBackend,
  type: string,
  metadata: object,
  updatedAt = new Date(),
) {
  const user = await backend.createUser({ initialize: false });
  const { rows } = await backend.db.query<{ id: string }>(
    `insert into public.content_entities
       (type, user_id, external_id, metadata, updated_at)
     values ($1, $2, gen_random_uuid(), $3::jsonb, $4) returning id`,
    [type, user.id, JSON.stringify(metadata), updatedAt],
  );
  const contentId = rows[0]!.id;
  return {
    userId: user.id,
    contentId,
    /** The dependencies of one process, with the texts and pictures that it embedded. */
    startProcess(
      answer: (text: string) => Promise<void> = async () => undefined,
      contentEmbeddingConcurrency = 1,
    ) {
      const embedded: string[] = [];
      const services = {
        ...createTestBackendServices(),
        logger: new MemoryLoggerService(),
        contentEmbeddingConcurrency,
      };
      const embed = async (input: string) => {
        embedded.push(input);
        await answer(input);
        return createDeterministicEmbedding(input);
      };
      services.openRouter.generateEmbedding = embed;
      services.openRouter.generateImageEmbedding = embed;
      return {
        embedded,
        deps: {
          ...setupDatabaseDeps({ services }),
          userId: user.id,
          isServiceRequest: true,
          request: new Request(backend.stack.apiUrl),
          getApiUrl: () => backend.stack.apiUrl,
        },
      };
    },
    async readChunks() {
      const chunks = await backend.db.query<{ text: string; done: boolean }>(
        `select public.chunk_text(c) as text, c.model_version is not null as done
         from public.content_search_chunks c
         where c.content_entity_id = $1 order by c.chunk_type desc, c.ordinal`,
        [contentId],
      );
      return chunks.rows;
    },
  };
}

export async function createTestChat(
  backend: TestBackend,
  title: string,
  messages: string[],
  updatedAt?: Date,
) {
  const chat = await createTestContent(
    backend,
    "chatThread",
    { title, message_schema_version: 2 },
    updatedAt,
  );
  let sent = 0;
  const addMessages = async (texts: string[]) => {
    await backend.db.query(
      `insert into public.chat_thread_messages
         (thread_id, id, user_id, resource_id, role, type, content, created_at)
       select $1, 'message-' || $4::int + n, $2::uuid, $2::text, 'user', 'text',
         jsonb_build_object('format', 2, 'parts', jsonb_build_array(
           jsonb_build_object('type', 'text', 'text', text))), now()
       from unnest($3::text[]) with ordinality as m(text, n)`,
      [chat.contentId, chat.userId, texts, sent],
    );
    sent += texts.length;
  };
  await addMessages(messages);
  return { ...chat, addMessages };
}
