/**
 * A save, an item on hold and posts whose author is not saved, on the workers
 * of the test stack.
 */
import { randomUUID } from "node:crypto";
import { expect, onTestFinished, test } from "vitest";
import { createTestBackend } from "../../core/tests/api";

test("the workers finish a waiting item and leave one on hold", async () => {
  const backend = await createTestBackend();
  onTestFinished(() => backend.close());
  const user = await backend.createUser();
  const add = async (
    overallStatus: string,
    type = "web",
    metadata: object = {},
  ) => {
    const [requestId, entityId] = [randomUUID(), randomUUID()];
    onTestFinished(async () => {
      await backend.db.query(
        "delete from public.content_processing_requests where id = $1",
        [requestId],
      );
    });
    await backend.db.query(
      `insert into public.content_entities
         (id, type, user_id, metadata, lifecycle_status)
       values ($1, $4, $2, $3, 'enrichment-done')`,
      [
        entityId,
        user.id,
        {
          title: "Sourdough",
          url: `https://en.wikipedia.org/wiki/Sourdough?curid=${entityId}`,
          ...metadata,
        },
        type,
      ],
    );
    await backend.db.query(
      `insert into public.content_processing_requests
         (id, user_id, content_entity_id, content_type, original_payload,
          current_stage, overall_status, fetch_status, enrichment_status,
          auto_tagging_status)
       values ($1, $2, $3, $5, '{}', 'indexing', $4, 'completed',
         'completed', 'skipped')`,
      [requestId, user.id, entityId, overallStatus, type],
    );
    return { requestId, entityId };
  };
  const read = async (requestId: string) => {
    const { rows } = await backend.db.query(
      `select overall_status, indexing_status, indexing_attempts
         from public.content_processing_requests where id = $1`,
      [requestId],
    );
    return rows[0];
  };
  const onHold = await add("queued");
  // Each post waits 15 seconds for its author, which must not hold up others.
  const posts: string[] = [];
  for (let post = 0; post < 6; post += 1) {
    const { requestId } = await add("running", "twitter", {
      text: "Feed the starter each morning.",
      author_handle: `nobody-${randomUUID()}`,
    });
    posts.push(requestId);
  }
  const waiting = await add("running");

  // The call of any save makes the workers look for all waiting items.
  const saved = await backend.callFunction("save-content-entity", {
    as: user,
    body: {
      data: {
        id: randomUUID(),
        type: "annotation",
        content: {
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [
                { type: "text", text: "Feed the starter each morning." },
              ],
            },
          ],
        },
        tag_ids: [],
      },
    },
  });
  expect(saved.status, JSON.stringify(saved.body)).toBe(200);

  const done = await backend.waitFor(
    async () => {
      const row = await read(waiting.requestId);
      return row?.overall_status !== "running" && row;
    },
    { description: "the waiting item is processed", timeoutMs: 14_000 },
  );
  expect(done).toEqual({
    overall_status: "completed",
    indexing_status: "completed",
    indexing_attempts: 1,
  });
  expect(await read(onHold.requestId)).toEqual({
    overall_status: "queued",
    indexing_status: "pending",
    indexing_attempts: 0,
  });
  const points = (id: string) =>
    backend.qdrantPoints({
      must: [{ key: "content_id", match: { value: id } }],
    });
  expect(await points(waiting.entityId)).not.toEqual([]);
  expect(await points(onHold.entityId)).toEqual([]);

  // The cleanup deletes the rows, which the workers must not still write.
  for (const post of posts) {
    const row = await backend.waitFor(
      async () => {
        const current = await read(post);
        return current?.overall_status !== "running" && current;
      },
      { description: "the post is processed", timeoutMs: 40_000 },
    );
    expect(row).toMatchObject({ overall_status: "completed" });
  }
}, 60_000);
