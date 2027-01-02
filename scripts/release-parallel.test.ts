import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { report } from "./dev/release-timing.mjs";
import { git, pullRequest, setup, withPull } from "./pr-ship-fixture.ts";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));

const RELEASE_SCRIPTS = [
  "memex-draft-ci-checks.ts",
  "memex-merge-queue.ts",
  "migration-order.ts",
  "../server/scripts/database/migration-plan.mjs",
  "queued-review.ts",
  "agent-review-shared.ts",
  "agent-review-constants.ts",
  "dev/release.mjs",
  "dev/release-timing.mjs",
];

const FULL_CHECKS = /^run ci:checks(:fast)?$/m;

function installReleaseScripts(root: string) {
  for (const file of RELEASE_SCRIPTS) {
    cpSync(
      path.join(repoRoot, "scripts", file),
      path.join(root, "scripts", file),
    );
  }
}

function countLines(text: string, expected: string) {
  return text.split("\n").filter((line) => line === expected).length;
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitForFile(file: string, timeoutMs = 8000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (existsSync(file)) {
      const content = readFileSync(file, "utf8").trim();
      if (content) return content;
    }
    await sleep(25);
  }
  throw new Error(`Timed out waiting for ${file}`);
}

async function waitUntilDead(pid: number, timeoutMs = 4000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isAlive(pid)) return true;
    await sleep(25);
  }
  return !isAlive(pid);
}

/**
 * Sets up a temp repository with release.mjs + stubbed pnpm/gh that support
 * parallel rendezvous, simulated affected checks, review output, and interrupt
 * PID tracking without running real AI models or GitHub calls.
 */
function setupParallelRepo(t: TestContext, { draftCI = true } = {}) {
  const x = setup(t);
  if (draftCI) {
    x.addDraftCI();
  }
  installReleaseScripts(x.root);
  git(x.root, "add", ".");
  git(x.root, "commit", "-m", "Install release scripts");

  const bin = path.join(x.root, "../bin");
  const pnpm = path.join(bin, "pnpm");
  writeFileSync(
    pnpm,
    `#!/bin/sh
printf "%s\\n" "$*" >> "$CALLS"

meet() {
  [ -n "$MEET" ] || return 0
  : > "$MEET/$1"
  i=0
  while [ ! -f "$MEET/$2" ]; do
    i=$((i + 1))
    [ "$i" -gt 100 ] && { echo "Timed out waiting for $2 to overlap with $1" >&2; exit 3; }
    sleep 0.05
  done
}

check_stale_index() {
  if [ -n "$STALE_INDEX" ]; then
    touch -t 200001010000 file.txt
    before=$(cksum .git/index)
    git status --porcelain >/dev/null
    [ "$before" = "$(cksum .git/index)" ] || { echo "Locked .git/index during $*" >&2; exit 4; }
  fi
}

if [ "$*" = "run ci:local:affected" ]; then
  if [ -n "$AFFECTED_PID_FILE" ]; then
    sleep 30 &
    child=$!
    printf "%s\\n%s\\n" "$$" "$child" > "$AFFECTED_PID_FILE"
    wait "$child"
    exit 0
  fi
  check_stale_index
  echo "[affected] $(git rev-parse --short=12 HEAD) vs base $(git merge-base HEAD origin/main | cut -c1-12) (1 changed file(s))"
  meet affected review
  if [ -n "$AFFECTED_WAIT_FOR" ]; then
    i=0
    while [ ! -f "$AFFECTED_WAIT_FOR" ]; do
      i=$((i + 1))
      [ "$i" -gt 100 ] && exit 3
      sleep 0.05
    done
  fi
  if [ -n "$AFFECTED_SLEEP" ]; then
    sleep "$AFFECTED_SLEEP"
  fi
  if [ -n "$FAIL_LIGHT" ]; then
    echo "[affected] FAIL format (0.1s)"
    echo "format boom" >&2
    echo "[affected] Failed (1/3) in 0.1s: format" >&2
    exit 1
  fi
  echo "[affected] PASS secrets (0.1s)"
  echo "[affected] PASS format (0.1s)"
  if [ -n "$FAIL_HEAVY" ]; then
    echo "[affected] FAIL check:script-types (0.2s)"
    echo "typecheck boom" >&2
    echo "[affected] Failed (1/3) in 0.3s: check:script-types" >&2
    exit 1
  fi
  echo "[affected] PASS check:script-types (0.2s)"
  echo "[affected] Passed (3 step(s)) in 0.3s."
  [ -n "$AFFECTED_DONE_FILE" ] && : > "$AFFECTED_DONE_FILE"
  exit 0
fi

if [ "$*" = "run review:local" ]; then
  if [ -n "$REVIEW_PID_FILE" ]; then
    sleep 30 &
    child=$!
    printf "%s\\n%s\\n" "$$" "$child" > "$REVIEW_PID_FILE"
    wait "$child"
    exit 0
  fi
  check_stale_index
  meet review affected
  if [ -n "$REVIEW_SLEEP" ]; then
    sleep "$REVIEW_SLEEP"
  fi
  echo "[claude] reviewed"
  echo "[codex] reviewed"
  echo ""
  echo "Result of the local review"
  if [ "\${REVIEW_STATUS:-0}" = "0" ]; then
    echo "0 open findings, 0 open notes, 0 fixed issues."
    if [ -n "$AGENT_REVIEW_RESULT" ]; then
      printf '{"head":"%s","base":"%s","pull":%s,"text":%s}' "$(git rev-parse HEAD)" "$(git merge-base HEAD origin/main)" "\${LOCAL_PULL:-null}" "\${LOCAL_TEXT:-null}" > "$AGENT_REVIEW_RESULT"
    fi
  else
    echo "F1 (fix-required): sample blocking finding"
    echo "1 open findings, 0 open notes, 0 fixed issues."
  fi
  [ -n "$REVIEW_DONE_FILE" ] && : > "$REVIEW_DONE_FILE"
  exit "\${REVIEW_STATUS:-0}"
fi

exit 0
`,
  );
  chmodSync(pnpm, 0o755);

  const gh = path.join(bin, "gh");
  renameSync(gh, `${gh}-base`);
  writeFileSync(
    gh,
    `#!/bin/sh
case "$*" in
  *" graphql "*)
    cat >/dev/null
    printf "gh %s\\n" "$*" >> "$CALLS"
    printf "%s" "$GRAPHQL"
    ;;
  *) exec "$0-base" "$@";;
esac
`,
    { mode: 0o755 },
  );

  const head = () => git(x.root, "rev-parse", "HEAD");
  const queueGraphql = () =>
    JSON.stringify({
      data: {
        repository: {
          viewerPermission: "WRITE",
          pullRequest: {
            state: "OPEN",
            isDraft: false,
            headRefOid: head(),
            isMergeQueueEnabled: true,
            isInMergeQueue: true,
          },
        },
      },
    });

  const run = (
    step: "ship-all" | "push-all",
    modeFlag: "--remote" | "--local" | "",
    extra: Record<string, string> = {},
  ) =>
    spawnSync(
      process.execPath,
      ["scripts/dev/release.mjs", step, ...(modeFlag ? [modeFlag] : [])],
      {
        cwd: x.root,
        encoding: "utf8",
        env: {
          ...process.env,
          ...withPull,
          PATH: `${bin}${path.delimiter}${process.env.PATH}`,
          CALLS: path.join(x.root, "../calls"),
          PULLS: pullRequest(true, "old"),
          RUNS: JSON.stringify({ workflow_runs: [] }),
          GRAPHQL: queueGraphql(),
          GIT_AUTHOR_NAME: "Test",
          GIT_AUTHOR_EMAIL: "test@example.com",
          GIT_COMMITTER_NAME: "Test",
          GIT_COMMITTER_EMAIL: "test@example.com",
          ...extra,
        },
      },
    );

  return { x, bin, head, queueGraphql, run };
}

function makeMeet(t: TestContext) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "parallel-release-meet-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("affected checks and local review overlap in time, preserve output and exit 2, and reuse passes on retry", (t) => {
  for (const step of ["ship-all", "push-all"] as const) {
    const { x, head, run } = setupParallelRepo(t);
    const meet = makeMeet(t);
    const first = run(step, "--remote", {
      MEET: meet,
      STALE_INDEX: "1",
    });
    assert.equal(first.status, 2, first.stdout + first.stderr);
    // Both must have overlapped (otherwise `meet` exits 3) and completed before pushing/labeling.
    const calls = x.calls();
    assert.equal(countLines(calls, "run ci:local:affected"), 1, calls);
    assert.equal(countLines(calls, "run review:local"), 1, calls);
    assert.match(calls, /labels\[\]=remote-babysit[\s\S]*ci\.yml\/runs/);
    // Draft CI runs the full checks, so they do not run here too.
    assert.doesNotMatch(calls, FULL_CHECKS);
    // Output keeps `[affected]` lines and the review report intact without interleaving.
    const affectedEnd = first.stdout.indexOf("[affected] Passed");
    const reviewStart = first.stdout.indexOf("Result of the local review");
    assert.ok(affectedEnd >= 0, first.stdout);
    assert.ok(reviewStart > affectedEnd, first.stdout);
    // Overlapping timings are recorded in release-times.jsonl.
    const timesFile = path.join(x.root, ".git/release-times.jsonl");
    const rows = readFileSync(timesFile, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    const affectedPhase = rows.find((row) => row.name === "affected checks");
    const reviewPhase = rows.find((row) => row.name === "local review");
    assert.ok(affectedPhase && reviewPhase, JSON.stringify(rows));
    assert.ok(
      affectedPhase.start <= reviewPhase.end &&
        reviewPhase.start <= affectedPhase.end,
      `Expected overlapping phases: ${JSON.stringify({ affectedPhase, reviewPhase })}`,
    );
    const formatted = report(rows, head());
    assert.match(formatted, /affected checks/);
    assert.match(formatted, /local review/);

    // Repeat once Draft CI passed: review is reused without running review:local again.
    const currentHead = head();
    const published = run(step, "--remote", {
      PULLS: pullRequest(true, currentHead),
      RUNS: JSON.stringify({
        workflow_runs: [
          {
            id: 42,
            head_sha: currentHead,
            run_number: 1,
            display_title: "Draft CI",
            html_url: "https://github.com/acme/app/actions/runs/42",
            pull_requests: [{ number: 7 }],
          },
        ],
      }),
      JOBS: JSON.stringify({
        jobs: [
          { name: "CI passed", status: "completed", conclusion: "success" },
        ],
      }),
    });
    assert.equal(published.status, 0, published.stdout + published.stderr);
    assert.equal(countLines(x.calls(), "run review:local"), 1, x.calls());
    assert.match(x.calls(), /agent-review-local-pass/);
    assert.match(x.calls(), /gh pr ready 7/);
    assert.doesNotMatch(x.calls(), FULL_CHECKS);
  }
});

test("a local run after a remote run at the same commit still runs the full checks", (t) => {
  const { x, head, run } = setupParallelRepo(t);
  const remote = run("ship-all", "--remote");
  assert.equal(remote.status, 2, remote.stdout + remote.stderr);
  assert.doesNotMatch(x.calls(), FULL_CHECKS);
  const local = run("ship-all", "--local", {
    PULLS: pullRequest(true, head()),
  });
  assert.equal(local.status, 0, local.stdout + local.stderr);
  assert.match(x.calls(), FULL_CHECKS);
});

test("the mode is chosen once, and a commit during that choice gets no pass", (t) => {
  const { x, run } = setupParallelRepo(t);
  const chosen = run("ship-all", "", { VISIBILITY: "PUBLIC" });
  assert.equal(chosen.status, 2, chosen.stdout + chosen.stderr);
  assert.equal(x.calls().match(/gh repo view/g)?.length, 1, x.calls());
  assert.doesNotMatch(x.calls(), FULL_CHECKS);

  const late = setupParallelRepo(t);
  const result = late.run("ship-all", "", {
    VISIBILITY: "PUBLIC",
    COMMIT_GH: "repo view",
  });
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stderr, /HEAD or the working tree changed/);
  assert.equal(late.x.record().checks.check, undefined);
  assert.doesNotMatch(late.x.calls(), /remote-babysit/);
});

test("local mode runs affected checks and review in parallel and does not rerun review in pr-ready", (t) => {
  const { x, head, run } = setupParallelRepo(t, { draftCI: false });
  const meet = makeMeet(t);
  const result = run("ship-all", "--local", {
    MEET: meet,
    STALE_INDEX: "1",
    PULLS: pullRequest(true, head()),
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(countLines(x.calls(), "run ci:local:affected"), 1, x.calls());
  assert.equal(countLines(x.calls(), "run review:local"), 1, x.calls());
  assert.equal(git(x.origin, "rev-parse", "feature/trial"), head());
  assert.match(x.calls(), /gh pr ready 7/);
});

test("a fix that names no regression test stops before the review can save a pass", (t) => {
  const { x, run } = setupParallelRepo(t);
  const pulls = JSON.parse(pullRequest(true, "old"));
  const result = run("ship-all", "--remote", {
    PULLS: JSON.stringify(
      pulls.map((pull: object) => ({ ...pull, title: "Fix the counter" })),
    ),
  });
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stderr, /Regression test/);
  assert.equal(countLines(x.calls(), "run review:local"), 0, x.calls());
});

test("a failing light step still lets the review finish and save, and nothing is published", (t) => {
  const { x, run } = setupParallelRepo(t);
  const meet = makeMeet(t);
  const reviewDone = path.join(meet, "review-done");
  const result = run("ship-all", "--remote", {
    MEET: meet,
    FAIL_LIGHT: "1",
    REVIEW_SLEEP: "0.2",
    REVIEW_DONE_FILE: reviewDone,
  });
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.equal(
    existsSync(reviewDone),
    true,
    "review must finish after failing light step",
  );
  assert.equal(x.record().checks.review?.status, "passed");
  assert.match(result.stdout + result.stderr, /\[affected\] FAIL format/);
  assert.match(result.stdout, /Result of the local review/);
  assert.match(result.stderr, /affected checks: failed/);
  assert.match(result.stderr, /local review: passed/);
  assert.doesNotMatch(
    x.calls(),
    /remote-babysit|ci\.yml\/runs|agent-review-local-pass|pr ready/,
  );
  assert.equal(git(x.origin, "for-each-ref", "refs/heads/feature/trial"), "");
});

test("failing heavy checks prevent publication although the review passed, and retry reuses the review", (t) => {
  const { x, run } = setupParallelRepo(t);
  const meet = makeMeet(t);
  const failed = run("ship-all", "--remote", {
    MEET: meet,
    FAIL_HEAVY: "1",
    REVIEW_SLEEP: "0.2",
  });
  assert.equal(failed.status, 1, failed.stdout + failed.stderr);
  assert.equal(x.record().checks.review?.status, "passed");
  assert.match(failed.stdout + failed.stderr, /FAIL check:script-types/);
  assert.match(failed.stdout, /Result of the local review/);
  assert.match(failed.stderr, /affected checks: failed/);
  assert.match(failed.stderr, /local review: passed/);
  assert.doesNotMatch(
    x.calls(),
    /remote-babysit|ci\.yml\/runs|agent-review-local-pass|pr ready/,
  );
  assert.equal(git(x.origin, "for-each-ref", "refs/heads/feature/trial"), "");

  // Retry on the same HEAD with checks fixed: review is reused without running review:local again.
  const retried = run("ship-all", "--remote");
  assert.equal(retried.status, 2, retried.stdout + retried.stderr);
  assert.equal(countLines(x.calls(), "run review:local"), 1, x.calls());
  assert.match(x.calls(), /labels\[\]=remote-babysit/);
});

test("a failing review lets affected checks finish and prevents publication", (t) => {
  const { x, run } = setupParallelRepo(t);
  const meet = makeMeet(t);
  const reviewDone = path.join(meet, "review-done");
  const affectedDone = path.join(meet, "affected-done");
  const result = run("ship-all", "--remote", {
    MEET: meet,
    REVIEW_STATUS: "1",
    REVIEW_DONE_FILE: reviewDone,
    AFFECTED_WAIT_FOR: reviewDone,
    AFFECTED_DONE_FILE: affectedDone,
  });
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.equal(
    existsSync(affectedDone),
    true,
    "affected checks must finish after review fails",
  );
  assert.match(result.stdout, /\[affected\] Passed/);
  assert.match(result.stdout, /F1 \(fix-required\)/);
  assert.match(result.stderr, /open findings/);
  assert.match(result.stderr, /affected checks: passed/);
  assert.match(result.stderr, /local review: failed/);
  assert.doesNotMatch(
    x.calls(),
    /remote-babysit|ci\.yml\/runs|agent-review-local-pass|pr ready/,
  );
  assert.equal(git(x.origin, "for-each-ref", "refs/heads/feature/trial"), "");
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  test(`${signal} stops both child processes and leaves no orphans or saved review pass`, async (t) => {
    const { x, bin, queueGraphql } = setupParallelRepo(t);
    const scratch = makeMeet(t);
    const affectedPidFile = path.join(scratch, "affected.pid");
    const reviewPidFile = path.join(scratch, "review.pid");
    const child = spawn(
      process.execPath,
      ["scripts/dev/release.mjs", "ship-all", "--remote"],
      {
        cwd: x.root,
        stdio: ["ignore", "pipe", "pipe"],
        env: {
          ...process.env,
          ...withPull,
          PATH: `${bin}${path.delimiter}${process.env.PATH}`,
          CALLS: path.join(x.root, "../calls"),
          PULLS: pullRequest(true, "old"),
          RUNS: JSON.stringify({ workflow_runs: [] }),
          GRAPHQL: queueGraphql(),
          AFFECTED_PID_FILE: affectedPidFile,
          REVIEW_PID_FILE: reviewPidFile,
        },
      },
    );
    const exited = new Promise<number | null>((resolve) => {
      child.once("close", (code) => resolve(code));
    });
    t.after(() => {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill("SIGKILL");
      }
    });
    const affectedPids = (await waitForFile(affectedPidFile))
      .split("\n")
      .map(Number);
    const reviewPids = (await waitForFile(reviewPidFile))
      .split("\n")
      .map(Number);

    const startStop = Date.now();
    child.kill(signal);
    const code = await exited;
    assert.equal(code, signal === "SIGINT" ? 130 : 143);
    assert.ok(
      Date.now() - startStop < 10_000,
      `${signal} took too long to stop children (${Date.now() - startStop}ms)`,
    );
    for (const pid of [...affectedPids, ...reviewPids]) {
      assert.equal(
        await waitUntilDead(pid),
        true,
        `Orphan process ${pid} survived ${signal}`,
      );
    }
    const recordPath = path.join(x.root, ".git/pr-ready.json");
    if (existsSync(recordPath)) {
      const saved = JSON.parse(readFileSync(recordPath, "utf8"));
      assert.equal(saved.checks?.review ?? null, null);
    }
    assert.equal(
      existsSync(path.join(x.root, ".git/agent-review-local-result.json")),
      false,
    );
    assert.equal(git(x.origin, "for-each-ref", "refs/heads/feature/trial"), "");
  });
}
