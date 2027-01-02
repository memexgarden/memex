import assert from "node:assert/strict";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createIncrementalRepo } from "./check-affected-incremental-fixture.ts";
import { decideAffectedPush } from "./memex-affected-push.ts";
import {
  computeCheckerHash,
  readTestPassesRecord,
  testPassesRecordPath,
} from "./checks/affected-test-cache.mjs";
import AffectedVitestReporter from "./checks/affected-vitest-reporter.mjs";
import { passRecordPath, readPassRecord } from "./checks/check-affected.mjs";

test("failed file rerun, source fix plus failed, unrelated change writing head, and push guard", (t) => {
  const { root, write, commit, base, runCli, popRuns } =
    createIncrementalRepo(t);
  write("client/src/a.ts", "export const a = 2;\n");
  write("client/src/b.ts", "export const b = 2;\n");
  const head1 = commit("touch a and b");

  const run1 = runCli(["--base", base], { FAIL_FILES: "client/src/b.test.ts" });
  assert.equal(run1.status, 1, run1.stdout + run1.stderr);
  assert.deepEqual(popRuns(), [
    ["client/src/a.test.ts", "client/src/ab.test.ts", "client/src/b.test.ts"],
  ]);
  assert.equal(readPassRecord(passRecordPath(root)), undefined);

  // Pre-push guard refuses push while affected-checks.json has no head.
  const blocked = decideAffectedPush({
    env: {},
    stdin: `refs/heads/feature/work ${head1} refs/heads/feature/work ${"0".repeat(40)}\n`,
    remoteUrl: "git@github.com:memexgarden/app.git",
    cwd: root,
  });
  assert.equal(blocked.allow, false);

  // Rerun without a change runs only the failed file.
  const run2 = runCli(["--base", base], { FAIL_FILES: "client/src/b.test.ts" });
  assert.equal(run2.status, 1, run2.stdout + run2.stderr);
  assert.deepEqual(popRuns(), [["client/src/b.test.ts"]]);
  assert.match(
    run2.stdout,
    /\[affected\] client: 1 of 3 test files run \(1 failed before\); 2 passed already/,
  );

  // Edit a.ts while b.test.ts is still failed -> runs a.test.ts & ab.test.ts (affected) + b.test.ts (failed).
  write("client/src/a.ts", "export const a = 3;\n");
  const head2 = commit("fix a");
  const run3 = runCli(["--base", base]);
  assert.equal(run3.status, 0, run3.stdout + run3.stderr);
  assert.deepEqual(popRuns(), [
    ["client/src/a.test.ts", "client/src/ab.test.ts", "client/src/b.test.ts"],
  ]);
  assert.match(
    run3.stdout,
    new RegExp(
      `client: 3 of 3 test files run \\(1 failed before, 2 affected since ${head1.slice(0, 7)}\\); 0 passed already`,
    ),
  );
  assert.equal(readPassRecord(passRecordPath(root))?.head, head2);

  // Edit only b.ts -> runs only b.test.ts and reuses the other 2.
  write("client/src/b.ts", "export const b = 3;\n");
  const head3 = commit("fix b only");
  const run4 = runCli(["--base", base]);
  assert.equal(run4.status, 0, run4.stdout + run4.stderr);
  assert.deepEqual(popRuns(), [["client/src/b.test.ts"]]);
  assert.match(
    run4.stdout,
    new RegExp(
      `client: 1 of 3 test files run \\(1 affected since ${head2.slice(0, 7)}\\); 2 passed already`,
    ),
  );
  assert.match(
    run4.stdout,
    /reused 2 earlier test file pass\(es\) \(client: 2\)/,
  );
  assert.equal(readPassRecord(passRecordPath(root))?.head, head3);

  // Unrelated docs change runs 0 tests and writes head.
  write("docs/note.md", "unrelated\n");
  const head4 = commit("unrelated docs");
  const run5 = runCli(["--base", base]);
  assert.equal(run5.status, 0, run5.stdout + run5.stderr);
  assert.deepEqual(popRuns(), []);
  assert.match(
    run5.stdout,
    /\[affected\] client: 0 of 3 test files run; 3 passed already/,
  );
  assert.equal(readPassRecord(passRecordPath(root))?.head, head4);
});

test("merge of main reruns only main-affected branch tests; rebase and amend compare trees", (t) => {
  const { root, git, write, commit, base, runCli, popRuns } =
    createIncrementalRepo(t);
  write("client/src/a.ts", "export const a = 2;\n");
  write("client/src/b.ts", "export const b = 2;\n");
  const featHead = commit("branch changes a and b");
  const initRun = runCli(["--base", base]);
  assert.equal(initRun.status, 0, initRun.stdout + initRun.stderr);
  assert.equal(popRuns()[0]?.length, 3);

  git("switch", "-q", "main");
  write("client/src/main-dep.ts", "export const m = 2;\n");
  write("client/src/e.test.ts", "export const e = 2;\n");
  const newMain = commit("main updates main-dep and e");
  git("update-ref", "refs/remotes/origin/main", newMain);

  git("switch", "-q", "feature/work");
  git("merge", "--no-edit", "origin/main");
  const mergeHead = git("rev-parse", "HEAD");
  const afterMerge = runCli(["--base", newMain]);
  assert.equal(afterMerge.status, 0, afterMerge.stdout + afterMerge.stderr);
  assert.deepEqual(popRuns(), [["client/src/ab.test.ts"]]);
  assert.match(
    afterMerge.stdout,
    new RegExp(
      `client: 1 of 3 test files run \\(1 affected since ${featHead.slice(0, 7)}\\); 2 passed already`,
    ),
  );
  assert.equal(readPassRecord(passRecordPath(root))?.head, mergeHead);

  // Amend with identical tree runs 0 tests.
  git("commit", "--amend", "-qm", "reworded merge");
  const amendedHead = git("rev-parse", "HEAD");
  const afterAmend = runCli(["--base", newMain]);
  assert.equal(afterAmend.status, 0, afterAmend.stdout + afterAmend.stderr);
  assert.deepEqual(popRuns(), []);
  assert.equal(readPassRecord(passRecordPath(root))?.head, amendedHead);

  // Non-ancestor rebased commit with matching tree also reuses all passes.
  git("switch", "-qc", "feature/rebased", newMain);
  write("client/src/a.ts", "export const a = 2;\n");
  write("client/src/b.ts", "export const b = 2;\n");
  const rebasedHead = commit("rebased branch changes");
  const afterRebase = runCli(["--base", newMain]);
  assert.equal(afterRebase.status, 0, afterRebase.stdout + afterRebase.stderr);
  assert.deepEqual(popRuns(), []);
  assert.equal(readPassRecord(passRecordPath(root))?.head, rebasedHead);
});

test("full-suite trigger, missing commit, --fresh, corrupt record, and check-script edit rerun all", (t) => {
  const { root, write, commit, base, runCli, popRuns } =
    createIncrementalRepo(t);
  write("client/src/a.ts", "export const a = 2;\n");
  write("client/src/b.ts", "export const b = 2;\n");
  commit("touch a and b");
  const initRun = runCli(["--base", base]);
  assert.equal(initRun.status, 0, initRun.stdout + initRun.stderr);
  assert.equal(popRuns()[0]?.length, 3);

  const freshRun = runCli(["--base", base, "--fresh"]);
  assert.equal(freshRun.status, 0, freshRun.stdout + freshRun.stderr);
  assert.equal(popRuns()[0]?.length, 3);
  assert.match(freshRun.stdout, /3 of 3 test files run \(--fresh\)/);

  const passesFile = testPassesRecordPath(root);
  writeFileSync(passesFile, "{corrupt json");
  rmSync(passRecordPath(root), { force: true });
  const afterCorrupt = runCli(["--base", base]);
  assert.equal(
    afterCorrupt.status,
    0,
    afterCorrupt.stdout + afterCorrupt.stderr,
  );
  assert.equal(popRuns()[0]?.length, 3);
  assert.match(afterCorrupt.stdout, /saved record unreadable/);

  const loaded = readTestPassesRecord(passesFile, {
    checkerHash: computeCheckerHash(root),
  }).record;
  assert.ok(loaded);
  for (const file of Object.keys(loaded.suites.client.passed)) {
    loaded.suites.client.passed[file].commit = "f".repeat(40);
  }
  writeFileSync(passesFile, JSON.stringify(loaded, null, 2) + "\n");
  rmSync(passRecordPath(root), { force: true });
  const afterMissing = runCli(["--base", base]);
  assert.equal(
    afterMissing.status,
    0,
    afterMissing.stdout + afterMissing.stderr,
  );
  assert.equal(popRuns()[0]?.length, 3);
  assert.match(afterMissing.stdout, /3 pass commit missing/);

  // Editing check-affected.mjs invalidates saved test passes via checkerHash.
  write(
    "scripts/checks/check-affected.mjs",
    readFileSync(path.join(root, "scripts/checks/check-affected.mjs"), "utf8") +
      "\n// edit\n",
  );
  commit("edit checker script");
  const afterCheckerEdit = runCli(["--base", base]);
  assert.equal(
    afterCheckerEdit.status,
    0,
    afterCheckerEdit.stdout + afterCheckerEdit.stderr,
  );
  assert.equal(popRuns()[0]?.length, 3);
  assert.match(afterCheckerEdit.stdout, /check scripts changed/);

  // Full-suite trigger invalidates every saved pass.
  write("client/vitest.config.ts", "export default { test: {} };\n");
  commit("edit vitest config");
  const afterConfig = runCli(["--base", base]);
  assert.equal(afterConfig.status, 0, afterConfig.stdout + afterConfig.stderr);
  assert.deepEqual(popRuns(), [
    ["client/src/a.test.ts", "client/src/ab.test.ts", "client/src/b.test.ts"],
  ]);
  assert.match(
    afterConfig.stdout,
    /invalidated since .*: client\/vitest\.config\.ts/,
  );
});

test("dirty tree, moved HEAD, unhandled error, failed file loses pass, and other step failure", (t) => {
  const { root, write, commit, base, runCli, popRuns } =
    createIncrementalRepo(t);
  write("client/src/a.ts", "export const a = 2;\n");
  write("client/src/b.ts", "export const b = 2;\n");
  commit("touch a and b");

  write("untracked.tmp", "wip\n");
  const dirtyBefore = runCli(["--base", base]);
  assert.equal(dirtyBefore.status, 0, dirtyBefore.stdout + dirtyBefore.stderr);
  assert.equal(popRuns()[0]?.length, 3);
  assert.equal(existsSync(testPassesRecordPath(root)), false);
  rmSync(path.join(root, "untracked.tmp"));

  assert.equal(runCli(["--base", base], { DIRTY_DURING_TEST: "1" }).status, 0);
  assert.equal(popRuns()[0]?.length, 3);
  assert.equal(existsSync(testPassesRecordPath(root)), false);
  rmSync(path.join(root, "dirty-during-test.txt"));

  assert.equal(
    runCli(["--base", base], { MOVE_HEAD_DURING_TEST: "1" }).status,
    0,
  );
  assert.equal(popRuns()[0]?.length, 3);
  assert.equal(existsSync(testPassesRecordPath(root)), false);

  const unhandled = runCli(["--base", base], { UNHANDLED_ERROR: "1" });
  assert.equal(unhandled.status, 1);
  assert.equal(popRuns()[0]?.length, 3);
  assert.match(unhandled.stderr, /unhandled error or incomplete run/);
  const afterUnhandled = readTestPassesRecord(testPassesRecordPath(root), {
    checkerHash: computeCheckerHash(root),
  }).record;
  assert.deepEqual(afterUnhandled?.suites.client?.passed ?? {}, {});

  const crashes: Record<string, string>[] = [
    { CRASH_NO_END: "1" },
    { ABORT: "1" },
    { SKIP_FILES: "1", INTERRUPT_AFTER: "2" },
  ];
  for (const env of crashes) {
    const crashed = runCli(["--base", base], env);
    assert.equal(crashed.status, 1);
    assert.equal(popRuns()[0]?.length, 3);
    const afterCrash = readTestPassesRecord(testPassesRecordPath(root), {
      checkerHash: computeCheckerHash(root),
    }).record;
    assert.deepEqual(afterCrash?.suites.client?.passed ?? {}, {});
  }

  // Another step failing still saves passing test files without writing head.
  const otherFail = runCli(["--base", base], { FAIL_STEP: "effect" });
  assert.equal(otherFail.status, 1);
  assert.equal(popRuns()[0]?.length, 3);
  assert.equal(readPassRecord(passRecordPath(root)), undefined);
  assert.equal(runCli(["--base", base]).status, 0);
  assert.deepEqual(popRuns(), []);

  // A failed file loses its earlier pass.
  const failedAgain = runCli(["--base", base, "--fresh"], {
    FAIL_FILES: "client/src/a.test.ts",
  });
  assert.equal(failedAgain.status, 1);
  assert.equal(popRuns()[0]?.length, 3);
  const recAfterFail = readTestPassesRecord(testPassesRecordPath(root), {
    checkerHash: computeCheckerHash(root),
  }).record;
  assert.equal(
    recAfterFail?.suites.client?.passed["client/src/a.test.ts"],
    undefined,
  );
  assert.ok(
    recAfterFail?.suites.client?.failed?.includes("client/src/a.test.ts"),
  );
});

test("interrupted run saves completed files and reruns unfinished ones", (t) => {
  const { root, write, commit, base, runCli, popRuns } =
    createIncrementalRepo(t);
  write("client/src/a.ts", "export const a = 2;\n");
  write("client/src/b.ts", "export const b = 2;\n");
  commit("touch a and b");

  const interrupted = runCli(["--base", base], { INTERRUPT_AFTER: "1" });
  assert.equal(interrupted.status, 1);
  assert.equal(popRuns()[0]?.length, 3);
  assert.equal(readPassRecord(passRecordPath(root)), undefined);

  const resumed = runCli(["--base", base]);
  assert.equal(resumed.status, 0, resumed.stdout + resumed.stderr);
  assert.deepEqual(popRuns(), [
    ["client/src/ab.test.ts", "client/src/b.test.ts"],
  ]);
  assert.match(
    resumed.stdout,
    /client: 2 of 3 test files run \(2 not run yet\); 1 passed already/,
  );

  // SIGTERM sent directly to check-affected.mjs saves completed files too.
  const parentRun = runCli(["--base", base, "--fresh"], {
    INTERRUPT_AFTER: "2",
    INTERRUPT_SIGNAL: "parent",
  });
  assert.equal(parentRun.status, 143, parentRun.stdout + parentRun.stderr);
  assert.equal(popRuns()[0]?.length, 3);
  assert.equal(readPassRecord(passRecordPath(root)), undefined);

  const afterParentSig = runCli(["--base", base]);
  assert.equal(
    afterParentSig.status,
    0,
    afterParentSig.stdout + afterParentSig.stderr,
  );
  assert.deepEqual(popRuns(), [["client/src/b.test.ts"]]);
  assert.match(
    afterParentSig.stdout,
    /client: 1 of 3 test files run \(1 not run yet\); 2 passed already/,
  );
});

test("server-unit, mobile-provider, and AffectedVitestReporter follow the same rules", (t) => {
  const { write, commit, base, runCli, popRuns } = createIncrementalRepo(t);
  write("server/src/s1.ts", "export const s1 = 2;\n");
  write("common/src/c1.ts", "export const c1 = 2;\n");
  commit("touch server and common");

  const run1 = runCli(["--base", base], {
    FAIL_FILES: "server/src/s1.test.ts",
  });
  assert.equal(run1.status, 1, run1.stdout + run1.stderr);
  assert.deepEqual(popRuns().flat().sort(), [
    "common/src/c1.test.ts",
    "server/src/s1.test.ts",
  ]);

  const run2 = runCli(["--base", base]);
  assert.equal(run2.status, 0, run2.stdout + run2.stderr);
  assert.deepEqual(popRuns(), [["server/src/s1.test.ts"]]);
  assert.match(
    run2.stdout,
    /\[affected\] mobile-provider: 0 of 1 test files run; 1 passed already/,
  );
  assert.match(
    run2.stdout,
    /\[affected\] server-unit: 1 of 1 test files run \(1 failed before\); 0 passed already/,
  );

  const dir = mkdtempSync(path.join(tmpdir(), "vitest-reporter-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const eventsFile = path.join(dir, "events.jsonl");
  const prevEvents = process.env.MEMEX_AFFECTED_EVENTS_FILE;
  const prevRoot = process.env.MEMEX_AFFECTED_REPO_ROOT;
  process.env.MEMEX_AFFECTED_EVENTS_FILE = eventsFile;
  process.env.MEMEX_AFFECTED_REPO_ROOT = dir;
  t.after(() => {
    if (prevEvents === undefined) delete process.env.MEMEX_AFFECTED_EVENTS_FILE;
    else process.env.MEMEX_AFFECTED_EVENTS_FILE = prevEvents;
    if (prevRoot === undefined) delete process.env.MEMEX_AFFECTED_REPO_ROOT;
    else process.env.MEMEX_AFFECTED_REPO_ROOT = prevRoot;
  });

  const reporter = new AffectedVitestReporter();
  reporter.onInit({ state: { getUnhandledErrors: () => [] } });
  reporter.onTestModuleEnd({
    moduleId: path.join(dir, "client/src/a.test.ts"),
    state: () => "passed",
    ok: () => true,
    errors: () => [],
  });
  reporter.onTestRunEnd([], [{ message: "boom" }], "failed");

  const lines = readFileSync(eventsFile, "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
  assert.deepEqual(lines, [
    {
      type: "file",
      file: "client/src/a.test.ts",
      state: "passed",
      ok: true,
      errors: 0,
      unhandledErrors: 0,
    },
    { type: "end", reason: "failed", unhandledErrors: 1 },
  ]);
});
