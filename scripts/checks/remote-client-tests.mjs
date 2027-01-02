/* oxlint-disable no-console -- The result goes to the output of the affected checks. */
// Runs selected client tests on GitHub before a branch is pushed.
//
//   node scripts/checks/remote-client-tests.mjs --base <commit> <test file>...
//
// It pushes the files of HEAD as one commit on a temporary branch, waits for
// `.github/workflows/affected-tests.yml` and deletes the branch. The branch of
// the change and its pull request stay as they are. Exit 0 means that all tests
// passed, 1 that a test failed, and UNAVAILABLE that GitHub gave no answer.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import { hostname } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { githubRepository } from "../github-repository.ts";

/** Above this count GitHub is faster than two local workers. */
export const REMOTE_TEST_LIMIT = 80;
export const UNAVAILABLE = 75;
export const WORKFLOW = ".github/workflows/affected-tests.yml";

const FILES_PER_SHARD = 20;
const MAX_SHARDS = 8;
const POLL_MS = Number(process.env.MEMEX_REMOTE_TESTS_POLL_MS ?? 5000);
// A busy GitHub must not hold up the checks, so each stage has a limit.
const START_LIMIT_MS = POLL_MS * 24;
const RUN_LIMIT_MS = POLL_MS * 120;

export function remoteRunMessage(tests) {
  const count = Math.min(MAX_SHARDS, Math.ceil(tests.length / FILES_PER_SHARD));
  const shards = Array.from({ length: count }, (_, i) => `${i + 1}/${count}`);
  return JSON.stringify({ shards, tests });
}

class Unavailable extends Error {}

const root = process.cwd();
const run = (program, args, input) => {
  const result = spawnSync(program, args, {
    cwd: root,
    encoding: "utf8",
    input,
    maxBuffer: 1 << 28,
  });
  if (result.error || result.status !== 0) {
    const reason = result.error?.message ?? result.stderr.trim();
    throw new Unavailable(`${program} ${args[0]} failed: ${reason}`);
  }
  return result.stdout.trim();
};
const api = (route) => JSON.parse(run("gh", ["api", route]));

/** One branch for each worktree and branch, so a new run replaces the old one. */
function temporaryBranch() {
  const head = run("git", ["rev-parse", "--abbrev-ref", "HEAD"]);
  const id = createHash("sha256")
    .update([hostname(), root, head].join("\n"))
    .digest("hex")
    .slice(0, 16);
  return `affected-tests/${id}`;
}

async function findRun(repo, commit) {
  const deadline = Date.now() + START_LIMIT_MS;
  while (Date.now() < deadline) {
    const { workflow_runs: runs } = api(
      `repos/${repo}/actions/runs?head_sha=${commit}&event=push`,
    );
    const found = runs.find(({ path: file }) => file.startsWith(WORKFLOW));
    if (found) return found;
    await sleep(POLL_MS);
  }
  throw new Unavailable("GitHub did not start the run in time.");
}

async function waitForRun(repo, id) {
  const started = Date.now();
  while (Date.now() - started < RUN_LIMIT_MS) {
    const { status, conclusion } = api(`repos/${repo}/actions/runs/${id}`);
    if (status === "completed") return conclusion;
    if (status === "queued" && Date.now() - started > START_LIMIT_MS) {
      throw new Unavailable("GitHub had no free machine in time.");
    }
    await sleep(POLL_MS);
  }
  throw new Unavailable("The run took too long.");
}

/** Whether a test failed, not the setup of its job. */
function reportFailedTests(repo, id) {
  const { jobs } = api(`repos/${repo}/actions/runs/${id}/jobs?per_page=100`);
  const failed = jobs.filter(({ steps }) =>
    steps?.some(
      ({ name, conclusion }) =>
        name === "Run tests" && conclusion === "failure",
    ),
  );
  for (const job of failed) {
    console.error(`\n${job.name}: ${job.html_url}`);
    let log;
    try {
      log = run("gh", ["api", `repos/${repo}/actions/jobs/${job.id}/logs`]);
    } catch (error) {
      // The test failed all the same.
      console.error(error.message);
      continue;
    }
    const lines = log.split("\n").map((l) => l.replace(/^\S+Z /, ""));
    const start = lines.findIndex((l) => l.includes("Failed Tests"));
    const shown = start < 0 ? lines.slice(-120) : lines.slice(start);
    console.error(shown.slice(0, 200).join("\n"));
  }
  return failed.length > 0;
}

async function runRemoteTests(base, tests) {
  if (!existsSync(path.join(root, WORKFLOW))) {
    throw new Unavailable("This checkout has no workflow for it.");
  }
  if (run(process.execPath, ["scripts/pr-ready.ts", "mode"]) !== "remote") {
    throw new Unavailable("This repository does not run checks on GitHub.");
  }
  // The copy can be public, so this never relies on a scan of the caller.
  run(process.execPath, ["scripts/checks/check-secrets.ts", "--base", base]);
  const repository = githubRepository(root);
  if (!repository) throw new Unavailable("There is no GitHub repository.");
  const repo = `${repository.owner}/${repository.name}`;
  const branch = temporaryBranch();
  const commit = run(
    "git",
    ["commit-tree", "HEAD^{tree}", "-p", base, "-F", "-"],
    remoteRunMessage(tests),
  );

  let runId;
  let finished = false;
  // Detached, because the parent stops this process shortly after a signal.
  const cleanUp = () => {
    const start = (program, args) =>
      spawn(program, args, {
        cwd: root,
        detached: true,
        stdio: "ignore",
      })
        .on("error", () => {})
        .unref();
    if (runId && !finished) {
      start("gh", [
        "api",
        "--method",
        "POST",
        `repos/${repo}/actions/runs/${runId}/cancel`,
      ]);
    }
    // A newer run can have replaced the commit, and keeps its branch.
    start("git", [
      "push",
      "--quiet",
      `--force-with-lease=refs/heads/${branch}:${commit}`,
      "origin",
      `:refs/heads/${branch}`,
    ]);
  };
  const stop = () => {
    cleanUp();
    process.exit(143);
  };
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
    process.once(signal, stop);
  }
  try {
    run("git", [
      "push",
      "--quiet",
      "--force",
      "origin",
      `${commit}:refs/heads/${branch}`,
    ]);
    const found = await findRun(repo, commit);
    runId = found.id;
    console.log(found.html_url);
    const conclusion = await waitForRun(repo, runId);
    finished = true;
    if (conclusion === "success") return 0;
    if (reportFailedTests(repo, runId)) return 1;
    throw new Unavailable(`The run ended with ${conclusion}.`);
  } finally {
    cleanUp();
  }
}

if (
  process.argv[1] &&
  realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
) {
  const { values, positionals } = parseArgs({
    options: { base: { type: "string" } },
    allowPositionals: true,
  });
  try {
    process.exitCode = await runRemoteTests(values.base, positionals);
  } catch (error) {
    if (!(error instanceof Unavailable)) throw error;
    console.error(error.message);
    process.exitCode = UNAVAILABLE;
  }
}
