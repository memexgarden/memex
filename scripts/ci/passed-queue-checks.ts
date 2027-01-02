// Checks whether a first merge queue run can reuse Checks and Lint from the
// pull request's passed CI run. Runs before `pnpm install` in the plan job.
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import {
  findPassedPullMerge,
  QUEUE_REF_PREFIX,
  queuePullNumber,
} from "./passed-merge.ts";

const COMMIT_SHA = /^[0-9a-f]{40}$/;

function commitIdentity(root: string, rev: string) {
  const [tree = "", parentLine = ""] = execFileSync(
    "git",
    ["show", "-s", "--format=%T%n%P", rev],
    { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  )
    .trimEnd()
    .split("\n");
  return { tree, parents: parentLine.split(" ").filter(Boolean) };
}

function checkQueueChecks(root: string): {
  reused: boolean;
  message: string;
} {
  const { GITHUB_EVENT_NAME, GITHUB_REF, GITHUB_RUN_ATTEMPT } = process.env;
  if (GITHUB_RUN_ATTEMPT !== "1") {
    return {
      reused: false,
      message: `Running Checks and Lint: attempt ${GITHUB_RUN_ATTEMPT || "unknown"} is not the first attempt.`,
    };
  }
  if (
    GITHUB_EVENT_NAME !== "push" ||
    !GITHUB_REF?.startsWith(QUEUE_REF_PREFIX)
  ) {
    return {
      reused: false,
      message: "Running Checks and Lint: not a main merge queue run.",
    };
  }
  const pull = queuePullNumber(GITHUB_REF);
  if (!pull) {
    return {
      reused: false,
      message: "Running Checks and Lint: queue ref has no pull request number.",
    };
  }
  const queue = commitIdentity(root, "HEAD");
  if (queue.parents.length !== 2 || !COMMIT_SHA.test(queue.tree)) {
    return {
      reused: false,
      message:
        "Running Checks and Lint: HEAD is not a two-parent merge commit.",
    };
  }
  const head = queue.parents[1]!;
  const passed = findPassedPullMerge(root, head, GITHUB_REF);
  if (!passed) {
    return {
      reused: false,
      message: `Running Checks and Lint: no passed CI run found for PR #${pull} at ${head.slice(0, 10)}.`,
    };
  }
  if (!passed.lintPassed) {
    return {
      reused: false,
      message: `Running Checks and Lint: run ${passed.runId} did not pass both Lint jobs for ${passed.commit.slice(0, 10)}.`,
    };
  }
  const tested = commitIdentity(root, passed.commit);
  if (tested.parents.length !== 2) {
    return {
      reused: false,
      message: `Running Checks and Lint: commit ${passed.commit.slice(0, 10)} is not a two-parent merge commit.`,
    };
  }
  if (tested.parents[0] !== queue.parents[0]) {
    return {
      reused: false,
      message: `Running Checks and Lint: base commit changed since ${passed.commit.slice(0, 10)}.`,
    };
  }
  if (tested.parents[1] !== queue.parents[1]) {
    return {
      reused: false,
      message: `Running Checks and Lint: pull request head changed since ${passed.commit.slice(0, 10)}.`,
    };
  }
  if (tested.tree !== queue.tree) {
    return {
      reused: false,
      message: `Running Checks and Lint: tree differs from ${passed.commit.slice(0, 10)}.`,
    };
  }
  return {
    reused: true,
    message: `Reusing Checks and Lint from commit ${passed.commit} (run ${passed.runId}).`,
  };
}

try {
  const result = checkQueueChecks(process.cwd());
  process.stdout.write(`${result.message}\n`);
  if (result.reused && process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, "passed=true\n");
  }
} catch {
  process.stdout.write("Running Checks and Lint: lookup failed.\n");
}
