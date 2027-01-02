import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { parse } from "yaml";
import { runOpsWorkflow } from "./deploy/release/ops-run.mjs";

type Step = { name?: string; if?: string; run?: string; uses?: string };
type Job = {
  uses?: string;
  needs?: string | string[];
  if?: string;
  secrets?: string;
  with?: Record<string, unknown>;
  environment?: unknown;
  outputs?: Record<string, string>;
  steps?: Step[];
};
type Workflow = {
  on: Record<string, { outputs?: Record<string, { value: string }> } | null>;
  jobs: Record<string, Job>;
};

const folder = new URL("../.github/workflows/", import.meta.url);
const workflows = readdirSync(folder)
  .filter((name) => name.startsWith("release") && name.endsWith(".yml"))
  .map((name) => ({
    name,
    workflow: parse(readFileSync(new URL(name, folder), "utf8")) as Workflow,
  }));
const find = (name: string) =>
  workflows.find((entry) => entry.name === name)!.workflow;

const CONFIRM = "./.github/workflows/release-confirm.yml";

/** Every job that a job waits for, directly or through another job. */
function waitsFor(jobs: Record<string, Job>, name: string): Set<string> {
  const found = new Set<string>();
  const visit = (job: string) => {
    for (const need of [jobs[job]!.needs ?? []].flat()) {
      if (!found.has(need)) {
        found.add(need);
        visit(need);
      }
    }
  };
  visit(name);
  return found;
}

test("each release that a person can start waits for the confirmation first", () => {
  // The first changes nothing live, and the second can only stop releases.
  const harmless = new Set(["release-rehearsal.yml", "release-blocked.yml"]);
  const startable = workflows.filter(
    ({ name, workflow }) =>
      "workflow_dispatch" in workflow.on && !harmless.has(name),
  );
  assert.deepEqual(startable.map(({ name }) => name).toSorted(), [
    "release-daily.yml",
    "release-extension-follow-up.yml",
    "release.yml",
  ]);
  for (const { name, workflow } of startable) {
    assert.equal(workflow.jobs.confirm!.uses, CONFIRM, name);
    assert.equal(workflow.jobs.confirm!.if, undefined, name);
    for (const job of Object.keys(workflow.jobs)) {
      if (job !== "confirm") {
        assert.ok(
          waitsFor(workflow.jobs, job).has("confirm"),
          `${job} in ${name} starts before the confirmation`,
        );
      }
    }
  }
});

test("each job that publishes or starts a release refuses a second attempt", () => {
  // `release-daily.yml` asks again in its last step, and the timer has its own condition.
  const ownRule = new Set(["release-daily.yml", "release-timer.yml"]);
  const guarded: string[] = [];
  for (const { name, workflow } of workflows) {
    if (ownRule.has(name)) continue;
    for (const [id, job] of Object.entries(workflow.jobs)) {
      const startsRelease = job.steps?.some(({ run }) =>
        run?.includes("gh workflow run release.yml"),
      );
      const editsRelease = job.steps?.some(({ run }) =>
        /gh release (?:create|edit|upload)/.test(run ?? ""),
      );
      if (job.environment !== "production" && !startsRelease && !editsRelease) {
        continue;
      }
      const [first] = job.steps!;
      assert.equal(first?.name, "Refuse a second attempt", `${id} in ${name}`);
      assert.match(first?.if ?? "", /github\.run_attempt > 1/);
      assert.match(first?.run ?? "", /exit 1/);
      guarded.push(`${name}#${id}`);
    }
  }
  assert.deepEqual(guarded.toSorted(), [
    "release-agent-plugins.yml#plugin-chatgpt",
    "release-agent-plugins.yml#plugin-claude",
    "release-agent-plugins.yml#plugin-grok",
    "release-extension-follow-up.yml#follow-up",
    "release-extension.yml#release",
    "release-mobile-native-android.yml#android",
    "release-mobile-native-ios.yml#ios",
    "release-mobile-ota.yml#publish",
    "release-native.yml#promote",
    "release-native.yml#publish-native",
    "release-obsidian.yml#release",
    "release-pipeline.yml#backend",
    "release-sdk.yml#release",
    "release.yml#finalize-native",
  ]);
  assert.match(
    find("release-timer.yml").jobs.start!.if!,
    /run_attempt == 1 &&/,
  );
});

test("the daily release asks again before it starts the release", () => {
  const { jobs } = find("release-daily.yml");
  assert.equal(jobs["confirm-dispatch"]!.uses, CONFIRM);
  assert.ok(waitsFor(jobs, "dispatch").has("confirm-dispatch"));
  // GitHub reuses the passed confirmation when a person runs only `dispatch` again.
  assert.equal(
    jobs.dispatch!.steps![0]!.if,
    "${{ needs.confirm-dispatch.outputs.attempt != github.run_attempt }}",
  );
  assert.match(jobs.dispatch!.steps![0]!.run!, /exit 1/);
  // Without these two mappings the attempt is empty and each daily release stops.
  const confirmation = find("release-confirm.yml");
  assert.equal(
    confirmation.on.workflow_call!.outputs!.attempt!.value,
    "${{ jobs.confirm.outputs.attempt }}",
  );
  assert.equal(
    confirmation.jobs.confirm!.outputs!.attempt,
    "${{ github.run_attempt }}",
  );
  for (const job of ["confirm", "confirm-dispatch"]) {
    assert.deepEqual(jobs[job]!.with, { repeatable: true });
  }
});

test("only the account of GitHub Actions passes without an approval", () => {
  const text = readFileSync(new URL("release-confirm.yml", folder), "utf8");
  assert.match(
    text,
    /AUTOMATIC: \$\{\{ github\.triggering_actor == 'github-actions\[bot\]' \}\}/,
  );
  const { confirm } = find("release-confirm.yml").jobs;
  assert.equal(confirm!.if, undefined);
  const [branch, attempt] = confirm!.steps!;
  assert.equal(branch!.if, "${{ github.ref != 'refs/heads/main' }}");
  assert.equal(
    attempt!.if,
    "${{ github.run_attempt > 1 && !inputs.repeatable }}",
  );
  const ask = confirm!.steps!.at(-1)!;
  assert.equal(ask.if, "${{ env.AUTOMATIC != 'true' }}");
  assert.match(ask.run!, /confirm-start\.mjs/);
});

function operations({
  shownAfter = 0,
  fails = false,
}: { shownAfter?: number; fails?: boolean } = {}) {
  const started: string[][] = [];
  const watched: string[][] = [];
  let lists = 0;
  const done = runOpsWorkflow(
    {
      repository: "example/operations",
      workflow: "confirm-release.yml",
      displayTitle: "confirm release id-1",
      inputs: { run_id: "42", request_id: "id-1" },
    },
    {
      gh: (args) => {
        if (args[0] === "workflow") {
          started.push(args);
          return "";
        }
        lists += 1;
        const other = { databaseId: 6, displayTitle: "confirm release id-0" };
        const own = { databaseId: 7, displayTitle: "confirm release id-1" };
        return JSON.stringify(lists > shownAfter ? [other, own] : [other]);
      },
      watch: (args) => {
        watched.push(args);
        if (fails) throw new Error("Command failed: gh run watch");
      },
      wait: async () => {},
      log: () => {},
    },
  );
  return { done, started, watched };
}

test("starts the operations workflow and waits for its own run", async () => {
  const { done, started, watched } = operations({ shownAfter: 2 });
  await done;
  assert.deepEqual(
    started.map((args) => args.join(" ")),
    [
      "workflow run confirm-release.yml -R example/operations -f run_id=42 -f request_id=id-1",
    ],
  );
  assert.deepEqual(watched, [
    ["run", "watch", "7", "-R", "example/operations", "--exit-status"],
  ]);
});

test("a denied or missing approval stops the release", async () => {
  await assert.rejects(operations({ fails: true }).done, /Command failed/);
  await assert.rejects(operations({ shownAfter: 99 }).done, /Timed out/);
});
