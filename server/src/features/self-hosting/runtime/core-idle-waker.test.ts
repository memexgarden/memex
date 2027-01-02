import { randomUUID } from "node:crypto";
import { describe, expect, it, onTestFinished } from "vitest";
import { createTestBackend, type TestBackend } from "../../core/tests/api";
import { buildCoreIdleWakerStartupChecks } from "./core-idle-waker";

const checks = (idleMinutes = 10) =>
  buildCoreIdleWakerStartupChecks(
    { DISABLE_CONTENT_EMBEDDINGS: "true" },
    idleMinutes,
    async () => {},
  );

/**
 * Runs the checks with the rights of core's own database login. The given
 * rows exist only for this call, and all older rows count as untouched.
 */
async function dueChecks(
  backend: TestBackend,
  insertRows: string,
  values: unknown[],
  idleMinutes?: number,
): Promise<string[]> {
  const client = await backend.db.connect();
  try {
    await client.query("begin");
    await client.query("set local session_replication_role = replica");
    await client.query(
      "update public.content_entities set updated_at = now() - interval '3 days' where type = 'chatThread' and updated_at > now() - interval '3 days'",
    );
    await client.query(
      "update public.content_processing_requests set updated_at = now() - interval '3 days', overall_status = 'completed' where overall_status = 'running'",
    );
    await client.query(insertRows, values);
    await client.query("set local role memex_core_pg");
    const due: string[] = [];
    for (const { name, onlyIfSql } of checks(idleMinutes)) {
      const { rows } = await client.query<Record<string, boolean>>(onlyIfSql);
      if (Object.values(rows[0] ?? {})[0]) due.push(name);
    }
    return due;
  } finally {
    await client.query("rollback");
    client.release();
  }
}

const CHAT_SQL = `
  insert into public.content_entities (id, type, user_id, metadata, updated_at)
  values ($1, 'chatThread', $2, '{}'::jsonb, now() - $3::interval)`;

const REQUEST_SQL = `
  insert into public.content_processing_requests
    (id, user_id, source, content_type, original_payload, overall_status)
  values ($1, $2, $3, 'web', '{}'::jsonb, 'running')`;

describe("the startup checks of core", () => {
  it("find interrupted work with the rights of core's own login", async () => {
    const backend = await createTestBackend();
    onTestFinished(() => backend.close());
    const { id: userId } = await backend.createUser();

    expect(
      await dueChecks(backend, REQUEST_SQL, [
        randomUUID(),
        userId,
        "save-content-entity",
      ]),
    ).toContain("interrupted-saves");
    expect(
      await dueChecks(backend, REQUEST_SQL, [
        randomUUID(),
        userId,
        "media-transcription",
      ]),
    ).toContain("worker-requests-unfinished");
  });

  it("find content that waits for the queue, but none that is on hold", async () => {
    const backend = await createTestBackend();
    onTestFinished(() => backend.close());
    const add = (
      overallStatus: string,
      fetchStatus: string,
      stageStatus = "pending",
      age = "0",
    ) =>
      dueChecks(
        backend,
        `insert into public.content_processing_requests
           (id, source, original_payload, overall_status, fetch_status,
            enrichment_status, indexing_status, updated_at)
         values ($1, 'save-content-bulk-import-item', '{}', $2, $3, $4, $4,
           now() - $5::interval)`,
        [randomUUID(), overallStatus, fetchStatus, stageStatus, age],
      );

    expect(await add("running", "completed")).toContain("content-waiting");
    // Only its tags are open.
    expect(await add("running", "completed", "completed")).toContain(
      "content-waiting",
    );
    // A row that stays like this must not wake the workers for ever.
    expect(
      await add("running", "completed", "completed", "2 days"),
    ).not.toContain("content-waiting");
    expect(await add("running", "completed", "pending", "2 days")).toContain(
      "content-waiting",
    );
    expect(await add("running", "running")).not.toContain("content-waiting");
    expect(await add("queued", "completed")).not.toContain("content-waiting");
  });

  it("do not let core's own login read chats", async () => {
    const backend = await createTestBackend();
    onTestFinished(() => backend.close());
    const { id: userId } = await backend.createUser();
    const client = await backend.db.connect();
    try {
      await client.query("begin");
      await client.query(CHAT_SQL, [randomUUID(), userId, "1 minute"]);
      await client.query("set local role memex_core_pg");
      const { rows } = await client.query(
        "select id from public.content_entities where type = 'chatThread'",
      );
      expect(rows).toEqual([]);
    } finally {
      await client.query("rollback");
      client.release();
    }
  });

  it("find a chat that changed just before a crash, but not after an idle restart", async () => {
    const backend = await createTestBackend();
    onTestFinished(() => backend.close());
    const { id: userId } = await backend.createUser();
    const { rows } = await backend.db.query<{ minutes: number }>(
      "select extract(epoch from now() - pg_postmaster_start_time())::float8 / 60 as minutes",
    );
    const databaseMinutes = rows[0]?.minutes ?? 0;
    // Shorter than the time that the database already runs, and than a day.
    const idleMinutes = Math.min(databaseMinutes / 2, 600);
    const chat = (minutesAgo: number) => [
      randomUUID(),
      userId,
      `${minutesAgo} minutes`,
    ];

    expect(
      await dueChecks(backend, CHAT_SQL, chat(idleMinutes / 2), idleMinutes),
    ).toContain("interrupted-saves");
    expect(
      await dueChecks(backend, CHAT_SQL, chat(idleMinutes * 2), idleMinutes),
    ).not.toContain("interrupted-saves");
    // The database started within the idle period, so the server was down.
    expect(
      await dueChecks(backend, CHAT_SQL, chat(600), databaseMinutes + 10),
    ).toContain("interrupted-saves");
  });
});
