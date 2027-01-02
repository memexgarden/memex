/* oxlint-disable no-console */
// Chooses the black box groups of the extension that `ci.yml` runs:
//
// - `extension-groups`: a JSON list, the matrix of the job.
// - `extension-markers`: the key of the marker that each passed group saves.
//
// A pull request compares its merge commit with `main`, and leaves out a group
// that passed for the same files in an earlier run. A queue entry compares with
// the merge commit that passed the full CI of its pull request. `main` runs no
// group, because each release and the daily run have the full suite.
//
// `node scripts/ci/plan-extension.ts --base <commit>` prints the groups for
// HEAD. It runs before the install, so it can import only built-in Node modules
// and files of this repository.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  loadProjectCiInputs,
  type ProjectCiInputs,
  readGitEntries,
  type StageEntry,
} from "../ci-inputs.ts";
import { EXTENSION_GROUPS, groupsReachedBy } from "./extension-inputs.ts";
import {
  passedMergeOf,
  type PullRun,
  QUEUE_REF_PREFIX,
  readActions,
  type RunJob,
} from "./passed-merge.ts";

/** One key for each group, from the files that can change its result. */
export function groupKeys(
  entries: readonly StageEntry[],
  project: ProjectCiInputs,
): Map<string, string> {
  const hashes = new Map(
    EXTENSION_GROUPS.map((group) => [group, createHash("sha256")]),
  );
  for (const { mode, sha, file } of entries) {
    for (const group of groupsReachedBy(file, project)) {
      hashes.get(group)!.update(`${mode} ${sha}\t${file}\n`);
    }
  }
  return new Map(
    [...hashes].map(([group, hash]) => [
      group,
      `${group}-passed-${hash.digest("hex")}`,
    ]),
  );
}

export function changedGroups(root: string, base: string) {
  const project = loadProjectCiInputs(root);
  const before = groupKeys(readGitEntries(root, base), project);
  const after = groupKeys(readGitEntries(root, "HEAD"), project);
  return [...after].filter(([group, key]) => before.get(group) !== key);
}

const commitAt = (root: string, name: string) =>
  execFileSync("git", ["rev-parse", name], {
    cwd: root,
    encoding: "utf8",
  }).trim();

/** The markers that earlier runs of this pull request saved. */
function passedKeys(): Set<string> {
  const { GITHUB_REPOSITORY, GITHUB_REF, GITHUB_RUN_ATTEMPT } = process.env;
  // A run of all jobs again ignores earlier passes.
  if (GITHUB_RUN_ATTEMPT !== "1") return new Set();
  try {
    const answer = execFileSync(
      "gh",
      [
        "api",
        `repos/${GITHUB_REPOSITORY}/actions/caches?ref=${GITHUB_REF}&key=extension-&per_page=100`,
        "--jq",
        ".actions_caches[].key",
      ],
      { encoding: "utf8", stdio: "pipe" },
    );
    return new Set(answer.split("\n").filter(Boolean));
  } catch {
    console.log(
      "::warning::The lookup of passed extension groups failed, so they run.",
    );
    return new Set();
  }
}

/**
 * A marker stays after a later failure of the same files, such as a failed run
 * again. So the newest run of the group on this commit must not have failed.
 */
function failedLater(head: string): Set<string> {
  const { workflow_runs: runs } = readActions<{ workflow_runs: PullRun[] }>(
    `workflows/ci.yml/runs?event=pull_request&head_sha=${head}&per_page=20`,
  );
  const results = new Map<string, boolean>();
  for (const { id } of runs.toSorted((a, b) => b.run_number - a.run_number)) {
    if (id === Number(process.env.GITHUB_RUN_ID)) continue;
    const { jobs } = readActions<{ jobs: RunJob[] }>(
      `runs/${id}/jobs?filter=latest&per_page=100`,
    );
    for (const { name, conclusion } of jobs) {
      const group = EXTENSION_GROUPS.find((item) =>
        name.endsWith(`Black box (${item})`),
      );
      if (!group || !conclusion || conclusion === "skipped") continue;
      if (!results.has(group)) results.set(group, conclusion === "success");
    }
  }
  return new Set([...results].filter(([, ok]) => !ok).map(([group]) => group));
}

type Choice = readonly (readonly [group: string, key: string])[];

function chooseGroups(root: string): Choice {
  const { GITHUB_EVENT_NAME, GITHUB_REF, REDUCED } = process.env;
  if (REDUCED === "true") return [];
  if (GITHUB_EVENT_NAME === "pull_request") {
    const changed = changedGroups(root, "HEAD^1");
    if (changed.length === 0) return [];
    const passed = passedKeys();
    if (!changed.some(([, key]) => passed.has(key))) return changed;
    const failed = failedLater(commitAt(root, "HEAD^2"));
    return changed.filter(
      ([group, key]) => !passed.has(key) || failed.has(group),
    );
  }
  if (!GITHUB_REF?.startsWith(QUEUE_REF_PREFIX)) return [];
  const head = commitAt(root, "HEAD^2");
  // Only a pull request can find the markers that its own runs saved.
  return changedGroups(root, passedMergeOf(root, head)).map(([group]) => [
    group,
    "",
  ]);
}

function main() {
  const root = process.cwd();
  const [option, base] = process.argv.slice(2);
  let choice: Choice;
  if (option === "--base" && base) {
    choice = changedGroups(root, base);
  } else if (option) {
    throw new Error(`Unknown option ${option}.`);
  } else {
    try {
      choice = chooseGroups(root);
    } catch (error) {
      const [reason] = String(error).split("\n");
      console.log(
        `::warning::The choice of extension groups failed, so all run. ${reason}`,
      );
      choice = EXTENSION_GROUPS.map((group) => [group, ""]);
    }
  }
  const groups = choice.map(([group]) => group);
  console.error(`Extension groups: ${groups.join(", ") || "none"}.`);
  const text = [
    `extension-groups=${JSON.stringify(groups)}`,
    `extension-markers=${JSON.stringify(Object.fromEntries(choice))}`,
    "",
  ].join("\n");
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, text);
  } else process.stdout.write(text);
}

if (
  process.argv[1] &&
  realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
) {
  main();
}
