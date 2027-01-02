import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { decideAffectedPush } from "./memex-affected-push.ts";

const ZERO = "0".repeat(40);
const REMOTE = "git@github.com:memexgarden/app.git";

/** A branch with two commits on top of main, and pushes of it. */
function setUp(t: TestContext) {
  const root = mkdtempSync(path.join(tmpdir(), "memex-affected-push-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      ["-c", "user.name=Test", "-c", "user.email=test@example.com", ...args],
      { cwd: root, encoding: "utf8" },
    ).trim();
  const commit = (message: string) => {
    git("commit", "-qm", message, "--allow-empty", "--no-gpg-sign");
    return git("rev-parse", "HEAD");
  };
  git("init", "-q", "-b", "main");
  const main = commit("main");
  git("update-ref", "refs/remotes/origin/main", main);
  git("switch", "-qc", "feature/a");
  const first = commit("first");
  const second = commit("second");
  const save = (record: unknown) =>
    writeFileSync(
      path.join(root, ".git/affected-checks.json"),
      typeof record === "string" ? record : JSON.stringify(record),
    );
  const push = (
    sha: string,
    {
      ref = "refs/heads/feature/a",
      remoteUrl = REMOTE,
      env = {} as Record<string, string>,
    } = {},
  ) =>
    decideAffectedPush({
      env,
      stdin: `refs/heads/feature/a ${sha} ${ref} ${ZERO}\n`,
      remoteUrl,
      cwd: root,
    });
  return { root, git, main, first, second, save, push };
}

test("refuses a commit until exactly this commit passed", (t) => {
  const { main, first, second, save, push } = setUp(t);

  const refused = push(second);
  assert.equal(refused.allow, false);
  assert.match(JSON.stringify(refused), new RegExp(second));
  assert.match(JSON.stringify(refused), /pnpm run ci:local:affected/);

  save({ head: first, base: main });
  assert.equal(push(second).allow, false);
  assert.deepEqual(push(first), { allow: true });
  save({ head: second, base: main });
  assert.deepEqual(push(second), { allow: true });
});

test("refuses a pass that was not compared with main", (t) => {
  const { second, save, push } = setUp(t);
  save({ head: second, base: second });
  assert.equal(push(second).allow, false);
});

test("allows pushes that need no check", (t) => {
  const { main, second, push } = setUp(t);
  const allowed = { allow: true };
  assert.deepEqual(push(main), allowed);
  assert.deepEqual(push(ZERO), allowed);
  assert.deepEqual(push(second, { ref: "refs/tags/v1" }), allowed);
  assert.deepEqual(
    push(second, { ref: "refs/heads/affected-tests/1" }),
    allowed,
  );
  assert.deepEqual(push(second, { env: { PR_READY_PUSH: "1" } }), allowed);
  for (const remoteUrl of [
    "git@github.com:contributor/app.git",
    "git@gitlab.com:memexgarden/app.git",
    "/tmp/app.git",
  ]) {
    assert.deepEqual(push(second, { remoteUrl }), allowed);
  }
});

test("warns and allows when the lookup fails", (t) => {
  const { git, second, save, push } = setUp(t);
  const assertWarns = () => {
    const decision = push(second);
    assert.equal(decision.allow, true);
    assert.match(JSON.stringify(decision), /the push goes on/);
  };
  save("{not json");
  assertWarns();
  save({ head: second });
  assertWarns();
  git("update-ref", "-d", "refs/remotes/origin/main");
  assertWarns();
});

test("the hook gives both guards the pushed commits and stops at a refusal", (t) => {
  const { second } = setUp(t);
  const manifest = JSON.parse(readFileSync("package.json", "utf8")) as {
    "simple-git-hooks": Record<string, string>;
  };
  const line = `refs/heads/feature/a ${second} refs/heads/feature/a ${ZERO}\n`;
  // Stands in for pnpm and prints what each guard gets.
  const run = (refusedBy: string) =>
    spawnSync(
      "sh",
      [
        "-c",
        `pnpm() { shift 1; echo "$2 $4 $(cat)"; [ "$2" != "${refusedBy}" ]; }\n${manifest["simple-git-hooks"]["pre-push"]}`,
        "pre-push",
        "origin",
        REMOTE,
      ],
      { cwd: process.cwd(), input: line, encoding: "utf8" },
    );
  const passed = run("");
  assert.equal(passed.status, 0, passed.stderr);
  for (const script of ["check-ready-push.ts", "memex-affected-push.ts"]) {
    assert.ok(
      passed.stdout.includes(`scripts/${script} ${REMOTE} ${line.trim()}`),
      passed.stdout,
    );
    assert.notEqual(run(`scripts/${script}`).status, 0);
  }
});
