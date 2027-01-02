import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { Client } from "pg";
import { afterAll, beforeAll, expect, it, onTestFinished } from "vitest";
import {
  pauseJobs,
  resumeJobs,
} from "../../../../scripts/database/cutover/jobs.mjs";
import { startPostgres } from "../../self-hosting/runtime/test-postgres";

const CUTOVER = fileURLToPath(
  new URL("../../../../scripts/database/cutover/index.mjs", import.meta.url),
);
let postgres: Awaited<ReturnType<typeof startPostgres>>;

beforeAll(async () => {
  postgres = await startPostgres();
}, 60_000);
afterAll(() => postgres.stop());

/** Holds what the move reads: the migration ledger and the jobs of pg_cron. */
async function createNewDatabase() {
  const { env, query } = await postgres.createDatabase();
  await query(`
    create schema memex_migrations;
    create table memex_migrations.ledger ();
    create schema cron;
    create table cron.job (jobid bigint primary key, jobname text, active boolean);
    insert into cron.job values (1, 'cleanup', true), (2, 'disabled', false), (3, 'expire', true);
  `);
  const label = `${env.POSTGRES_HOST}:${env.POSTGRES_PORT}/${env.POSTGRES_DB}`;
  const url = `postgresql://postgres@${label}`;
  const open = async () => {
    const client = new Client({ connectionString: url });
    await client.connect();
    onTestFinished(() => client.end());
    return client;
  };
  const activeJobs = () =>
    query(
      "select string_agg(jobname, ',' order by jobid) from cron.job where active",
    );
  return { label, url, open, activeJobs };
}

it("turns the paused jobs on when the old database is gone", async () => {
  const { label, url, open, activeJobs } = await createNewDatabase();
  await pauseJobs(await open());
  expect(await activeJobs()).toBe("");

  const { stdout } = await promisify(execFile)(
    process.execPath,
    [CUTOVER, "resume-jobs", "--apply", "--confirm-target", label],
    {
      env: {
        PATH: process.env.PATH,
        CUTOVER_TARGET_URL: url,
        // The address stays set in the copy job, but nothing answers there.
        CUTOVER_SOURCE_URL: "postgresql://postgres@127.0.0.1:1/memex",
      },
    },
  );

  expect(stdout).toContain("Resumed 2 scheduled jobs");
  expect(await activeJobs()).toBe("cleanup,expire");
});

it("does not lose a job that someone turns on during the pause", async () => {
  const { open, activeJobs } = await createNewDatabase();
  const [client, other] = [await open(), await open()];
  let isTurnedOn = false;

  await pauseJobs({
    async query(sql, values) {
      const result = await client.query(sql, values);
      if (sql.includes("cron.job") && !isTurnedOn) {
        isTurnedOn = true;
        await other.query("update cron.job set active = true where jobid = 2");
      }
      return result;
    },
  });
  await resumeJobs(client, () => undefined);

  expect(await activeJobs()).toBe("cleanup,disabled,expire");
});
