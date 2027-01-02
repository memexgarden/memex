import { appendFileSync } from "node:fs";
import {
  hasPassedChecksAndLint,
  type PullRun,
  readActions,
  type RunJob,
} from "./passed-merge.ts";

function passedDraft(): number | undefined {
  const { HEAD_SHA, PR_NUMBER, GITHUB_RUN_ID, GITHUB_SHA } = process.env;
  const { workflow_runs } = readActions<{ workflow_runs: PullRun[] }>(
    `workflows/ci.yml/runs?event=pull_request&head_sha=${HEAD_SHA}&per_page=100`,
  );
  if (!Array.isArray(workflow_runs)) {
    return;
  }
  // Do not search past a newer failure for an older passing draft.
  const latest = workflow_runs
    .filter(
      (run) =>
        run.id !== Number(GITHUB_RUN_ID) &&
        run.head_sha === HEAD_SHA &&
        run.display_title !== "Ignored label" &&
        Array.isArray(run.pull_requests) &&
        run.pull_requests.some((pr) => pr.number === Number(PR_NUMBER)),
    )
    .sort((a, b) => b.run_number - a.run_number)[0];
  if (latest?.display_title !== "Draft CI" || latest.conclusion !== "success") {
    return;
  }

  // The runs API lists the branch head. The Checks step names the merge
  // commit that Actions tested, which also identifies the base revision.
  const { jobs } = readActions<{ jobs: RunJob[] }>(
    `runs/${latest.id}/jobs?filter=latest&per_page=100`,
  );
  if (Array.isArray(jobs) && hasPassedChecksAndLint(jobs, GITHUB_SHA ?? "")) {
    return latest.id;
  }
}

try {
  const run = passedDraft();
  if (run) {
    process.stdout.write(`Reusing Checks and Lint from Draft CI run ${run}.\n`);
    appendFileSync(process.env.GITHUB_OUTPUT!, "passed=true\n");
  }
} catch {
  process.stdout.write(
    "Could not confirm Draft CI. Running Checks and Lint.\n",
  );
}
