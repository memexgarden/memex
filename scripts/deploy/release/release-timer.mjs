/* oxlint-disable no-console -- The workflow log shows why a release starts or waits. */
// GitHub starts scheduled workflows hours late or not at all. So
// `release-timer.yml` runs this file also after each passed CI run of `main`:
//
// - `hourly` waits until the newest release, except a daily one, is an hour old.
// - `daily` checks whether today's daily release still has to start.
//
// Each command writes `start=true` when the workflow must start the release.
// No hourly release starts while a failed one waits for its fix.
import { appendFileSync, realpathSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { fetchJson } from "./actions-api.mjs";
import { githubApi, readBlockState } from "./release-block.mjs";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** The daily release tests an older commit, so it does not start the hour. */
const DAILY_TITLE = "Release (daily)";

/** Milliseconds until the given release is an hour old. */
export function waitForHourly(newestRelease, now) {
  if (!newestRelease) return 0;
  return Math.max(0, Date.parse(newestRelease) + HOUR - now);
}

/** The daily release starts once in each day, which begins at 03:13 UTC. */
export function dailyIsDue(newestDaily, now) {
  const today = new Date(now).setUTCHours(3, 13, 0, 0);
  const dayStart = today <= now ? today : today - DAY;
  return !newestDaily || Date.parse(newestDaily) < dayStart;
}

const AUTOMATION = "github-actions[bot]";

/**
 * A release that a person started and that failed does not count. It can be one
 * that the operator did not approve, and that must not delay the next release.
 */
function counts(/** @type {{ conclusion?: string | null, actor?: { login: string } | null }} */ run) {
  return (
    run.actor?.login === AUTOMATION ||
    !["failure", "cancelled", "timed_out"].includes(run.conclusion ?? "")
  );
}

export async function decideStart({
  command,
  read,
  isBlocked,
  now = Date.now,
  wait = (/** @type {number} */ delay) => sleep(delay),
  log = console.log,
}) {
  const daily = command === "daily";
  if (!daily && command !== "hourly") {
    throw new Error(`Unknown command ${command}. Use hourly or daily.`);
  }
  const workflow = daily ? "release-daily.yml" : "release.yml";
  const newest = async () =>
    (
      await read(`${workflow}/runs?branch=main&event=workflow_dispatch&per_page=20`)
    ).workflow_runs.find(
      (run) =>
        counts(run) && (daily || run.display_title !== DAILY_TITLE),
    )?.created_at;
  if (daily) {
    if (!dailyIsDue(await newest(), now())) {
      log("The daily release of today has started already.");
      return false;
    }
  } else {
    // A person can start a release during the wait, and the hour starts again.
    for (;;) {
      const delay = waitForHourly(await newest(), now());
      if (delay === 0) break;
      log(`The next release can start in ${Math.ceil(delay / MINUTE)} min.`);
      await wait(delay);
    }
  }
  // After the wait, because a fix can be merged during it. The daily phone tests
  // run in any case, and the block then stops only their release.
  if (!daily && (await isBlocked())) {
    log("A failed release waits for its fix, so no release starts.");
    return false;
  }
  const { state } = await read(workflow);
  if (state !== "active") {
    log(`${workflow} is paused (${state}), so no release starts.`);
    return false;
  }
  return true;
}

async function main() {
  const { GITHUB_REPOSITORY, GITHUB_TOKEN, GITHUB_OUTPUT } = process.env;
  const base = `https://api.github.com/repos/${GITHUB_REPOSITORY}/actions/workflows`;
  const headers = {
    Accept: "application/vnd.github+json",
    Authorization: `Bearer ${GITHUB_TOKEN}`,
  };
  const start = await decideStart({
    command: process.argv[2],
    read: async (route) =>
      (await fetchJson(fetch, `${base}/${route}`, headers)).data,
    isBlocked: async () => {
      const api = githubApi({ token: GITHUB_TOKEN });
      const state = await readBlockState(api, { repository: GITHUB_REPOSITORY });
      return state.blocked;
    },
  });
  appendFileSync(GITHUB_OUTPUT, `start=${start}\n`);
}

if (
  process.argv[1] &&
  realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  await main();
}
