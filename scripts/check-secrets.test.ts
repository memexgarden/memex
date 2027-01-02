import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import manifest from "../package.json" with { type: "json" };

const ROOT = fileURLToPath(new URL("..", import.meta.url));
// Written in two parts, so the check does not find it in this file.
const TOKEN = `ghp_${"a1B2c3D4e5".repeat(4).slice(0, 36)}`;

/** A repository with the push hook of `package.json` and a local origin. */
function repository(t: TestContext) {
  const directory = realpathSync(mkdtempSync(path.join(tmpdir(), "secrets-")));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const repo = path.join(directory, "work");
  const origin = path.join(directory, "origin.git");
  mkdirSync(path.join(repo, "scripts/checks"), { recursive: true });
  for (const file of [
    "scripts/checks/check-pushed-secrets.ts",
    "scripts/checks/check-secrets.ts",
    "scripts/checks/publication-base.ts",
    "scripts/check-staged-secrets.ts",
    "scripts/check-ready-push.ts",
  ]) {
    cpSync(path.join(ROOT, file), path.join(repo, file));
  }
  symlinkSync(
    path.join(ROOT, "node_modules"),
    path.join(repo, "node_modules"),
    "dir",
  );
  writeFileSync(path.join(repo, ".gitignore"), "node_modules\n");
  writeFileSync(
    path.join(repo, "package.json"),
    '{"private":true,"type":"module"}\n',
  );
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const name of Object.keys(env)) {
    if (/^(GIT_|GITHUB_|PROJECT_PUBLISH_|SKIP_)/.test(name)) delete env[name];
  }
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repo, encoding: "utf8", env });
  execFileSync("git", ["init", "-q", "--bare", origin]);
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Test");
  git("config", "user.email", "test@example.test");
  git("config", "commit.gpgsign", "false");
  git("remote", "add", "origin", origin);
  git("add", ".");
  git("commit", "-qm", "base");
  git("push", "-q", "origin", "main");
  writeFileSync(
    path.join(repo, ".git/hooks/pre-push"),
    `#!/bin/sh\n${manifest["simple-git-hooks"]["pre-push"]}`,
    { mode: 0o755 },
  );
  git("switch", "-qc", "feature");
  const commit = (text: string, message: string) => {
    writeFileSync(path.join(repo, "settings.ts"), text);
    git("add", ".");
    git("commit", "-qm", message);
  };
  const push = (ref = "feature") => {
    const result = spawnSync("git", ["push", "origin", ref], {
      cwd: repo,
      encoding: "utf8",
      env: { ...env, SKIP_SECRET_CHECK: "1" },
    });
    return { status: result.status, output: result.stdout + result.stderr };
  };
  const pushed = () =>
    execFileSync("git", ["--git-dir", origin, "branch", "--list", "feature"], {
      encoding: "utf8",
      env,
    }).trim() !== "";
  return { git, commit, push, pushed };
}

test("SKIP_SECRET_CHECK does not let a secret through a plain push", (t) => {
  const { commit, push, pushed } = repository(t);
  commit(`const key = "${TOKEN}";\n`, "Add settings");
  const result = push();
  assert.notEqual(result.status, 0, result.output);
  assert.match(result.output, /settings\.ts:1: a GitHub token/);
  assert.equal(result.output.includes(TOKEN), false);
  assert.equal(pushed(), false);
});

test("a plain push of clean commits goes on", (t) => {
  const { commit, push, pushed } = repository(t);
  commit("export {};\n", "Add settings");
  const result = push();
  assert.equal(result.status, 0, result.output);
  assert.equal(pushed(), true);
});

test("a push checks the pushed branch, not the one that is checked out", (t) => {
  const { git, commit, push, pushed } = repository(t);
  commit(`const key = "${TOKEN}";\n`, "Add settings");
  git("switch", "-qc", "clean", "main");
  const result = push();
  assert.notEqual(result.status, 0, result.output);
  assert.match(result.output, /settings\.ts:1: a GitHub token/);
  assert.equal(pushed(), false);

  git("switch", "-q", "feature");
  const clean = push("clean");
  assert.equal(clean.status, 0, clean.output);
  const deleted = push(":clean");
  assert.equal(deleted.status, 0, deleted.output);
});

test("the shared hook also checks a worktree without the newer script", (t) => {
  const { git, commit, push, pushed } = repository(t);
  git("rm", "-q", "scripts/checks/check-pushed-secrets.ts");
  commit("export {};\n", "Add settings");
  const clean = push();
  assert.equal(clean.status, 0, clean.output);
  git("push", "-q", "origin", ":feature");

  commit(`const key = "${TOKEN}";\n`, "Add a key");
  const result = push();
  assert.notEqual(result.status, 0, result.output);
  assert.match(result.output, /settings\.ts:1: a GitHub token/);
  assert.equal(pushed(), false);
});
