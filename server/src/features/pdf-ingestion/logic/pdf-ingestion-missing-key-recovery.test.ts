import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { createTestBackend } from "../../core/tests/api";
import { expectPdfBackfill } from "../utils/test-pdf-backfill";
import {
  expectReadToTheEnd,
  uploadPaper,
} from "../utils/test-pdf-start-recovery";

const openPaper = async () => uploadPaper(await createTestBackend());

it("resumes an unread PDF only when an admin queues it after key setup", async () => {
  const paper = await openPaper();
  paper.setKey(false);
  const { jobId, contentEntityId } = await paper.save();
  await paper.stored(contentEntityId);
  expect(await paper.runStartedJob()).toMatchObject({ status: "failed" });
  expect(await paper.runStartedJob()).toMatchObject({ status: "noop" });
  expect(paper.chatRequests).toHaveLength(0);

  expect((await paper.saveAgain()).jobId).toBeUndefined();
  expect(paper.startedJobs).toEqual([jobId]);

  paper.setKey(true);
  await expectPdfBackfill({ db: paper.db, jobId: jobId!, from: "failed" });
}, 60_000);

it("keeps the sole upload when the same save retries without a key", async () => {
  const paper = await openPaper();
  paper.setKey(false);
  paper.refuse(/^POST \S+\/object\/(move|pdf-assets\/)/);
  const { contentEntityId, jobId } = await paper.save();
  expect((await paper.stored(contentEntityId)).source).toBeNull();
  await paper.runStartedJob();
  await paper.save();
  expect((await paper.readUpload())?.byteLength).toBe(paper.bytes.byteLength);
  paper.refuse(undefined);
  paper.setKey(true);
  const recovered = await paper.save();
  expect(recovered.jobId).toBeDefined();
  expect(recovered.jobId).not.toBe(jobId);
  expect((await paper.runStartedJob()).status).toBe("completed");
  await expectReadToTheEnd(paper, contentEntityId);
}, 60_000);

it("recovers as memex_workers without page-job table writes and keeps Admin backfill safe", async () => {
  const paper = await openPaper();
  paper.setKey(false);
  const { contentEntityId, jobId } = await paper.save();
  await paper.stored(contentEntityId);
  expect((await paper.runStartedJob()).status).toBe("failed");

  const directUpdate = await paper.workerDb
    .from("pdf_ingestion_page_jobs")
    .update({ status: "pending" })
    .eq("ingestion_job_id", jobId!);
  expect(directUpdate.error?.code).toBe("42501");

  paper.setKey(true);
  const again = await paper.saveAgain();
  expect(again.jobId).toBeDefined();
  expect(again.jobId).not.toBe(jobId);

  const { jobs } = await paper.stored(contentEntityId);
  expect(jobs).toMatchObject([
    { id: jobId, status: "cancelled" },
    { id: again.jobId, status: "running", page_jobs: 12 },
  ]);
  await expectPdfBackfill({
    db: paper.db,
    jobId: again.jobId!,
    from: "running",
  });
  expect((await paper.runStartedJob()).status).toBe("completed");
  await expectReadToTheEnd(paper, contentEntityId);
}, 60_000);

it("recovers a blocked PDF even when a newer superseded provisional job is cancelled", async () => {
  const paper = await openPaper();
  paper.setKey(false);
  paper.refuse(/^POST \S+\/object\/(move|pdf-assets\/)/);
  const { contentEntityId, jobId } = await paper.save();
  expect((await paper.stored(contentEntityId)).source).toBeNull();
  expect((await paper.runStartedJob()).status).toBe("failed");

  // Simulate pdf-identity-resolution.ts moving a newer superseded job onto the entity.
  const cancelledJobId = randomUUID();
  await paper.db.query(
    `insert into public.pdf_ingestion_jobs (
       id, content_entity_id, user_id, status, model, transcription_prompt,
       source_storage_path, finished_at, created_at, options
     ) values (
       $1, $2, $3, 'cancelled', 'qwen/qwen3.5-flash-02-23', 'test',
       $4, now(), now() + interval '1 second', '{"identity_status":"superseded"}'::jsonb
     )`,
    [
      cancelledJobId,
      contentEntityId,
      paper.userId,
      `${contentEntityId}/${contentEntityId}.pdf`,
    ],
  );

  // Without a key, retrying the same save must still keep its sole pending upload.
  expect((await paper.save()).jobId).toBeUndefined();
  expect((await paper.readUpload())?.byteLength).toBe(paper.bytes.byteLength);

  // Once a key exists, a fresh save must cancel the failed job and index the PDF.
  paper.refuse(undefined);
  paper.setKey(true);
  const recovered = await paper.save();
  expect(recovered.jobId).toBeDefined();
  expect(recovered.jobId).not.toBe(jobId);
  expect(recovered.jobId).not.toBe(cancelledJobId);
  expect((await paper.runStartedJob()).status).toBe("completed");
  await expectReadToTheEnd(paper, contentEntityId);
}, 60_000);

it("recovers the canonical file when a fresh resave loses its response after moving the upload", async () => {
  const paper = await openPaper();
  paper.setKey(false);
  const { contentEntityId, jobId } = await paper.save();
  await paper.stored(contentEntityId);
  expect((await paper.runStartedJob()).status).toBe("failed");

  paper.setKey(true);
  const otherUserId = await paper.createOtherUser();
  const freshPath = await paper.upload(otherUserId);
  const freshRequestId = randomUUID();

  // Crash after the new job and source move succeed, before page seeding returns.
  paper.endAt(/seed_pdf_ingestion_page_jobs/);
  await expect(
    paper.saveSource({
      storagePath: freshPath,
      processingRequestId: freshRequestId,
      userId: otherUserId,
    }),
  ).rejects.toThrow();
  paper.endAt(undefined);

  // The pending upload was moved/removed, so replay must recover via processingRequestId.
  expect(await paper.readUpload(freshPath)).toBeNull();
  const replayed = await paper.saveSource({
    storagePath: freshPath,
    processingRequestId: freshRequestId,
    userId: otherUserId,
  });
  expect(replayed.contentEntityId).toBe(contentEntityId);

  const { jobs } = await paper.stored(contentEntityId);
  const active = jobs.find((job) => job.status !== "cancelled");
  expect(active?.id).toBeDefined();
  expect(active?.id).not.toBe(jobId);
  expect((await paper.runStartedJob(active!.id)).status).toBe("completed");
  await expectReadToTheEnd(paper, contentEntityId);
}, 60_000);

it("handles concurrent duplicate resaves after key setup with one active job", async () => {
  const paper = await openPaper();
  paper.setKey(false);
  const { contentEntityId, jobId } = await paper.save();
  await paper.stored(contentEntityId);
  expect((await paper.runStartedJob()).status).toBe("failed");

  paper.setKey(true);
  const pathA = await paper.upload();
  const pathB = await paper.upload();
  const [first, second] = await Promise.all([
    paper.saveSource({
      storagePath: pathA,
      processingRequestId: randomUUID(),
    }),
    paper.saveSource({
      storagePath: pathB,
      processingRequestId: randomUUID(),
    }),
  ]);

  const activeJobId = first.jobId ?? second.jobId;
  expect(activeJobId).toBeDefined();
  expect(activeJobId).not.toBe(jobId);
  if (first.jobId && second.jobId) {
    expect(second.jobId).toBe(first.jobId);
  }
  const { jobs } = await paper.stored(contentEntityId);
  const nonCancelled = jobs.filter((job) => job.status !== "cancelled");
  expect(nonCancelled).toHaveLength(1);
  expect(nonCancelled[0]!.id).toBe(activeJobId);
  expect(await paper.readUpload(pathA)).toBeNull();
  expect(await paper.readUpload(pathB)).toBeNull();

  expect((await paper.runStartedJob(activeJobId)).status).toBe("completed");
  await expectReadToTheEnd(paper, contentEntityId);
}, 60_000);

it("serializes concurrent Admin backfill and a fresh resave without unique-index errors", async () => {
  const paper = await openPaper();
  paper.setKey(false);
  const { contentEntityId, jobId } = await paper.save();
  await paper.stored(contentEntityId);
  expect((await paper.runStartedJob()).status).toBe("failed");

  paper.setKey(true);
  const locker = await paper.db.connect();
  const backfillClient = await paper.db.connect();
  const waitForBlockedAdvisoryLocks = async (expectedCount: number) =>
    expect
      .poll(
        async () =>
          (
            await paper.db.query<{ count: number }>(
              `select count(*)::int as count
                 from pg_locks
                where locktype = 'advisory' and not granted`,
            )
          ).rows[0]!.count,
        { timeout: 10_000 },
      )
      .toBeGreaterThanOrEqual(expectedCount);

  try {
    // Order 1: Backfill holds the exclusive lock while a resave waits, then rolls
    // back so other tests in the shared namespace are never modified.
    await backfillClient.query("begin");
    await backfillClient.query("select public.queue_unread_pdf_pages()");
    const resaveWhileBackfillRuns = paper.saveAgain();
    await waitForBlockedAdvisoryLocks(1);
    await backfillClient.query("rollback");

    const resaved = await resaveWhileBackfillRuns;
    expect(resaved.jobId).toBeDefined();
    expect(resaved.jobId).not.toBe(jobId);

    // Order 2: On a second blocked PDF, a resave holds the shared backfill lock
    // while blocked on its per-PDF lock, backfill queues behind it, then the
    // resave commits first and backfill finishes cleanly and rolls back.
    const secondPaper = await openPaper();
    secondPaper.setKey(false);
    const { contentEntityId: secondEntityId, jobId: secondJobId } =
      await secondPaper.save();
    await secondPaper.stored(secondEntityId);
    expect((await secondPaper.runStartedJob()).status).toBe("failed");
    secondPaper.setKey(true);

    await locker.query("begin");
    await locker.query(
      "select pg_advisory_xact_lock(hashtextextended('pdf_ingestion_job:' || $1::text, 0))",
      [secondEntityId],
    );
    const secondResavePromise = secondPaper.saveAgain();
    await waitForBlockedAdvisoryLocks(1);

    await backfillClient.query("begin");
    const backfillWhileResaving = backfillClient.query(
      "select public.queue_unread_pdf_pages()",
    );
    await waitForBlockedAdvisoryLocks(2);
    await locker.query("commit");

    const [secondResaved] = await Promise.all([
      secondResavePromise,
      backfillWhileResaving,
    ]);
    await backfillClient.query("rollback");
    expect(secondResaved.jobId).toBeDefined();
    expect(secondResaved.jobId).not.toBe(secondJobId);

    const { jobs } = await paper.stored(contentEntityId);
    expect(jobs).toMatchObject([
      { id: jobId, status: "cancelled" },
      { id: resaved.jobId, status: "running", page_jobs: 12 },
    ]);
    const { jobs: secondJobs } = await secondPaper.stored(secondEntityId);
    expect(secondJobs).toMatchObject([
      { id: secondJobId, status: "cancelled" },
      { id: secondResaved.jobId, status: "running", page_jobs: 12 },
    ]);
    expect((await paper.runStartedJob(resaved.jobId!)).status).toBe(
      "completed",
    );
    await expectReadToTheEnd(paper, contentEntityId);
    expect((await secondPaper.runStartedJob(secondResaved.jobId!)).status).toBe(
      "completed",
    );
    await expectReadToTheEnd(secondPaper, secondEntityId);
  } finally {
    await locker.query("rollback").catch(() => undefined);
    await backfillClient.query("rollback").catch(() => undefined);
    locker.release();
    backfillClient.release();
  }
}, 60_000);

it("lets a worker move a fresh upload when it starts before the resave moves it", async () => {
  const paper = await openPaper();
  paper.setKey(false);
  paper.refuse(/^POST \S+\/object\/(move|pdf-assets\/)/);
  const { contentEntityId, jobId } = await paper.save();
  expect((await paper.stored(contentEntityId)).source).toBeNull();
  expect((await paper.runStartedJob()).status).toBe("failed");

  paper.refuse(undefined);
  paper.setKey(true);
  const freshPath = await paper.upload();
  paper.beforeNextMove(() => paper.startWorker());

  const resaved = await paper.saveSource({
    storagePath: freshPath,
    processingRequestId: randomUUID(),
  });
  expect(resaved.jobId).toBeDefined();
  expect(resaved.jobId).not.toBe(jobId);
  expect(resaved.entity.status).toBe("indexing-done");
  expect(await paper.readUpload(freshPath)).toBeNull();
  const { jobs } = await paper.stored(contentEntityId);
  expect(jobs).toMatchObject([
    { id: jobId, status: "cancelled" },
    { id: resaved.jobId, status: "completed", page_jobs: 12 },
  ]);
  const { rows } = await paper.db.query<{
    lifecycle_status: string | null;
    metadata: Record<string, unknown>;
  }>(
    `select lifecycle_status, metadata
       from public.content_entities where id = $1`,
    [contentEntityId],
  );
  expect(rows).toEqual([
    expect.objectContaining({
      lifecycle_status: "indexing-done",
      metadata: expect.objectContaining({
        ingestion_error: null,
        ingestion_error_code: null,
      }),
    }),
  ]);
  expect((await paper.saveAgain()).jobId).toBeUndefined();
}, 60_000);
