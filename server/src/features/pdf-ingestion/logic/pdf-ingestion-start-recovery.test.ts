import { expect, it } from "vitest";
import { createTestBackend } from "../../core/tests/api";
import { paperRecording } from "../utils/test-pdf-ingestion-deps";
import {
  expectIndexedOnce,
  expectReadToTheEnd,
  JOB_START,
  SOURCE_MOVE,
  uploadPaper,
} from "../utils/test-pdf-start-recovery";

const openPaper = async () => uploadPaper(await createTestBackend());

it.each([
  ["the entity", /^POST \S+\/content_entities/],
  ["the job", JOB_START],
  ["the source of the job", SOURCE_MOVE],
  ["the page jobs", /seed_pdf_ingestion_page_jobs/],
])(
  "completes a save whose process ended before it stored %s",
  async (_part, request) => {
    const paper = await openPaper();
    paper.endAt(request);
    await expect(paper.save()).rejects.toThrow();
    paper.endAt(undefined);

    const { contentEntityId } = await paper.save();
    await paper.openStartedJob();

    const { jobs, path, source } = await paper.stored(contentEntityId);
    expect(source).toEqual(paper.bytes);
    expect(jobs).toEqual([
      {
        id: expect.any(String),
        status: "running",
        total_pages: 12,
        source_storage_path: path,
        page_jobs: 12,
      },
    ]);
  },
  60_000,
);

it("reads a PDF whose save ended before it moved the source, without a new save", async () => {
  const paper = await openPaper();
  paper.endAt(SOURCE_MOVE);
  await expect(paper.save()).rejects.toThrow();
  paper.endAt(undefined);

  const job = await paper.startWorker();

  await expectReadToTheEnd(paper, job.content_entity_id);
}, 60_000);

it("reads a PDF whose upload the save could neither move nor copy", async () => {
  const paper = await openPaper();
  paper.refuse(/^POST \S+\/object\/(move|pdf-assets\/)/);
  const { contentEntityId } = await paper.save();
  await expect(paper.readUpload()).resolves.toEqual(paper.bytes);
  paper.refuse(undefined);

  await paper.startWorker();

  await expectReadToTheEnd(paper, contentEntityId);
}, 60_000);

it("leaves the upload in its place while the object store is down", async () => {
  const paper = await openPaper();
  paper.endAt(SOURCE_MOVE);
  await expect(paper.save()).rejects.toThrow();
  paper.endAt(undefined);
  paper.refuse(/^GET \S+\/object\//);

  const job = await paper.startWorker();
  paper.refuse(undefined);

  expect(job.status).toBe("failed");
  await expect(paper.readUpload()).resolves.toEqual(paper.bytes);
  const { source } = await paper.stored(job.content_entity_id);
  expect(source).toBeNull();
}, 60_000);

it("does not fail a PDF when a worker starts before the save moves the source", async () => {
  const paper = await openPaper();
  paper.beforeNextMove(() => paper.startWorker());

  const { contentEntityId } = await paper.save();

  await expectReadToTheEnd(paper, contentEntityId);
}, 60_000);

it("keeps the source of a job that still runs", async () => {
  const paper = await openPaper();
  const first = await paper.save();

  // The answer of the first run was lost, so the save starts again.
  await paper.save();

  const { jobs, source } = await paper.stored(first.contentEntityId);
  expect(source).toEqual(paper.bytes);
  expect(jobs).toMatchObject([{ id: first.jobId, page_jobs: 12 }]);
  expect(paper.startedJobs).toEqual([first.jobId, first.jobId]);
}, 60_000);

it("indexes a PDF whose worker stopped before the last indexing when a person saves it again", async () => {
  const paper = await openPaper();
  const { contentEntityId, jobId } = await paper.save();
  await paper.stopWorkerInLastIndexing();
  expect(await paper.readJobs()).toMatchObject([
    { id: jobId, status: "running" },
  ]);
  await expect(paper.readIndexedPages(contentEntityId)).resolves.toEqual([]);
  const paidRequests = paper.chatRequests.length;

  const again = await paper.saveAgain();

  expect(again).toMatchObject({
    contentEntityId,
    isNew: false,
    entity: { status: "indexing-done" },
  });
  expect(paper.startedJobs).toEqual([jobId, jobId]);
  await expect(paper.runStartedJob()).resolves.toMatchObject({
    status: "completed",
  });
  await expect(paper.readIndexedPages(contentEntityId)).resolves.toEqual(
    paperRecording.expected.documentPages.map((page) => page.page_number),
  );
  expect(paper.chatRequests).toHaveLength(paidRequests);
  await expectReadToTheEnd(paper, contentEntityId);
}, 60_000);

/** The first person's save stores the file and the item, but no job. */
async function savePaperWithoutJob() {
  const paper = await openPaper();
  paper.endAt(JOB_START);
  await expect(paper.saveLink(paper.userId)).rejects.toThrow();
  paper.endAt(undefined);
  return { paper, otherUserId: await paper.createOtherUser() };
}

it("reads the link of a PDF whose file belongs to another person", async () => {
  const { paper, otherUserId } = await savePaperWithoutJob();

  const { contentEntityId } = await paper.saveLink(otherUserId);
  await expect(paper.runStartedJob()).resolves.toMatchObject({
    status: "completed",
  });

  await expectIndexedOnce(paper, contentEntityId);
}, 60_000);

it("keeps no second copy of an uploaded PDF whose file belongs to another person", async () => {
  const { paper, otherUserId } = await savePaperWithoutJob();

  const { contentEntityId, path } = await paper.saveUploadOf(otherUserId);
  await expect(paper.runStartedJob()).resolves.toMatchObject({
    status: "completed",
  });

  expect(await paper.readUpload(path)).toBeNull();
  await expectIndexedOnce(paper, contentEntityId);
}, 60_000);
