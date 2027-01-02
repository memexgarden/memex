import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";

const planScript = fileURLToPath(new URL("ci/plan-tests.ts", import.meta.url));
const queueChecksScript = fileURLToPath(
  new URL("ci/passed-queue-checks.ts", import.meta.url),
);

function setup(t: TestContext) {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "queue-plan-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const repo = path.join(dir, "repo");
  const origin = path.join(dir, "origin");
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args],
      { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    ).trim();
  const commit = (files: Record<string, string>) => {
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
      writeFileSync(path.join(repo, file), text);
    }
    git("add", ".");
    git("commit", "-qm", "change");
    return git("rev-parse", "HEAD");
  };
  const merge = (branch: string) => {
    git("merge", "-q", "--no-ff", "-m", "merge", branch);
    return git("rev-parse", "HEAD");
  };
  execFileSync("git", ["init", "-q", "--bare", origin]);
  mkdirSync(repo);
  git("init", "-q", "-b", "main");
  git("remote", "add", "origin", origin);
  const files: Record<string, string> = {
    "scripts/ci/stack.mjs": "",
    "client/vitest.config.ts": "",
    "client/touchpoints/mobile/vitest.config.ts": "",
    "common/vitest.config.ts": "",
    "server/vitest.config.ts": "",
    "server/services/railway/provider-runtime/vitest.config.ts": "",
    "server/database/migrations/20250101000000_first.sql": "",
  };
  for (const name of ["pull", "gain", "still", "other"]) {
    files[`client/src/${name}.ts`] = "export const value = 1;";
    files[`client/src/${name}.test.ts`] = `import "./${name}";`;
  }
  commit(files);

  // The pull request changes one module, and main changes another one later.
  git("switch", "-qc", "feature");
  const head = commit({ "client/src/pull.ts": "export const value = 2;" });
  git("switch", "-q", "--detach", "main");
  const tested = merge("feature");
  git("push", "-q", "origin", `${tested}:refs/pull/7/merge`);
  git("switch", "-q", "main");

  const bin = path.join(dir, "bin");
  mkdirSync(bin);
  const answers = path.join(dir, "answers.json");
  writeFileSync(
    path.join(bin, "gh"),
    `#!${process.execPath}
const answers = JSON.parse(require("node:fs").readFileSync(${JSON.stringify(answers)}, "utf8"));
const key = Object.keys(answers).find((part) => process.argv[3].includes(part));
if (!key) process.exit(1);
console.log(JSON.stringify(answers[key]));
`,
    { mode: 0o755 },
  );
  const passedRun = (
    commitSha: string,
    checks = "success",
    lint = checks,
    lintCommit = commitSha,
  ) => ({
    jobs: [
      {
        name: "Checks",
        conclusion: checks,
        steps: [{ name: `Run checks on ${commitSha}`, conclusion: checks }],
      },
      {
        name: "Lint (ci-client)",
        conclusion: lint,
        steps: [{ name: `Run lint on ${lintCommit}`, conclusion: lint }],
      },
      {
        name: "Lint (ci-workspace)",
        conclusion: lint,
        steps: [{ name: `Run lint on ${lintCommit}`, conclusion: lint }],
      },
      { name: "CI passed", conclusion: "success", steps: [] },
    ],
  });
  const writeAnswers = (
    jobs: Record<number, unknown>,
    {
      otherPull = [],
      wrongHead = [],
      apiError = false,
    }: {
      otherPull?: number[];
      wrongHead?: number[];
      apiError?: boolean;
    } = {},
  ) => {
    if (apiError) {
      writeFileSync(answers, JSON.stringify({}));
      return;
    }
    writeFileSync(
      answers,
      JSON.stringify({
        [`head_sha=${head}`]: {
          workflow_runs: [
            {
              id: 99,
              run_number: 99,
              head_sha: head,
              display_title: "Ignored label",
              pull_requests: [{ number: 7 }],
            },
            ...Object.keys(jobs).map((id) => ({
              id: Number(id),
              run_number: Number(id),
              head_sha: wrongHead.includes(Number(id)) ? "0".repeat(40) : head,
              display_title: "CI",
              pull_requests: [
                { number: otherPull.includes(Number(id)) ? 8 : 7 },
              ],
            })),
          ],
        },
        ...Object.fromEntries(
          Object.entries(jobs).map(([id, value]) => [`runs/${id}/jobs`, value]),
        ),
      }),
    );
  };
  const plan = (jobs: Record<number, unknown>, otherPull: number[] = []) => {
    writeAnswers(jobs, { otherPull });
    const { status, stdout, stderr } = spawnSync(
      process.execPath,
      [planScript],
      {
        cwd: repo,
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: `${bin}${path.delimiter}${process.env.PATH}`,
          GITHUB_OUTPUT: "",
          GITHUB_REPOSITORY: "owner/name",
          GITHUB_EVENT_NAME: "push",
          GITHUB_REF: "refs/heads/gh-readonly-queue/main/pr-7-abc",
          GITHUB_RUN_ATTEMPT: "1",
        },
      },
    );
    assert.equal(status, 0, stderr);
    return stdout.match(/^client-tests=(.*)$/m)![1];
  };
  const reuse = (
    jobs: Record<number, unknown>,
    options: {
      otherPull?: number[];
      wrongHead?: number[];
      apiError?: boolean;
      attempt?: string;
      ref?: string;
    } = {},
  ) => {
    writeAnswers(jobs, options);
    const outputFile = path.join(dir, "queue-checks-output");
    writeFileSync(outputFile, "");
    const { status, stdout, stderr } = spawnSync(
      process.execPath,
      [queueChecksScript],
      {
        cwd: repo,
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: `${bin}${path.delimiter}${process.env.PATH}`,
          GITHUB_OUTPUT: outputFile,
          GITHUB_REPOSITORY: "owner/name",
          GITHUB_EVENT_NAME: "push",
          GITHUB_REF:
            options.ref ?? "refs/heads/gh-readonly-queue/main/pr-7-abc",
          GITHUB_RUN_ATTEMPT: options.attempt ?? "1",
        },
      },
    );
    assert.equal(status, 0, stderr);
    const lines = stdout.trimEnd().split("\n").filter(Boolean);
    assert.equal(lines.length, 1, `expected one output line, got: ${stdout}`);
    const output = readFileSync(outputFile, "utf8");
    return { reused: output === "passed=true\n", output, line: lines[0]! };
  };
  return { commit, git, head, merge, passedRun, plan, reuse, tested };
}

test("a queue entry runs no tests when main gained nothing", (t) => {
  const x = setup(t);
  x.merge("feature");
  assert.equal(x.plan({ 1: x.passedRun(x.tested) }), "[]");
});

test("a queue entry runs only the tests that the gain of main can reach", (t) => {
  const x = setup(t);
  x.commit({ "client/src/gain.ts": "export const value = 3;" });
  x.merge("feature");
  const expected = '["client/src/gain.test.ts"]';
  assert.equal(x.plan({ 1: x.passedRun(x.tested) }), expected);
  // The ready run reused the checks of its draft run.
  assert.equal(
    x.plan({ 1: x.passedRun(x.tested), 2: x.passedRun(x.tested, "skipped") }),
    expected,
  );
});

test("a queue entry runs all tests without proof of the passed merge", (t) => {
  const x = setup(t);
  x.commit({ "client/src/gain.ts": "export const value = 3;" });
  x.merge("feature");
  const failed = { jobs: [{ name: "CI passed", conclusion: "failure" }] };
  assert.equal(x.plan({}), "");
  // An older pass does not count after a newer failure.
  assert.equal(x.plan({ 1: x.passedRun(x.tested), 2: failed }), "");
  // A failed or reduced run cannot name the commit for a newer pass.
  const partial = x.passedRun(x.tested);
  partial.jobs.find((job) => job.name === "CI passed")!.name =
    "Draft checks passed";
  const reused = x.passedRun(x.tested, "skipped");
  assert.equal(x.plan({ 1: partial, 2: reused }), "");
  // Another pull request can have the same head.
  assert.equal(x.plan({ 1: x.passedRun(x.tested) }, [1]), "");
  // The named commit must merge this head.
  assert.equal(x.plan({ 1: x.passedRun(x.head) }), "");
});

test("a queue entry reuses Checks and Lint when parents and tree match", (t) => {
  const x = setup(t);
  x.merge("feature");

  const direct = x.reuse({ 1: x.passedRun(x.tested) });
  assert.equal(direct.reused, true);
  assert.match(direct.line, new RegExp(`Reusing.*${x.tested}`));

  // Ready run reused Checks and Lint from Draft CI on the same merge commit.
  const viaDraft = x.reuse({
    1: x.passedRun(x.tested),
    2: x.passedRun(x.tested, "skipped"),
  });
  assert.equal(viaDraft.reused, true);
  assert.match(viaDraft.line, new RegExp(`Reusing.*${x.tested}`));
});

test("a queue entry runs Checks and Lint when main moved, even with the same tree", (t) => {
  const x = setup(t);
  const originalMain = x.git("rev-parse", "main");
  x.commit({ "client/src/gain.ts": "export const value = 3;" });
  x.merge("feature");

  const moved = x.reuse({ 1: x.passedRun(x.tested) });
  assert.equal(moved.reused, false);
  assert.equal(moved.output, "");
  assert.match(moved.line, /base commit changed/i);

  // Add a commit and its revert on main so the merged tree equals tested's tree
  // while the first parent differs.
  x.git("reset", "--hard", originalMain);
  x.commit({ "client/src/gain.ts": "export const value = 99;" });
  x.commit({ "client/src/gain.ts": "export const value = 1;" });
  const queueCommit = x.merge("feature");
  assert.equal(
    x.git("rev-parse", `${queueCommit}^{tree}`),
    x.git("rev-parse", `${x.tested}^{tree}`),
  );
  assert.notEqual(
    x.git("rev-parse", `${queueCommit}^1`),
    x.git("rev-parse", `${x.tested}^1`),
  );

  const reverted = x.reuse({ 1: x.passedRun(x.tested) });
  assert.equal(reverted.reused, false);
  assert.equal(reverted.output, "");
  assert.match(reverted.line, /base commit changed/i);
});

test("a queue entry runs Checks and Lint when the merge tree differs for the same parents", (t) => {
  const x = setup(t);
  const base = x.git("rev-parse", "main");
  const otherTree = x.git("rev-parse", `${base}^{tree}`);
  const alteredMerge = x.git(
    "commit-tree",
    otherTree,
    "-p",
    base,
    "-p",
    x.head,
    "-m",
    "altered merge",
  );
  x.git("reset", "--hard", alteredMerge);
  assert.equal(
    x.git("rev-parse", "HEAD^1"),
    x.git("rev-parse", `${x.tested}^1`),
  );
  assert.equal(
    x.git("rev-parse", "HEAD^2"),
    x.git("rev-parse", `${x.tested}^2`),
  );
  assert.notEqual(
    x.git("rev-parse", "HEAD^{tree}"),
    x.git("rev-parse", `${x.tested}^{tree}`),
  );

  const result = x.reuse({ 1: x.passedRun(x.tested) });
  assert.equal(result.reused, false);
  assert.equal(result.output, "");
  assert.match(result.line, /tree differs/i);
});

test("a queue entry runs Checks and Lint without complete proof from the same run", (t) => {
  const x = setup(t);
  x.merge("feature");

  const missingLint = x.passedRun(x.tested);
  missingLint.jobs = missingLint.jobs.filter(
    (job) => job.name !== "Lint (ci-workspace)",
  );
  assert.equal(x.reuse({ 1: missingLint }).reused, false);

  const failedLint = x.passedRun(x.tested);
  failedLint.jobs[1]!.conclusion = "failure";
  assert.equal(x.reuse({ 1: failedLint }).reused, false);

  assert.equal(
    x.reuse({ 1: x.passedRun(x.tested, "success", "success", x.head) }).reused,
    false,
  );

  // Checks and Lint split across two different runs.
  const onlyLint = x.passedRun(x.tested);
  onlyLint.jobs[0]!.conclusion = "skipped";
  assert.equal(x.reuse({ 1: missingLint, 2: onlyLint }).reused, false);

  // Proof from another PR number or another head SHA.
  assert.equal(
    x.reuse({ 1: x.passedRun(x.tested) }, { otherPull: [1] }).reused,
    false,
  );
  assert.equal(
    x.reuse({ 1: x.passedRun(x.tested) }, { wrongHead: [1] }).reused,
    false,
  );

  // Newer failed run blocks older pass.
  const failed = {
    jobs: [{ name: "CI passed", conclusion: "failure", steps: [] }],
  };
  assert.equal(x.reuse({ 1: x.passedRun(x.tested), 2: failed }).reused, false);

  // Also when a newer ready run passed by reusing the checks of its draft.
  const behindReady = {
    1: x.passedRun(x.tested),
    2: failed,
    3: x.passedRun(x.tested, "skipped"),
  };
  assert.equal(x.reuse(behindReady).reused, false);
  assert.equal(x.plan(behindReady), "");

  // API error or missing commit fails open safely without failing the step.
  const apiFail = x.reuse({}, { apiError: true });
  assert.equal(apiFail.reused, false);
  assert.equal(apiFail.line, "Running Checks and Lint: lookup failed.");
  const missingCommit = x.reuse({ 1: x.passedRun("0".repeat(40)) });
  assert.equal(missingCommit.reused, false);
  assert.match(missingCommit.line, /lookup failed/i);

  // Reruns and non-queue pushes never reuse.
  assert.equal(
    x.reuse({ 1: x.passedRun(x.tested) }, { attempt: "2" }).reused,
    false,
  );
  assert.equal(
    x.reuse({ 1: x.passedRun(x.tested) }, { ref: "refs/heads/main" }).reused,
    false,
  );
});
