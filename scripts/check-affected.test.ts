import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import {
  affectedWorkspaces,
  directImportingTests,
  hasSqlMigrationChange,
  passRecordPath,
  planAffectedChecks,
  readPassRecord,
} from "./checks/check-affected.mjs";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const CHECK_AFFECTED = path.join(repoRoot, "scripts/checks/check-affected.mjs");

function createTempRepo(t: TestContext) {
  const root = mkdtempSync(path.join(tmpdir(), "check-affected-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      [
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.com",
        "-c",
        "commit.gpgsign=false",
        ...args,
      ],
      { cwd: root, encoding: "utf8" },
    ).trim();
  const write = (rel: string, content: string) => {
    const abs = path.join(root, rel);
    mkdirSync(path.dirname(abs), { recursive: true });
    writeFileSync(abs, content);
  };
  const commit = (message: string) => {
    git("add", ".");
    git("commit", "-qm", message);
    return git("rev-parse", "HEAD");
  };
  git("init", "-q", "-b", "main");
  write("docs/readme.md", "# Docs\n");
  write("package.json", JSON.stringify({ name: "tmp", private: true }) + "\n");
  write("scripts/ci-inputs.project.json", "{}\n");
  const base = commit("base");
  git("update-ref", "refs/remotes/origin/main", base);
  git("switch", "-qc", "feature/test");
  return { root, git, write, commit, base };
}

test("workspace mapping covers each workspace, common dependants, and ignores docs/SQL", () => {
  assert.deepEqual(affectedWorkspaces(["docs/agents/testing.md"]), []);
  assert.deepEqual(
    affectedWorkspaces(["server/database/migrations/20261229000000_init.sql"]),
    [],
  );
  assert.deepEqual(affectedWorkspaces(["client/README.md"]), []);

  assert.deepEqual(affectedWorkspaces(["client/src/app.ts"]), ["check:ext"]);
  assert.deepEqual(affectedWorkspaces(["client/touchpoints/mobile/src/a.ts"]), [
    "check:mobile",
  ]);
  assert.deepEqual(affectedWorkspaces(["client/touchpoints/sdk/index.ts"]), [
    "check:sdk",
  ]);
  assert.deepEqual(affectedWorkspaces(["client/build-config/aliases.ts"]), [
    "check:build-config",
  ]);
  assert.deepEqual(affectedWorkspaces(["server/src/handler.ts"]), [
    "check:backend",
  ]);
  assert.deepEqual(
    affectedWorkspaces(["server/services/railway/provider-runtime/src/a.ts"]),
    ["check:provider-runtime"],
  );
  assert.deepEqual(
    affectedWorkspaces([
      "client/src/app.test.ts",
      "client/touchpoints/mobile/src/a.test.tsx",
      "common/src/types.test.ts",
      "server/scripts/a.test.ts",
    ]),
    [
      "check:ext:tests",
      "check:mobile:tests",
      "check:common:tests",
      "check:backend:tests",
    ],
  );
  assert.deepEqual(
    affectedWorkspaces(["server/src/a.ts", "server/src/a.test.ts"]),
    ["check:backend:tests", "check:backend-functions"],
  );
  assert.deepEqual(affectedWorkspaces(["scripts/dev/release.mjs"]), [
    "check:script-types",
  ]);
  assert.deepEqual(affectedWorkspaces(["scripts/build-tools/x.ts"]), []);
  assert.deepEqual(affectedWorkspaces(["testing/e2e/scenarios/a.e2e.ts"]), [
    "check:ui-e2e",
  ]);
  assert.deepEqual(
    new Set(affectedWorkspaces(["common/src/types.ts"])),
    new Set([
      "check:common",
      "check:ext",
      "check:backend",
      "check:provider-runtime",
      "check:mobile",
    ]),
  );
});

test("SQL-only change triggers migration check without workspace typechecks or unit tests", (t) => {
  assert.equal(
    hasSqlMigrationChange(["server/database/migrations/20261229_add.sql"]),
    true,
  );
  assert.equal(
    hasSqlMigrationChange(["server/database/migrations/migration-order.json"]),
    true,
  );
  assert.equal(hasSqlMigrationChange(["server/src/foo.ts"]), false);

  const { root, write, commit, base } = createTempRepo(t);
  write("client/src/a.test.ts", "export {};\n");
  write("server/database/migrations/20261229000000_first.sql", "select 1;\n");
  const head = commit("add sql migration");
  // Plan with only the SQL file in changedFiles against base.
  const plan = planAffectedChecks({
    root,
    base,
    head,
    changedFiles: ["server/database/migrations/20261229000000_first.sql"],
    trackedFiles: [
      "docs/readme.md",
      "package.json",
      "scripts/ci-inputs.project.json",
      "client/src/a.test.ts",
      "server/database/migrations/20261229000000_first.sql",
    ],
  });
  assert.deepEqual(
    plan.lightSteps.map((s) => s.name),
    ["secrets", "migrations", "effect", "format"],
  );
  assert.deepEqual(
    plan.heavySteps.map((s) => s.name),
    [],
  );
  assert.ok(
    plan.notices.some((line) => line.includes("GitHub runs the full")),
    plan.notices.join("\n"),
  );
});

test("docs-only change runs no migrations, lint, typechecks, or tests", (t) => {
  const { root, write, commit, base } = createTempRepo(t);
  write("docs/readme.md", "# Updated\n");
  const head = commit("docs edit");
  const plan = planAffectedChecks({
    root,
    base,
    head,
    changedFiles: ["docs/readme.md"],
    trackedFiles: [
      "docs/readme.md",
      "package.json",
      "scripts/ci-inputs.project.json",
    ],
  });
  assert.deepEqual(
    plan.lightSteps.map((s) => s.name),
    ["secrets", "effect", "format"],
  );
  assert.deepEqual(plan.heavySteps, []);
  assert.deepEqual(plan.notices, []);
});

test("a change below lint/ runs the tests of the lint rules", (t) => {
  const { root, write } = createTempRepo(t);
  write("lint/rule.test.ts", "export {};\n");
  const plan = planAffectedChecks({
    root,
    base: "HEAD",
    head: "HEAD",
    changedFiles: ["lint/rule.test.ts"],
    trackedFiles: ["lint/rule.test.ts"],
  });
  assert.ok(plan.heavySteps.some((step) => step.name === "test:lint-rules"));
  assert.ok(plan.heavySteps.some((step) => step.name === "check:knip"));
});

test("directImportingTests selects changed tests and direct importers only", (t) => {
  const { root, write } = createTempRepo(t);
  write("client/src/util.ts", "export const x = 1;\n");
  write("client/src/other.ts", "export const y = 2;\n");
  write("client/src/util.test.ts", 'import { x } from "./util";\nvoid x;\n');
  write("client/src/other.test.ts", 'import { y } from "./other";\nvoid y;\n');
  write("client/src/changed.test.ts", "export {};\n");
  const tracked = [
    "client/src/util.ts",
    "client/src/other.ts",
    "client/src/util.test.ts",
    "client/src/other.test.ts",
    "client/src/changed.test.ts",
  ];
  const selected = directImportingTests({
    root,
    candidates: [
      "client/src/util.test.ts",
      "client/src/other.test.ts",
      "client/src/changed.test.ts",
    ],
    changedFiles: ["client/src/util.ts", "client/src/changed.test.ts"],
    trackedSet: new Set(tracked),
    read: (file: string) => readFileSync(path.join(root, file), "utf8"),
  });
  assert.deepEqual(selected, [
    "client/src/changed.test.ts",
    "client/src/util.test.ts",
  ]);
});

test("reuses pass at exact HEAD + merge-base and invalidates on new commit, new base, or failure", (t) => {
  const { root, git, write, commit } = createTempRepo(t);
  const logFile = path.join(root, ".git/step-runs.log");
  const stub = (name: string) => `
    import { appendFileSync } from "node:fs";
    appendFileSync(${JSON.stringify(logFile)}, "${name}\\n");
    if (process.env.FAIL_STEP === "${name}") {
      console.error("${name} boom");
      process.exit(1);
    }
  `;
  write("scripts/checks/check-secrets.ts", stub("secrets"));
  write("scripts/check-effect.ts", stub("effect"));
  write("scripts/checks/check-format.ts", stub("format"));
  cpSync(CHECK_AFFECTED, path.join(root, "scripts/checks/check-affected.mjs"));
  const base = commit("install stubs");
  git("update-ref", "refs/remotes/origin/main", base);
  write("docs/note.md", "hello\n");
  const head1 = commit("docs change");

  const runCli = (args: string[] = [], extraEnv: Record<string, string> = {}) =>
    spawnSync(process.execPath, [CHECK_AFFECTED, ...args], {
      cwd: root,
      encoding: "utf8",
      env: {
        ...process.env,
        DEV_SLOT_BYPASS: "1",
        ...extraEnv,
      },
    });
  const countRuns = () =>
    existsSync(logFile)
      ? readFileSync(logFile, "utf8").trim().split("\n").filter(Boolean).length
      : 0;

  // Failing run reports every failure and writes no pass record.
  const failed = runCli(["--base", base], { FAIL_STEP: "effect" });
  assert.equal(failed.status, 1, failed.stdout + failed.stderr);
  assert.match(failed.stdout + failed.stderr, /FAIL effect/);
  assert.match(failed.stderr, /effect boom/);
  assert.equal(readPassRecord(passRecordPath(root)), undefined);
  assert.equal(countRuns(), 3);

  // Passing run records pass for head1 + base.
  const first = runCli(["--base", base]);
  assert.equal(first.status, 0, first.stdout + first.stderr);
  assert.match(first.stdout, /PASS secrets \(\d+\.\ds\)/);
  assert.match(first.stdout, /PASS effect \(\d+\.\ds\)/);
  assert.match(first.stdout, /PASS format \(\d+\.\ds\)/);
  assert.equal(countRuns(), 6);
  const saved = readPassRecord(passRecordPath(root));
  assert.equal(saved?.head, head1);
  assert.equal(saved?.base, base);

  // Repeat on exact same HEAD + base reuses the pass without executing steps.
  const reused = runCli(["--base", base]);
  assert.equal(reused.status, 0, reused.stdout + reused.stderr);
  assert.match(reused.stdout, /Reusing passed affected checks/);
  assert.equal(countRuns(), 6);

  const fresh = runCli(["--base", base, "--fresh"]);
  assert.equal(fresh.status, 0, fresh.stdout + fresh.stderr);
  assert.equal(countRuns(), 9);

  // New commit invalidates reuse.
  write("docs/note.md", "updated\n");
  const head2 = commit("second docs change");
  const afterCommit = runCli(["--base", base]);
  assert.equal(afterCommit.status, 0, afterCommit.stdout + afterCommit.stderr);
  assert.equal(countRuns(), 12);
  assert.equal(readPassRecord(passRecordPath(root))?.head, head2);

  // Different base invalidates reuse even on the same HEAD.
  const differentBase = runCli(["--base", head1]);
  assert.equal(
    differentBase.status,
    0,
    differentBase.stdout + differentBase.stderr,
  );
  assert.equal(countRuns(), 15);
  assert.equal(readPassRecord(passRecordPath(root))?.base, head1);
});

test("saves no pass for dirty, moving-HEAD, interrupted, or failed-fresh runs", (t) => {
  const { root, git, write, commit } = createTempRepo(t);
  const stub = (name: string) => `
    import { execFileSync } from "node:child_process";
    import { writeFileSync } from "node:fs";
    if (process.env.DIRTY_DURING === "${name}") {
      writeFileSync("during.txt", "dirty\\n");
    }
    if (process.env.MOVE_HEAD_DURING === "${name}") {
      writeFileSync("moved.txt", "moved\\n");
      execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", "add", "moved.txt"]);
      execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", "commit", "-qm", "move head"]);
    }
    if (process.env.SIGNAL_STEP === "${name}") {
      process.kill(process.pid, "SIGTERM");
    }
    if (process.env.FAIL_STEP === "${name}") {
      process.exit(1);
    }
  `;
  write("scripts/checks/check-secrets.ts", stub("secrets"));
  write("scripts/check-effect.ts", stub("effect"));
  write("scripts/checks/check-format.ts", stub("format"));
  cpSync(CHECK_AFFECTED, path.join(root, "scripts/checks/check-affected.mjs"));
  const base = commit("install stubs");
  git("update-ref", "refs/remotes/origin/main", base);
  write("docs/note.md", "hello\n");
  const head1 = commit("docs change");

  const runCli = (args: string[] = [], extraEnv: Record<string, string> = {}) =>
    spawnSync(process.execPath, [CHECK_AFFECTED, ...args], {
      cwd: root,
      encoding: "utf8",
      env: {
        ...process.env,
        DEV_SLOT_BYPASS: "1",
        ...extraEnv,
      },
    });

  write("untracked.txt", "wip\n");
  const dirtyBefore = runCli(["--base", base]);
  assert.equal(dirtyBefore.status, 0, dirtyBefore.stdout + dirtyBefore.stderr);
  assert.equal(readPassRecord(passRecordPath(root)), undefined);
  rmSync(path.join(root, "untracked.txt"));

  const dirtyDuring = runCli(["--base", base], { DIRTY_DURING: "effect" });
  assert.equal(dirtyDuring.status, 0, dirtyDuring.stdout + dirtyDuring.stderr);
  assert.equal(readPassRecord(passRecordPath(root)), undefined);
  rmSync(path.join(root, "during.txt"));

  const interrupted = runCli(["--base", base], { SIGNAL_STEP: "format" });
  assert.equal(interrupted.status, 1, interrupted.stdout + interrupted.stderr);
  assert.equal(readPassRecord(passRecordPath(root)), undefined);

  const movedHead = runCli(["--base", base], { MOVE_HEAD_DURING: "effect" });
  assert.equal(movedHead.status, 0, movedHead.stdout + movedHead.stderr);
  assert.equal(readPassRecord(passRecordPath(root)), undefined);
  assert.notEqual(git("rev-parse", "HEAD"), head1);

  const currentHead = git("rev-parse", "HEAD");
  const cleanPass = runCli(["--base", base]);
  assert.equal(cleanPass.status, 0, cleanPass.stdout + cleanPass.stderr);
  assert.equal(readPassRecord(passRecordPath(root))?.head, currentHead);

  const failedFresh = runCli(["--base", base, "--fresh"], {
    FAIL_STEP: "secrets",
  });
  assert.equal(failedFresh.status, 1, failedFresh.stdout + failedFresh.stderr);
  assert.equal(readPassRecord(passRecordPath(root)), undefined);
});

test("check script or Node version change invalidates saved exact-HEAD pass record", (t) => {
  const { root, git, write, commit } = createTempRepo(t);
  const logFile = path.join(root, ".git/step-runs.log");
  const stub = (name: string) => `
    import { appendFileSync } from "node:fs";
    appendFileSync(${JSON.stringify(logFile)}, "${name}\\n");
  `;
  write("scripts/checks/check-secrets.ts", stub("secrets"));
  write("scripts/check-effect.ts", stub("effect"));
  write("scripts/checks/check-format.ts", stub("format"));
  cpSync(CHECK_AFFECTED, path.join(root, "scripts/checks/check-affected.mjs"));
  const base = commit("install stubs");
  git("update-ref", "refs/remotes/origin/main", base);
  write("docs/note.md", "hello\n");
  const head = commit("docs change");

  const runCli = (args: string[] = []) =>
    spawnSync(process.execPath, [CHECK_AFFECTED, ...args], {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, DEV_SLOT_BYPASS: "1" },
    });
  const countRuns = () =>
    existsSync(logFile)
      ? readFileSync(logFile, "utf8").trim().split("\n").filter(Boolean).length
      : 0;

  assert.equal(runCli(["--base", base]).status, 0);
  assert.equal(countRuns(), 3);
  assert.equal(runCli(["--base", base]).status, 0);
  assert.equal(countRuns(), 3);

  // Different Node version in saved record invalidates fast reuse.
  const recPath = passRecordPath(root);
  const rec = readPassRecord(recPath);
  assert.equal(rec?.head, head);
  writeFileSync(
    recPath,
    JSON.stringify({ ...rec, nodeVersion: "v20.0.0" }, null, 2) + "\n",
  );
  assert.equal(runCli(["--base", base]).status, 0);
  assert.equal(countRuns(), 6);

  // Different checkerHash (e.g., check script changed) invalidates fast reuse.
  writeFileSync(
    recPath,
    JSON.stringify(
      { ...readPassRecord(recPath), checkerHash: "0".repeat(64) },
      null,
      2,
    ) + "\n",
  );
  const afterHash = runCli(["--base", base]);
  assert.equal(afterHash.status, 0, afterHash.stdout + afterHash.stderr);
  assert.equal(countRuns(), 9);
});

test("package.json wires ci:local:affected outside ci:checks:fast and removes phone/benchmark from ci:local:project", () => {
  const manifest = JSON.parse(
    readFileSync(path.join(repoRoot, "package.json"), "utf8"),
  ) as { scripts: Record<string, string> };
  const fastPattern = new RegExp(
    manifest.scripts["ci:checks:fast"]!.match(/"\/(.+)\/"/)![1]!,
  );
  assert.equal(
    manifest.scripts["ci:local:affected"],
    "node scripts/checks/check-affected.mjs",
  );
  assert.equal(fastPattern.test("ci:local:affected"), false);
  assert.equal(
    manifest.scripts["review:mobile"],
    "node scripts/dev/local-mobile-review.mjs",
  );
  assert.equal(fastPattern.test("review:mobile"), false);
  assert.doesNotMatch(
    manifest.scripts["ci:local:project"]!,
    /local-mobile-review|publication-performance/,
  );
  assert.match(
    manifest.scripts["ci:local:project"]!,
    /memex:sync check-publish/,
  );
});

test("a document change runs the quick checks that GitHub runs, such as the file size", () => {
  const plan = planAffectedChecks({
    root: repoRoot,
    base: "HEAD",
    head: "HEAD",
    changedFiles: ["docs/agents/ci.md"],
    trackedFiles: ["docs/agents/ci.md"],
  });
  const names = plan.lightSteps.map((step) => step.name);
  assert.ok(names.includes("check:file-size"));
  assert.ok(names.includes("check:touched-file-size"));
  assert.ok(names.includes("check:template-paths"));
});
