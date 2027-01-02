import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { createIncrementalRepo } from "./check-affected-incremental-fixture.ts";
import { passRecordPath, readPassRecord } from "./checks/check-affected.mjs";
import { scriptTestFiles } from "./ci/tracked-files.mjs";

const A_TESTS = ["client/src/a.test.ts", "client/src/ab.test.ts"];

test("passes of uncommitted and new files count after the commit, and leave the checkout alone", (t) => {
  const { root, git, write, commit, base, runCli, popRuns } =
    createIncrementalRepo(t);
  write("client/src/a.ts", "export const a = 2;\n");
  git("add", "client/src/a.ts");
  write("client/src/a.ts", "export const a = 3;\n");
  write("client/src/new.ts", "export const n = 1;\n");
  write("client/src/new.test.ts", 'import { n } from "./new";\nvoid n;\n');
  const state = () => [
    git("status", "--porcelain"),
    git("diff", "--cached"),
    git("for-each-ref"),
    git("rev-parse", "HEAD"),
  ];
  const before = state();

  const run = runCli(["--tests", "--base", base]);
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.deepEqual(popRuns(), [[...A_TESTS, "client/src/new.test.ts"]]);
  assert.deepEqual(state(), before);
  // Tests alone let no push through.
  assert.equal(readPassRecord(passRecordPath(root)), undefined);

  const again = runCli(["--tests", "--base", base]);
  assert.equal(again.status, 0, again.stdout + again.stderr);
  assert.deepEqual(popRuns(), []);

  const head = commit("a and new");
  const full = runCli(["--base", base]);
  assert.equal(full.status, 0, full.stdout + full.stderr);
  assert.deepEqual(popRuns(), []);
  assert.match(full.stdout, /client: 0 of 3 test files run; 3 passed already/);
  assert.equal(readPassRecord(passRecordPath(root))?.head, head);
});

test("a later edit reruns only the tests that it affects, before and after the commit", (t) => {
  const { write, commit, base, runCli, popRuns } = createIncrementalRepo(t);
  write("client/src/a.ts", "export const a = 2;\n");
  write("client/src/b.ts", "export const b = 2;\n");
  const failing = runCli(["--tests", "--base", base], {
    FAIL_FILES: "client/src/b.test.ts",
  });
  assert.equal(failing.status, 1, failing.stdout + failing.stderr);
  assert.deepEqual(popRuns(), [[...A_TESTS, "client/src/b.test.ts"]]);

  write("client/src/b.ts", "export const b = 3;\n");
  const fixed = runCli(["--tests", "--base", base]);
  assert.equal(fixed.status, 0, fixed.stdout + fixed.stderr);
  assert.deepEqual(popRuns(), [["client/src/b.test.ts"]]);

  write("client/src/a.ts", "export const a = 3;\n");
  commit("another a than the tests saw");
  const full = runCli(["--base", base]);
  assert.equal(full.status, 0, full.stdout + full.stderr);
  assert.deepEqual(popRuns(), [A_TESTS]);
});

test("a deleted file and an edit during the run give no wrong pass", (t) => {
  const { root, write, base, runCli, popRuns } = createIncrementalRepo(t);
  write("client/src/a.ts", "export const a = 2;\n");
  rmSync(path.join(root, "client/src/ab.test.ts"));
  const edited = runCli(["--tests", "--base", base], {
    DIRTY_DURING_TEST: "1",
  });
  assert.equal(edited.status, 0, edited.stdout + edited.stderr);
  assert.match(
    edited.stdout,
    /Passes not saved because a file or HEAD changed/,
  );
  assert.deepEqual(popRuns(), [["client/src/a.test.ts"]]);

  const again = runCli(["--tests", "--base", base]);
  assert.equal(again.status, 0, again.stdout + again.stderr);
  assert.deepEqual(popRuns(), [["client/src/a.test.ts"]]);
});

test("the tests mode runs no other check, and keeps the pass of the full checks", (t) => {
  const { root, write, commit, base, runCli, popRuns } =
    createIncrementalRepo(t);
  write("client/src/a.ts", "export const a = 2;\n");
  const head = commit("a");
  const full = runCli(["--base", base]);
  assert.equal(full.status, 0, full.stdout + full.stderr);
  popRuns();

  const tests = runCli(["--tests", "--fresh", "--base", base], {
    FAIL_STEP: "secrets",
  });
  assert.equal(tests.status, 0, tests.stdout + tests.stderr);
  assert.deepEqual(popRuns(), [A_TESTS]);
  assert.match(tests.stdout, /Passed \(1 step\(s\)\)/);
  assert.equal(readPassRecord(passRecordPath(root))?.head, head);
});

test("too many client tests for this computer run the direct ones here, and nothing goes to GitHub", (t) => {
  const { write, commit, git, runCli, popRuns } = createIncrementalRepo(t);
  // Each second file is unrelated, so that the selection stays below a half.
  for (let index = 0; index < 85; index += 1) {
    write(`client/src/many/${index}.test.ts`, 'import "../middle";\n');
    write(`client/src/other/${index}.test.ts`, "export {};\n");
    write(`client/src/rest/${index}.test.ts`, "export {};\n");
  }
  write("client/src/leaf.ts", "export const leaf = 1;\n");
  write("client/src/middle.ts", 'import "./leaf";\n');
  write("client/src/leaf.test.ts", 'import "./leaf";\n');
  const base = commit("many tests");
  git("update-ref", "refs/remotes/origin/main", base);

  write("client/src/leaf.ts", "export const leaf = 2;\n");
  const run = runCli(["--tests", "--base", base], { MEMEX_LOCAL_CHECKS: "" });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stdout, /86 test files are too many for this computer/);
  assert.deepEqual(popRuns(), [["client/src/leaf.test.ts"]]);
});

test("a change of a lint rule or a script runs their tests", (t) => {
  const { write, base, runCli } = createIncrementalRepo(t);
  write("lint/rule.ts", "export {};\n");
  write("scripts/tool.ts", "export {};\n");
  for (const step of ["test:lint-rules", "test:scripts:affected"]) {
    const run = runCli(["--tests", "--base", base], { FAIL_STEP: step });
    assert.equal(run.status, 1, run.stdout + run.stderr);
    assert.match(run.stdout, new RegExp(`FAIL ${step}`));
  }
});

test("a new script test runs before Git tracks it, and the full suite leaves it out", (t) => {
  const { root, write, commit } = createIncrementalRepo(t);
  write(".gitignore", "scripts/ignored.test.ts\n");
  write("scripts/old.test.ts", "export {};\n");
  commit("a tracked script test");
  write("scripts/new.test.ts", "export {};\n");
  write("scripts/ignored.test.ts", "export {};\n");
  assert.deepEqual(scriptTestFiles(root), ["scripts/old.test.ts"]);
  assert.deepEqual(scriptTestFiles(root, { affected: true }), [
    "scripts/new.test.ts",
    "scripts/old.test.ts",
  ]);
});
