import { expect } from "vitest";
import type { TestBackend } from "../../core/tests/api";

export async function expectPdfBackfill({
  db,
  jobId,
  from,
}: {
  db: TestBackend["db"];
  jobId: string;
  from: "failed" | "running";
}) {
  // The admin action covers every PDF. Roll it back to leave other tests alone.
  const client = await db.connect();
  try {
    await client.query("begin");
    const pages = async () =>
      (
        await client.query(
          `select j.status as job, p.status as page, p.attempts, count(*)::int as pages,
              count(unread.page_job_id)::int as unread
       from public.pdf_ingestion_jobs j
       join public.pdf_ingestion_page_jobs p on j.id=p.ingestion_job_id
       left join public.unread_pdf_page_jobs() unread on unread.page_job_id=p.id
       where j.id=$1 group by j.status,p.status,p.attempts`,
          [jobId],
        )
      ).rows;
    const queued = [
      { job: "running", page: "pending", attempts: 0, pages: 12, unread: 0 },
    ];
    if (from === "running") {
      expect(await pages()).toEqual(queued);
    } else {
      expect(await pages()).toEqual(
        expect.arrayContaining([
          { job: "failed", page: "failed", attempts: 1, pages: 1, unread: 1 },
          { job: "failed", page: "pending", attempts: 0, pages: 11, unread: 0 },
        ]),
      );
    }
    const count = async () =>
      (
        await client.query(
          `select public.count_unembedded_content('{}','{}',true) -
              public.count_unembedded_content('{}','{}',false) as unread`,
        )
      ).rows[0].unread;
    const before = from === "failed" ? await count() : null;
    await client.query("select public.queue_unread_pdf_pages()");
    if (before !== null) expect(await count()).toBeLessThan(before);
    expect(await pages()).toEqual(queued);
  } finally {
    await client.query("rollback");
    client.release();
  }
}
