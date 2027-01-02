import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { parse } from "yaml";
import {
  dailyIsDue,
  decideStart,
  waitForHourly,
} from "./deploy/release/release-timer.mjs";

const at = (time: string) => Date.parse(`2026-12-30T${time}:00Z`);
const iso = (time: string) => new Date(at(time)).toISOString();
const workflow = (name: string) =>
  parse(
    readFileSync(
      new URL(`../.github/workflows/${name}`, import.meta.url),
      "utf8",
    ),
  );

function github(
  runs: string[],
  state = "active",
  dailyReleases: string[] = [],
  /** What GitHub reports about a run besides its start. */
  details: Record<
    string,
    { conclusion: string; actor: { login: string } }
  > = {},
  blockedUntil = 0,
) {
  let clock = at("10:00");
  const waits: number[] = [];
  return {
    waits,
    start: (command: string) =>
      decideStart({
        command,
        read: async (route: string) =>
          route.includes("/runs?")
            ? {
                workflow_runs: runs
                  .filter((run) => Date.parse(run) <= clock)
                  .toReversed()
                  .map((created_at) => ({
                    created_at,
                    ...details[created_at],
                    display_title: dailyReleases.includes(created_at)
                      ? "Release (daily)"
                      : "Release (hourly)",
                  })),
              }
            : { state },
        isBlocked: async () => clock < blockedUntil,
        now: () => clock,
        wait: async (delay: number) => {
          waits.push(delay / 60_000);
          clock += delay;
        },
        log: () => {},
      }),
  };
}

test("a release waits until the last one is an hour old", () => {
  assert.equal(waitForHourly(undefined, at("10:00")), 0);
  assert.equal(waitForHourly(iso("08:30"), at("10:00")), 0);
  assert.equal(waitForHourly(iso("09:40"), at("10:00")), 40 * 60_000);
});

test("the hour starts again when a person releases during the wait", async () => {
  const quiet = github([iso("08:00")]);
  assert.equal(await quiet.start("hourly"), true);
  assert.deepEqual(quiet.waits, []);
  const busy = github([iso("09:40"), iso("10:10")]);
  assert.equal(await busy.start("hourly"), true);
  assert.deepEqual(busy.waits, [40, 30]);
});

test("a daily release with an older commit does not start the hour", async () => {
  const release = github([iso("08:00"), iso("09:50")], "active", [
    iso("09:50"),
  ]);
  assert.equal(await release.start("hourly"), true);
  assert.deepEqual(release.waits, []);
  assert.ok(
    workflow("release.yml")["run-name"].startsWith(
      "Release (${{ inputs.cadence }})",
    ),
  );
});

test("a release that nobody approved does not hold back an automatic one", async () => {
  const last = (login: string, conclusion: string) => {
    const time = iso("09:50");
    return github([iso("08:00"), time], "active", [], {
      [time]: { conclusion, actor: { login } },
    });
  };
  const denied = last("someone", "failure");
  assert.equal(await denied.start("hourly"), true);
  assert.deepEqual(denied.waits, []);
  const approved = last("someone", "success");
  assert.equal(await approved.start("hourly"), true);
  assert.deepEqual(approved.waits, [50]);
  // A failed automatic release still counts, so that it does not repeat at once.
  const failed = last("github-actions[bot]", "failure");
  assert.equal(await failed.start("hourly"), true);
  assert.deepEqual(failed.waits, [50]);

  const daily = (login: string) =>
    github([iso("04:00")], "active", [], {
      [iso("04:00")]: { conclusion: "failure", actor: { login } },
    }).start("daily");
  assert.equal(await daily("someone"), true);
  assert.equal(await daily("github-actions[bot]"), false);
});

test("the daily release is due once after 03:13 UTC", () => {
  const yesterday = "2026-12-29T03:20:00Z";
  assert.equal(dailyIsDue(yesterday, at("02:00")), false);
  assert.equal(dailyIsDue(yesterday, at("03:13")), true);
  assert.equal(dailyIsDue(iso("03:13"), at("09:00")), false);
  assert.equal(dailyIsDue("2026-12-28T03:20:00Z", at("02:00")), true);
  assert.equal(dailyIsDue(undefined, at("02:00")), true);
});

test("the timer checks the daily release after it waited for the hourly one", () => {
  const names = workflow("release-timer.yml").jobs.start.steps.map(
    (step: { id?: string }) => step.id,
  );
  assert.ok(names.indexOf("hourly") < names.indexOf("daily"));
});

test("a paused workflow starts no release", async () => {
  for (const command of ["hourly", "daily"]) {
    assert.equal(await github([]).start(command), true);
    const paused = github([], "disabled_manually");
    assert.equal(await paused.start(command), false);
  }
  await assert.rejects(github([]).start("weekly"), /Unknown command weekly/);
});

test("no hourly release starts while a failed one waits for its fix", async () => {
  const blocked = github([], "active", [], {}, at("23:00"));
  assert.equal(await blocked.start("hourly"), false);
  // It also runs the daily phone tests. The block stops only its release.
  assert.equal(await blocked.start("daily"), true);
  // The fix is merged while the timer waits for the hour.
  const fixed = github([iso("09:50")], "active", [], {}, at("10:30"));
  assert.equal(await fixed.start("hourly"), true);
});

test("the schedule and a passed push run of main in this repository wake the timer", () => {
  const { on, concurrency, jobs } = workflow("release-timer.yml");
  assert.equal(concurrency, undefined);
  assert.deepEqual(on, {
    schedule: [{ cron: "43 * * * *" }],
    workflow_run: {
      workflows: ["CI"],
      types: ["completed"],
      branches: ["main"],
    },
  });
  assert.equal(workflow("ci.yml").name, "CI");
  assert.deepEqual(jobs.start.concurrency, {
    group: "release-timer",
    "cancel-in-progress": false,
  });
  const condition = jobs.start.if.replace(/\s+/g, " ");
  assert.equal(
    condition,
    "${{ github.run_attempt == 1 && (github.event_name == 'schedule' || " +
      "(github.event.workflow_run.event == 'push' && " +
      "github.event.workflow_run.conclusion == 'success' && " +
      "github.event.workflow_run.head_repository.full_name == github.repository)) }}",
  );
  assert.deepEqual(jobs.start.permissions, {
    actions: "write",
    contents: "read",
    issues: "read",
    "pull-requests": "read",
  });
});
