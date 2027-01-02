import { PGlite } from "@electric-sql/pglite";
import { expect, it, onTestFinished } from "vitest";
import {
  authorize,
  databaseLabel,
} from "../../../../scripts/database/cutover/authorize.mjs";
import {
  pauseJobs,
  resumeJobs,
} from "../../../../scripts/database/cutover/jobs.mjs";

/** PGlite has no pg_cron. This holds the columns that the move reads. */
async function openDatabaseWithJobs() {
  const db = new PGlite();
  onTestFinished(() => db.close());
  await db.exec(`
    create schema cron;
    create table cron.job (jobid bigint primary key, jobname text, active boolean);
    insert into cron.job values (1, 'cleanup', true), (2, 'disabled', false), (3, 'expire', true);
  `);
  const activeJobs = async () =>
    (
      await db.query<{ jobname: string }>(
        "select jobname from cron.job where active order by jobid",
      )
    ).rows.map(({ jobname }) => jobname);
  return { db, activeJobs };
}

it("turns on only the jobs that the move paused", async () => {
  const { db, activeJobs } = await openDatabaseWithJobs();
  const messages: string[] = [];
  const log = (message: string) => messages.push(message);

  await pauseJobs(db);
  // A step that failed runs again, when every job is already off.
  await pauseJobs(db);
  expect(await activeJobs()).toEqual([]);

  await resumeJobs(db, log);
  expect(await activeJobs()).toEqual(["cleanup", "expire"]);
  expect(messages.join("\n")).toContain("disabled");

  const { rows } = await db.query(
    "select 1 from pg_namespace where nspname like 'memex_cutover%'",
  );
  expect(rows).toEqual([]);
});

it("turns nothing on without a record, and names the jobs that are off", async () => {
  const { db, activeJobs } = await openDatabaseWithJobs();
  await db.exec("update cron.job set active = false");
  const messages: string[] = [];

  await resumeJobs(db, (message: string) => messages.push(message));

  expect(await activeJobs()).toEqual([]);
  expect(messages.join("\n")).toContain("cleanup, disabled, expire");
});

const urls = {
  source: "postgresql://owner:secret@old.internal/memex",
  target: "postgresql://owner:secret@new.internal:5433/memex",
};

it("changes a database only after its name is repeated", () => {
  const run = (step: string, confirmed: Record<string, string> = {}) =>
    authorize({ step, apply: true, urls, confirmed });
  const source = databaseLabel(urls.source);
  const target = databaseLabel(urls.target);

  expect(source).toBe("old.internal:5432/memex");
  expect(() => run("copy")).toThrow(`--confirm-target ${target}`);
  expect(() => run("copy")).not.toThrow("secret");
  expect(() => run("copy", { target: source })).toThrow("--confirm-target");
  expect(() => run("finalize", { target })).toThrow(
    `--confirm-source ${source}`,
  );
  expect(run("copy", { target })).toEqual(["target"]);
  expect(run("abort", { source, target })).toEqual(["source", "target"]);
  expect(run("check")).toEqual([]);
  expect(
    authorize({ step: "abort", apply: false, urls, confirmed: {} }),
  ).toEqual([]);
});
