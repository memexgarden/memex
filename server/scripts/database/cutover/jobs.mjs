// The scheduled jobs of the new database. A step that pauses them keeps their
// IDs in that database until a later step, maybe on another machine, turns the
// same jobs on again. Jobs that were already off stay off.
import { rows } from "./common.mjs";

const SCHEMA = "memex_cutover_state";
const RECORD = `${SCHEMA}.paused_jobs`;

async function inTransaction(client, work) {
  await client.query("begin");
  try {
    const result = await work();
    await client.query("commit");
    return result;
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  }
}

/** Pauses the active jobs. A repeated step adds to the first record. */
export function pauseJobs(client) {
  return inTransaction(client, async () => {
    await client.query(`create schema if not exists ${SCHEMA}`);
    await client.query(
      `create table if not exists ${RECORD} (jobid bigint primary key)`,
    );
    // One statement, so a job that someone turns on meanwhile is never paused
    // without a record.
    await client.query(
      `with paused as (
         update cron.job set active = false where active returning jobid
       )
       insert into ${RECORD} select jobid from paused on conflict do nothing`,
    );
  });
}

/** Turns on the recorded jobs only, and removes the record. */
export function resumeJobs(client, log) {
  return inTransaction(client, async () => {
    const [record] = await rows(
      client,
      "select to_regclass($1) is not null as found",
      [RECORD],
    );
    if (record.found) {
      const resumed = await rows(
        client,
        `update cron.job set active = true
           where jobid in (select jobid from ${RECORD}) returning jobid`,
      );
      await client.query(`drop schema ${SCHEMA} cascade`);
      log(`Resumed ${resumed.length} scheduled jobs on the new database.`);
    }
    const off = await rows(
      client,
      "select jobid, jobname from cron.job where not active order by jobid",
    );
    if (off.length)
      log(
        `Still off on the new database: ${off.map((job) => job.jobname ?? job.jobid).join(", ")}.${
          record.found
            ? " They were off before the move."
            : " There is no record of paused jobs, so turn on the ones you need."
        }`,
      );
  });
}
