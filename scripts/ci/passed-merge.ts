// Shared lookup of the pull request CI run that tested a merge commit.
// Runs before `pnpm install` in the plan job, so it imports only Node built-ins.
import { execFileSync } from "node:child_process";

export const QUEUE_REF_PREFIX = "refs/heads/gh-readonly-queue/main/";

const COMMIT_SHA = /^[0-9a-f]{40}$/;
const LINT_JOBS = ["Lint (ci-client)", "Lint (ci-workspace)"] as const;

interface RunStep {
  name: string;
  conclusion: string | null;
}

export interface RunJob {
  name: string;
  conclusion: string | null;
  steps?: RunStep[];
}

export interface PullRun {
  id: number;
  run_number: number;
  head_sha: string;
  display_title: string;
  conclusion?: string | null;
  pull_requests: { number: number }[];
}

export interface PassedPullMerge {
  commit: string;
  runId: number;
  lintPassed: boolean;
}

function git(root: string, args: string[]) {
  return execFileSync("git", args, {
    cwd: root,
    maxBuffer: 1 << 29,
    stdio: ["pipe", "pipe", "pipe"],
  });
}

function ensureCommit(root: string, commit: string) {
  try {
    git(root, ["cat-file", "-e", `${commit}^{commit}`]);
  } catch {
    git(root, ["fetch", "--quiet", "--no-tags", "origin", commit]);
  }
}

export function readActions<T>(route: string): T {
  const url = `repos/${process.env.GITHUB_REPOSITORY}/actions/${route}`;
  return JSON.parse(
    execFileSync("gh", ["api", url], {
      encoding: "utf8",
      maxBuffer: 1 << 28,
      stdio: "pipe",
      timeout: 30_000,
    }),
  );
}

export function queuePullNumber(ref: string | undefined): number | undefined {
  if (!ref?.startsWith(QUEUE_REF_PREFIX)) return undefined;
  const match = /^pr-(\d+)-/.exec(ref.slice(QUEUE_REF_PREFIX.length));
  const pull = match ? Number(match[1]) : Number.NaN;
  return Number.isInteger(pull) && pull > 0 ? pull : undefined;
}

export function hasPassedChecksAndLint(
  jobs: readonly RunJob[],
  commit: string,
): boolean {
  if (!commit) return false;
  const passed = jobs.filter(({ conclusion }) => conclusion === "success");
  const hasStep = (jobName: string, stepName: string) =>
    passed.some(
      (job) =>
        job.name === jobName &&
        Array.isArray(job.steps) &&
        job.steps.some(
          (step) => step.name === stepName && step.conclusion === "success",
        ),
    );
  return (
    passed.some(({ name }) => name === "CI passed") &&
    hasStep("Checks", `Run checks on ${commit}`) &&
    LINT_JOBS.every((jobName) => hasStep(jobName, `Run lint on ${commit}`))
  );
}

/**
 * Finds the merge commit whose full CI passed on the pull request of a queue
 * entry. A ready run can reuse the checks of its draft run for the same merge
 * commit, so the newest full pass with a passed Checks step names that commit.
 * Runs from other pull requests, other heads or ignored labels never count,
 * and the search stops at the first relevant run without a full pass.
 */
export function findPassedPullMerge(
  root: string,
  head: string,
  ref = process.env.GITHUB_REF,
): PassedPullMerge | undefined {
  const pull = queuePullNumber(ref);
  if (!pull) return undefined;
  const { workflow_runs: runs } = readActions<{ workflow_runs: PullRun[] }>(
    `workflows/ci.yml/runs?event=pull_request&head_sha=${head}&per_page=100`,
  );
  if (!Array.isArray(runs)) {
    throw new Error("Unexpected workflow runs response.");
  }
  const newest = runs
    .filter(
      (run) =>
        run.head_sha === head &&
        run.display_title !== "Ignored label" &&
        Array.isArray(run.pull_requests) &&
        run.pull_requests.some(({ number }) => number === pull),
    )
    .sort((a, b) => b.run_number - a.run_number);
  for (const run of newest) {
    const { jobs } = readActions<{ jobs: RunJob[] }>(
      `runs/${run.id}/jobs?filter=latest&per_page=100`,
    );
    if (!Array.isArray(jobs)) {
      throw new Error(`Unexpected jobs response for run ${run.id}.`);
    }
    const passed = jobs.filter(({ conclusion }) => conclusion === "success");
    if (!passed.some(({ name }) => name === "CI passed")) break;
    const commit = passed
      .find(({ name }) => name === "Checks")
      ?.steps?.find(
        ({ name, conclusion }) =>
          conclusion === "success" && name.startsWith("Run checks on "),
      )
      ?.name.slice("Run checks on ".length);
    if (!commit || !COMMIT_SHA.test(commit)) continue;
    ensureCommit(root, commit);
    const parent = git(root, ["rev-parse", `${commit}^2`])
      .toString("utf8")
      .trim();
    if (parent === head) {
      return {
        commit,
        runId: run.id,
        lintPassed: hasPassedChecksAndLint(jobs, commit),
      };
    }
    break;
  }
  return undefined;
}

export function passedMergeOf(root: string, head: string): string {
  const found = findPassedPullMerge(root, head);
  if (!found) {
    throw new Error(`No passed CI run of ${head} names its merge commit.`);
  }
  return found.commit;
}
