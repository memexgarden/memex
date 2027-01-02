// Lets `pnpm run test:affected` choose and save tests for files that are not
// committed. It stores the files of the checkout as a commit that no branch
// has. A later commit with the same files finds no change since that commit,
// so the saved passes still count.
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  rmSync,
  statSync,
  utimesSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";

// Fixed values give the same files on the same HEAD the same commit ID.
const IDENTITY = Object.fromEntries(
  ["AUTHOR", "COMMITTER"].flatMap((role) => [
    [`GIT_${role}_NAME`, "Affected tests"],
    [`GIT_${role}_EMAIL`, "affected-tests@localhost"],
    [`GIT_${role}_DATE`, "2000-01-01T00:00:00Z"],
  ]),
);

function git(root, args, env = {}) {
  return execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, ...env },
    maxBuffer: 1 << 29,
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

/** Runs `use` with an index that has each file of the checkout. */
function withIndexOfFiles(root, use) {
  const directory = mkdtempSync(path.join(os.tmpdir(), "affected-index-"));
  try {
    const index = path.join(directory, "index");
    const own = path.resolve(
      root,
      git(root, ["rev-parse", "--git-path", "index"]),
    );
    // The copy keeps the file times, so Git reads only the changed files. Git
    // also reads files that are as new as the index. With a newer index it
    // would miss an edit of the same length in the second of the last commit.
    if (existsSync(own)) {
      const seconds = Math.floor(statSync(own).mtimeMs / 1000);
      copyFileSync(own, index);
      utimesSync(index, seconds, seconds);
    }
    git(root, ["add", "--all"], { GIT_INDEX_FILE: index });
    return use(index);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

function commitOfIndex(root, index) {
  const tree = git(root, ["write-tree"], { GIT_INDEX_FILE: index });
  const head = git(root, ["rev-parse", "HEAD"]);
  if (tree === git(root, ["rev-parse", "HEAD^{tree}"])) return head;
  return git(
    root,
    ["commit-tree", tree, "-p", head, "-m", "Uncommitted work"],
    IDENTITY,
  );
}

/** The commit of the files of the checkout. It is HEAD without a change. */
export function commitOfFiles(root) {
  return withIndexOfFiles(root, (index) => commitOfIndex(root, index));
}

/** Runs `plan` with that commit, while Git reads its files as the index. */
export function planFiles(root, plan) {
  return withIndexOfFiles(root, (index) => {
    const commit = commitOfIndex(root, index);
    const own = process.env.GIT_INDEX_FILE;
    process.env.GIT_INDEX_FILE = index;
    try {
      return plan(commit);
    } finally {
      if (own === undefined) delete process.env.GIT_INDEX_FILE;
      else process.env.GIT_INDEX_FILE = own;
    }
  });
}

const SCRIPT_TESTS = new Set(["test:lint-rules", "test:scripts:affected"]);

/** Keeps the tests of a plan, and no step that needs GitHub. */
export function testsOnly(plan) {
  const { remoteStep, heavySteps, notices } = plan;
  const near = remoteStep?.fallback;
  return {
    ...plan,
    lightSteps: [],
    remoteStep: undefined,
    heavySteps: [
      ...(near ? [near] : []),
      ...heavySteps.filter(
        ({ name, suite }) => suite || SCRIPT_TESTS.has(name),
      ),
    ],
    notices: remoteStep
      ? [
          ...notices,
          `client: ${remoteStep.testFiles.length} test files are too many for this computer; running the ${near?.testFiles.length ?? 0} directly affected ones — \`pr:ship\` runs the others.`,
        ]
      : notices,
  };
}
