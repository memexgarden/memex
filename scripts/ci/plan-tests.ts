/* oxlint-disable no-console */
// The outputs of the plan step that chooses the tests of a pull request or
// merge queue run: `<suite>-tests`, a JSON list or "" for all tests, and
// `<suite>-shards`, the matrix of the job. It runs before the install, so it
// can import only built-in Node modules and files of this repository.
//
// A pull request compares with one of the last commits of `main` whose full
// suite passed, which its full marker proves. `main` always runs full suites
// when it has no full marker, and only full markers on `main` serve as
// baselines. A queue entry compares with the merge commit that passed the full
// CI of its pull request, also when that run selected tests or reused markers.
//
// `node scripts/ci/plan-tests.ts --base <commit>` prints the selection of the
// Git index against any commit, without a look at the markers.
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { revisionOrder } from "../../server/scripts/database/migration-plan.mjs";
import {
  loadProjectCiInputs,
  readGitEntries,
  type StageEntry,
} from "../ci-inputs.ts";
import { APP_SUITES, hostedMarkerKeys } from "./job-inputs.ts";
import { passedMergeOf, QUEUE_REF_PREFIX } from "./passed-merge.ts";
import {
  createSelector,
  SELECTED_SUITES,
  type SelectedSuite,
  type Selection,
  shardsFor,
  type Snapshot,
} from "./test-selection.ts";

const COMMITS_TO_TRY = 5;
const HAS_REFERENCES = /\.(?:[cm]?[jt]sx?|sh|css|html)$/;

const git = (root: string, args: string[], input?: string) =>
  execFileSync("git", args, {
    cwd: root,
    input,
    maxBuffer: 1 << 29,
    stdio: ["pipe", "pipe", "pipe"],
  });

function readBlobs(root: string, shas: readonly string[]) {
  const output = git(root, ["cat-file", "--batch"], `${shas.join("\n")}\n`);
  const texts = new Map<string, string>();
  let at = 0;
  for (const sha of shas) {
    const end = output.indexOf("\n", at);
    const [, type, size] = output.toString("utf8", at, end).split(" ");
    if (type !== "blob") throw new Error(`Git has no file ${sha}.`);
    const start = end + 1;
    at = start + Number(size) + 1;
    texts.set(sha, output.toString("utf8", start, at - 1));
  }
  return texts;
}

/** The files that git tracks, read from the checkout. */
export function snapshotOfIndex(root: string, commit = "HEAD"): Snapshot {
  return {
    entries: readGitEntries(root),
    order: JSON.stringify(revisionOrder(root, commit)),
    read: (file) => readFileSync(path.join(root, file), "utf8"),
  };
}

/** A commit, read through the snapshot of another state of the repository. */
export function snapshotOf(
  root: string,
  commit: string,
  index: Snapshot,
): Snapshot {
  // The plan job has a clone without old file contents. A diff gets all that
  // differ in one request, and `cat-file` would send one for each file.
  git(root, ["diff", "--cached", "--shortstat", commit]);
  const same = new Map(index.entries.map(({ file, sha }) => [file, sha]));
  const entries = readGitEntries(root, commit);
  const changed = new Map<string, StageEntry>();
  for (const entry of entries) {
    if (HAS_REFERENCES.test(entry.file) && same.get(entry.file) !== entry.sha) {
      changed.set(entry.file, entry);
    }
  }
  const texts = readBlobs(root, [
    ...new Set([...changed.values()].map(({ sha }) => sha)),
  ]);
  return {
    entries,
    order: JSON.stringify(revisionOrder(root, commit)),
    read: (file) => {
      const entry = changed.get(file);
      return entry ? texts.get(entry.sha)! : index.read(file);
    },
  };
}

/** The marker keys of full passes that runs on `main` saved. */
function markersOfMain(suite: SelectedSuite): Set<string> {
  const query = `ref=refs/heads/main&key=${suite}-passed-&per_page=100`;
  const answer = execFileSync(
    "gh",
    [
      "api",
      `repos/${process.env.GITHUB_REPOSITORY}/actions/caches?${query}`,
      "--jq",
      ".actions_caches[].key",
    ],
    { encoding: "utf8", stdio: "pipe" },
  );
  return new Set(answer.split("\n").filter(Boolean));
}

type Selections = Map<SelectedSuite, Selection>;

/** Compares each suite with the newest commit that has its marker. */
export function selectSincePassed(
  root: string,
  commits: readonly string[],
  markers: ReadonlyMap<SelectedSuite, ReadonlySet<string>>,
  browserBlocked = false,
  suites: readonly SelectedSuite[] = SELECTED_SUITES,
) {
  const project = loadProjectCiInputs(root);
  const index = snapshotOfIndex(root);
  const selector = createSelector(root, index);
  const result: Selections = new Map();
  if (browserBlocked && suites.includes("browser")) {
    result.set("browser", {
      full: true,
      reason: "this head requires fresh browser evidence",
    });
  }
  let open = suites.filter(
    (suite) =>
      !(suite === "browser" && browserBlocked) && markers.get(suite)?.size,
  );
  for (const commit of commits) {
    if (open.length === 0) break;
    const before = snapshotOf(root, commit, index);
    const { order, entries, read } = before;
    const keys = hostedMarkerKeys(order, entries, project, read);
    const passed = open.filter((suite) => markers.get(suite)!.has(keys[suite]));
    if (passed.length === 0) continue;
    for (const [suite, selection] of selector.select(before, passed)) {
      result.set(suite, selection);
    }
    open = open.filter((suite) => !passed.includes(suite));
  }
  return { result, testsOf: selector.testsOf };
}

/**
 * A queue entry merges its pull request into `main` and the entries before it.
 * The pull request passed already, so only what those added can fail here.
 */
function planQueueEntry(root: string) {
  const head = git(root, ["rev-parse", "HEAD^2"]).toString().trim();
  const index = snapshotOfIndex(root);
  const { select, testsOf } = createSelector(root, index);
  const passed = snapshotOf(root, passedMergeOf(root, head), index);
  return { result: select(passed, SELECTED_SUITES), testsOf };
}

function planPullRequest(root: string) {
  const { env } = process;
  // The checkout is the merge commit and its first parent is `main`.
  const commits = git(root, [
    "rev-list",
    "--first-parent",
    `--max-count=${COMMITS_TO_TRY}`,
    "HEAD^1",
  ])
    .toString("utf8")
    .split("\n")
    .filter(Boolean);
  const reduced = env.REDUCED === "true";
  const suites: readonly SelectedSuite[] = reduced
    ? APP_SUITES
    : SELECTED_SUITES;
  const markers = new Map(suites.map((suite) => [suite, markersOfMain(suite)]));
  const plan = selectSincePassed(
    root,
    commits,
    markers,
    env.BROWSER_SKIP_BLOCKED !== "false",
    suites,
  );
  if (reduced) {
    plan.result.set("browser", { full: false, tests: [] });
  }
  return plan;
}

type Plan = ReturnType<typeof planPullRequest>;

function planEvent(root: string): Plan | undefined {
  const { env } = process;
  if (env.GITHUB_RUN_ATTEMPT !== "1") return undefined;
  if (env.GITHUB_EVENT_NAME === "pull_request") {
    return env.GITHUB_BASE_REF === "main" ? planPullRequest(root) : undefined;
  }
  return env.GITHUB_EVENT_NAME === "push" &&
    env.GITHUB_REF?.startsWith(QUEUE_REF_PREFIX)
    ? planQueueEntry(root)
    : undefined;
}

export function outputLines(
  plan: Plan | undefined,
  fullReason = "only the first run of a pull request or merge queue for main selects tests",
): string[] {
  const lines: string[] = [];
  for (const suite of SELECTED_SUITES) {
    const selection: Selection = plan?.result.get(suite) ?? {
      full: true,
      reason: plan
        ? "none of the last commits of main has a marker of a full pass"
        : fullReason,
    };
    const all = plan?.testsOf(suite) ?? [];
    console.error(
      selection.full
        ? `${suite}: all tests, because ${selection.reason}.`
        : `${suite}: ${selection.tests.length} of ${all.length} tests.`,
    );
    lines.push(
      `${suite}-tests=${selection.full ? "" : JSON.stringify(selection.tests)}`,
      `${suite}-shards=${JSON.stringify(shardsFor(suite, selection, all))}`,
    );
  }
  // The marker action also receives the combined plan in one JSON input.
  // Reserve room for the keys, migration order and escaping in that input.
  if (plan && Buffer.byteLength(JSON.stringify(lines)) > 80_000) {
    console.error("Combined selection is too large. Running full suites.");
    return outputLines(undefined, "the combined selection is too large");
  }
  return lines;
}

function main() {
  const root = process.cwd();
  const [option, base] = process.argv.slice(2);
  if (option === "--base" && base) {
    if (
      git(root, [
        "diff",
        "--cached",
        "--name-only",
        "HEAD",
        "--",
        "server/database/migrations",
      ]).length
    ) {
      console.log(
        outputLines(undefined, "there are staged database migrations").join(
          "\n",
        ),
      );
      return;
    }
    const index = snapshotOfIndex(root);
    const { select, testsOf } = createSelector(root, index);
    const result = select(snapshotOf(root, base, index), SELECTED_SUITES);
    console.log(outputLines({ result, testsOf }).join("\n"));
    return;
  }
  if (option) throw new Error(`Unknown option ${option}.`);
  let lines: string[];
  try {
    lines = outputLines(planEvent(root));
  } catch (error) {
    const [reason] = String(error).split("\n");
    console.log(
      `::warning::The test selection failed, so all tests run. ${reason}`,
    );
    lines = outputLines(undefined, "test selection failed");
  }
  const text = `${lines.join("\n")}\n`;
  if (process.env.GITHUB_OUTPUT)
    appendFileSync(process.env.GITHUB_OUTPUT, text);
  else process.stdout.write(text);
}

if (
  process.argv[1] &&
  realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
) {
  main();
}
