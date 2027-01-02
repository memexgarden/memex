import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { commitAll, writeFakeSettings } from "./agent-review-fixtures.ts";
import { localRepository } from "./agent-review-local-fixture.ts";
import { pullTextHash } from "./agent-review-local-pass.ts";
import { BODY, TITLE } from "./pr-ship-fixture.ts";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));

const REQUIRED_SCRIPTS = [
  "memex-draft-ci-checks.ts",
  "memex-merge-queue.ts",
  "merge-queue.ts",
  "migration-order.ts",
  "../server/scripts/database/migration-plan.mjs",
  "queued-review.ts",
  "agent-review-shared.ts",
  "agent-review-constants.ts",
  "dev/release.mjs",
  "dev/release-timing.mjs",
  "pr-ready.ts",
  "pr-ready-checks.ts",
  "incremental-tests.ts",
  "incremental-test-store.ts",
  "check-app-test-inputs.ts",
  "pr-ready-evidence.ts",
  "pr-ready-state.ts",
  "pr-remote.ts",
  "pr-intent.ts",
  "regression-test.ts",
  "github-repository.ts",
  "template-files.ts",
  "ci-inputs.ts",
  "check-black-box-coverage.ts",
  "dev/review-once.mjs",
  "../testing/e2e/scripts/folder-lock.mjs",
];

test("after failed checks and a completed review, the next commit gets an incremental review", async (t) => {
  const repo = await localRepository(t);
  const { directory } = repo;
  for (const file of REQUIRED_SCRIPTS) {
    const src = path.join(repoRoot, "scripts", file);
    const dest = path.join(directory, "scripts", file);
    mkdirSync(path.dirname(dest), { recursive: true });
    cpSync(src, dest);
  }
  writeFileSync(
    path.join(directory, "scripts/dev/verify-ui.mjs"),
    "process.exit(0);\n",
  );
  mkdirSync(path.join(directory, ".github/workflows"), { recursive: true });
  cpSync(
    path.join(repoRoot, ".github/workflows/ci.yml"),
    path.join(directory, ".github/workflows/ci.yml"),
  );
  writeFileSync(
    path.join(directory, "package.json"),
    JSON.stringify({
      scripts: { "review:local": "node scripts/dev/review-once.mjs" },
    }) + "\n",
  );
  writeFileSync(
    path.join(directory, "src/feature.ts"),
    "export const a = 1;\n",
  );
  const head1 = commitAll(directory, "Add feature");

  const bin = path.join(directory, "bin");
  writeFileSync(
    path.join(bin, "pnpm"),
    `#!/bin/sh
if [ "$*" = "run ci:local:affected" ]; then
  if [ -n "$FAIL_AFFECTED" ]; then
    echo "[affected] FAIL format (0.1s)"
    exit 1
  fi
  echo "[affected] PASS format (0.1s)"
  echo "[affected] Passed (1 step(s)) in 0.1s."
  exit 0
fi
if [ "$*" = "run review:local" ]; then
  exec "${process.execPath}" scripts/dev/review-once.mjs
fi
exit 0
`,
    { mode: 0o755 },
  );

  const gh = path.join(bin, "gh");
  renameSync(gh, `${gh}-orig`);
  writeFileSync(
    gh,
    `#!/bin/sh
case "$*" in
  *"/pulls?"*)
    printf '%s' "$PULLS_JSON"
    exit 0
    ;;
  *"/labels/remote-babysit"*|*"/labels")
    exit 0
    ;;
  *"/ci.yml/runs?"*)
    printf '{"workflow_runs":[]}'
    exit 0
    ;;
  *" graphql "*)
    cat >/dev/null
    printf '{"data":{"repository":{"ref":null,"mergeQueue":null}}}'
    exit 0
    ;;
  *) exec "$0-orig" "$@";;
esac
`,
    { mode: 0o755 },
  );

  const pullsJson = JSON.stringify([
    {
      number: 7,
      draft: true,
      labels: [],
      html_url: "https://github.com/acme/repo/pull/7",
      title: TITLE,
      body: BODY,
      base: { ref: "main" },
      user: { login: "contributor" },
      head: { sha: "0".repeat(40) },
    },
  ]);

  const runRelease = async (extra: Record<string, string> = {}) => {
    writeFileSync(path.join(directory, "calls.txt"), "");
    writeFileSync(path.join(directory, "answers.json"), JSON.stringify({}));
    const environment = {
      ...process.env,
      PATH: `${bin}${path.delimiter}${process.env.PATH}`,
      HOME: process.env.HOME ?? os.homedir(),
      CODEX_HOME: repo.codexHome,
      RUNNER_TEMP: directory,
      FAKE_GH_ANSWERS: path.join(directory, "answers.json"),
      FAKE_CALLS: path.join(directory, "calls.txt"),
      FAKE_CLAUDE_OUTPUT: JSON.stringify({
        structured_output: { findings: [] },
      }),
      FAKE_CODEX_MESSAGE: JSON.stringify({ findings: [] }),
      PULLS_JSON: pullsJson,
      ...extra,
    };
    await writeFakeSettings(directory, environment);
    const res = spawnSync(
      process.execPath,
      ["scripts/dev/release.mjs", "ship-all", "--remote"],
      { cwd: directory, encoding: "utf8", env: environment },
    );
    const calls = readFileSync(path.join(directory, "calls.txt"), "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as { call: string; args: string[] });
    return { status: res.status, output: res.stdout + res.stderr, calls };
  };

  // Round 1: affected checks fail while real local review finishes and saves state at head1.
  const round1 = await runRelease({ FAIL_AFFECTED: "1" });
  assert.equal(round1.status, 1, round1.output);
  assert.match(round1.output, /FAIL format/);
  assert.match(round1.output, /looked for new problems in each change/);
  const savedState = JSON.parse(
    readFileSync(
      path.join(directory, ".git/agent-review-local/feature-test.json"),
      "utf8",
    ),
  );
  assert.equal(savedState.reviewed, head1);
  assert.equal(savedState.complete, true);
  assert.equal(savedState.text, pullTextHash({ title: TITLE, body: BODY }));

  writeFileSync(
    path.join(directory, "src/feature.ts"),
    "export const a = 2;\n",
  );
  const head2 = commitAll(directory, "Fix formatting");
  const round2 = await runRelease();
  assert.equal(round2.status, 2, round2.output);
  assert.match(
    round2.output,
    new RegExp(`looked for new problems in the changes after ${head1}`),
  );
  const modelPrompts = round2.calls
    .filter((entry) => entry.call === "claude" || entry.call === "codex")
    .map((entry) => entry.args.join(" "));
  // A small fix after a review by both models goes to one model.
  assert.equal(modelPrompts.length, 1, round2.output);
  assert.match(modelPrompts[0], new RegExp(head1));
  const finalState = JSON.parse(
    readFileSync(
      path.join(directory, ".git/agent-review-local/feature-test.json"),
      "utf8",
    ),
  );
  assert.equal(finalState.reviewed, head2);
});
