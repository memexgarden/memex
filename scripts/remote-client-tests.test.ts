import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { planAffectedChecks } from "./checks/check-affected.mjs";
import {
  REMOTE_TEST_LIMIT,
  remoteRunMessage,
  UNAVAILABLE,
  WORKFLOW,
} from "./checks/remote-client-tests.mjs";
import { isSelectedShard } from "./ci/selected-tests.mjs";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const REMOTE = "scripts/checks/remote-client-tests.mjs";
const REAL_GIT = execFileSync("sh", ["-c", "command -v git"], {
  encoding: "utf8",
}).trim();

function setup(t: TestContext) {
  const directory = realpathSync(mkdtempSync(path.join(tmpdir(), "remote-")));
  const active = path.join(directory, "active");
  const root = path.join(directory, "work");
  const origin = path.join(directory, "origin.git");
  const bin = path.join(directory, "bin");
  mkdirSync(active);
  mkdirSync(root);
  mkdirSync(bin);
  const eventually = async (check: () => boolean, message: string) => {
    for (let i = 0; i < 200 && !check(); i++) await sleep(25);
    assert.ok(check(), message);
  };
  t.after(async () => {
    await eventually(
      () => readdirSync(active).length === 0,
      "detached cleanup processes finish before teardown",
    );
    rmSync(directory, { recursive: true, force: true });
  });
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  const write = (file: string, text: string) => {
    const target = path.join(root, file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, text);
  };
  execFileSync("git", ["init", "-q", "--bare", origin]);
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Test");
  git("config", "user.email", "test@example.com");
  git("config", "commit.gpgsign", "false");
  git("remote", "add", "origin", "https://github.com/acme/app.git");
  git("config", `url.${origin}.insteadOf`, "https://github.com/acme/app.git");
  for (const file of [
    WORKFLOW,
    REMOTE,
    "scripts/github-repository.ts",
    "scripts/check-staged-secrets.ts",
    "scripts/checks/check-secrets.ts",
    "scripts/checks/publication-base.ts",
  ]) {
    write(file, readFileSync(path.join(repoRoot, file), "utf8"));
  }
  write("package.json", '{"private":true,"type":"module"}\n');
  write("scripts/ci-inputs.project.json", "{}\n");
  write("scripts/pr-ready.ts", 'console.log(process.env.MODE ?? "remote");\n');
  git("add", ".");
  git("commit", "-qm", "base");
  const base = git("rev-parse", "HEAD");
  git("update-ref", "refs/remotes/origin/main", base);
  git("switch", "-qc", "feature/test");

  const calls = path.join(directory, "calls");
  writeFileSync(calls, "");
  writeFileSync(`${calls}.git`, "");
  // Tracks detached git cleanup so tests can wait for completion before rmSync.
  writeFileSync(
    path.join(bin, "git"),
    `#!/bin/sh
marker="${active}/git-$$"
: > "$marker"
trap 'rm -f "$marker"' EXIT
"${REAL_GIT}" "$@"
status=$?
echo "$*" >> "${calls}.git"
exit $status
`,
  );
  chmodSync(path.join(bin, "git"), 0o755);
  // Answers like GitHub, and notes the pushed branch while the run exists.
  writeFileSync(
    path.join(bin, "gh"),
    `#!/bin/sh
marker="${active}/gh-$$"
: > "$marker"
trap 'rm -f "$marker"' EXIT
echo "$*" >> "${calls}"
case "$*" in
  *"actions/runs?head_sha="*)
    git --git-dir="${origin}" for-each-ref --format='%(refname) %(objectname)' refs/heads > "${calls}.refs"
    [ -n "$NO_RUN" ] && { echo '{"workflow_runs":[]}'; exit 0; }
    echo '{"workflow_runs":[{"id":5,"path":".github/workflows/affected-tests.yml","html_url":"https://github.test/runs/5"}]}';;
  *"/runs/5/jobs"*) echo "{\\"jobs\\":[{\\"id\\":9,\\"name\\":\\"Tests\\",\\"html_url\\":\\"u\\",\\"steps\\":[{\\"name\\":\\"$FAILED_STEP\\",\\"conclusion\\":\\"failure\\"}]}]}";;
  *"/jobs/9/logs"*) [ -n "$NO_LOG" ] && exit 1; printf '2026-01-01T00:00:00Z noise\\n2026-01-01T00:00:01Z Failed Tests 1\\n2026-01-01T00:00:02Z broken title\\n';;
  *"/runs/5/cancel"*) ;;
  *"/runs/5"*)
    [ -n "$REPLACE_WITH" ] && git --git-dir="${origin}" for-each-ref --format='%(refname)' refs/heads | while read -r ref; do git --git-dir="${origin}" update-ref "$ref" "$REPLACE_WITH"; done
    echo "{\\"status\\":\\"\${RUN_STATUS:-completed}\\",\\"conclusion\\":\\"\${CONCLUSION:-success}\\"}";;
  *) echo '{"full_name":"acme/app"}';;
esac
`,
  );
  chmodSync(path.join(bin, "gh"), 0o755);
  const env = (extra: Record<string, string> = {}) => ({
    ...process.env,
    MEMEX_LOCAL_CHECKS: "",
    PATH: `${bin}${path.delimiter}${process.env.PATH}`,
    MEMEX_REMOTE_TESTS_POLL_MS: "20",
    ...extra,
  });
  const args = [REMOTE, "--base", base, "client/a.test.ts", "client/b.test.ts"];
  const remoteBranches = () =>
    execFileSync("git", ["--git-dir", origin, "for-each-ref", "refs/heads"], {
      encoding: "utf8",
    }).trim();
  const commitSecret = () => {
    // In two parts, so the check does not find it in this file.
    write("client/key.ts", `// ghp_${"a1B2c3D4e5".repeat(4).slice(0, 36)}\n`);
    git("add", ".");
    git("commit", "-qm", "key");
  };
  return {
    root,
    commitSecret,
    bin,
    origin,
    git,
    write,
    base,
    env,
    args,
    remoteBranches,
    eventually,
    calls: () => readFileSync(calls, "utf8"),
    gitCalls: () => readFileSync(`${calls}.git`, "utf8"),
    refsDuringRun: () => readFileSync(`${calls}.refs`, "utf8").trim(),
    run: (extra?: Record<string, string>) =>
      spawnSync(process.execPath, args, {
        cwd: root,
        encoding: "utf8",
        env: env(extra),
      }),
  };
}

test("a run sends the files of HEAD on a temporary branch, and leaves the own branch alone", async (t) => {
  const x = setup(t);
  x.write("client/a.ts", "export {};\n");
  x.git("add", ".");
  x.git("commit", "-qm", "secret plans");
  const head = x.git("rev-parse", "HEAD");
  const result = x.run();
  assert.equal(result.status, 0, result.stdout + result.stderr);

  const [ref, commit] = x.refsDuringRun().split(" ");
  assert.match(ref!, /^refs\/heads\/affected-tests\/[0-9a-f]{16}$/);
  const show = (format: string) =>
    execFileSync("git", ["log", "-1", `--format=${format}`, commit!], {
      cwd: x.origin,
      encoding: "utf8",
    }).trim();
  assert.equal(show("%T"), x.git("rev-parse", "HEAD^{tree}"));
  assert.equal(show("%P"), x.base);
  assert.deepEqual(JSON.parse(show("%B")), {
    shards: ["1/1"],
    tests: ["client/a.test.ts", "client/b.test.ts"],
  });

  await x.eventually(() => x.remoteBranches() === "", "the branch is deleted");
  assert.equal(x.git("rev-parse", "HEAD"), head);
  assert.equal(x.git("status", "--porcelain"), "");
  assert.doesNotMatch(x.calls(), /cancel/);
});

test("a failed test fails the run and shows its log", async (t) => {
  const x = setup(t);
  const result = x.run({ CONCLUSION: "failure", FAILED_STEP: "Run tests" });
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stderr, /^Failed Tests 1\nbroken title/m);
  assert.doesNotMatch(result.stderr, /noise/);
  await x.eventually(() => x.remoteBranches() === "", "the branch is deleted");

  const unread = x.run({
    CONCLUSION: "failure",
    FAILED_STEP: "Run tests",
    NO_LOG: "1",
  });
  assert.equal(unread.status, 1, unread.stdout + unread.stderr);
  await x.eventually(() => x.remoteBranches() === "", "the branch is deleted");
});

test("trouble on GitHub is no test result", async (t) => {
  const x = setup(t);
  const cases: [Record<string, string>, RegExp][] = [
    [{ CONCLUSION: "failure", FAILED_STEP: "Set up" }, /ended with failure/],
    [{ RUN_STATUS: "queued" }, /no free machine/],
    [{ NO_RUN: "1" }, /did not start/],
  ];
  for (const [extra, message] of cases) {
    const result = x.run(extra);
    assert.equal(result.status, UNAVAILABLE, result.stdout + result.stderr);
    assert.match(result.stderr, message);
    await x.eventually(() => x.remoteBranches() === "", "branch is deleted");
  }
  await x.eventually(() => /cancel/.test(x.calls()), "a waiting run is cut");

  const calls = x.calls();
  const local = x.run({ MODE: "local" });
  assert.equal(local.status, UNAVAILABLE, local.stdout + local.stderr);
  assert.equal(x.calls(), calls);
});

test("a commit with a secret does not go to GitHub", (t) => {
  const x = setup(t);
  x.commitSecret();
  const result = x.run({ SKIP_SECRET_CHECK: "1" });
  assert.equal(result.status, UNAVAILABLE, result.stdout + result.stderr);
  assert.match(result.stderr, /client\/key\.ts:1: a GitHub token/);
  assert.equal(x.calls(), "");
  assert.equal(x.remoteBranches(), "");
});

test("the end of a run keeps the branch of a newer run", async (t) => {
  const x = setup(t);
  // The newer commit arrives while the first run is being watched.
  const result = x.run({ REPLACE_WITH: x.base });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  await x.eventually(
    () => / :refs\/heads\//.test(x.gitCalls()),
    "the cleanup push finished",
  );
  assert.match(x.remoteBranches(), new RegExp(`^${x.base} `));
});

test("a stop cancels the run and deletes the branch", async (t) => {
  const x = setup(t);
  const child = spawn(process.execPath, x.args, {
    cwd: x.root,
    stdio: "ignore",
    env: x.env({
      RUN_STATUS: "in_progress",
      MEMEX_REMOTE_TESTS_POLL_MS: "200",
    }),
  });
  const closed = new Promise((resolve) => child.once("close", resolve));
  await x.eventually(() => /runs\/5$/m.test(x.calls()), "the run is watched");
  child.kill("SIGTERM");
  assert.equal(await closed, 143);
  await x.eventually(() => /runs\/5\/cancel/.test(x.calls()), "run is cut");
  await x.eventually(() => x.remoteBranches() === "", "branch is deleted");
});

test("the shards fit the workflow and the test runner", () => {
  const shardsOf = (count: number): string[] =>
    JSON.parse(
      remoteRunMessage(Array.from({ length: count }, (_, i) => `${i}.test.ts`)),
    ).shards;
  assert.equal(shardsOf(REMOTE_TEST_LIMIT + 1).length, 5);
  assert.equal(shardsOf(400).length, 8);
  for (const shard of [...shardsOf(100), ...shardsOf(400)]) {
    assert.ok(isSelectedShard(`client-${shard}`), shard);
  }
  const workflow = parse(readFileSync(path.join(repoRoot, WORKFLOW), "utf8"));
  assert.deepEqual(workflow.on.push.branches, ["affected-tests/**"]);
  assert.deepEqual(workflow.permissions, { contents: "read" });
  const [checkout] = workflow.jobs.client.steps;
  assert.match(checkout.uses, /^actions\/checkout@[a-f0-9]{40}$/);
  assert.equal(checkout.with["persist-credentials"], false);
  assert.equal(checkout.with["fetch-depth"], 0, "PGlite needs main history");
  assert.ok(
    workflow.jobs.client.steps.some(
      ({ name }: { name?: string }) => name === "Run tests",
    ),
  );
});

/** `leaf` reaches many tests through `middle`, and one test directly. */
function changeWithManyTests(t: TestContext, count: number) {
  const x = setup(t);
  // The planning reads each test config and the sources of the phone app.
  for (const file of [
    "client/vitest.config.ts",
    "server/vitest.config.ts",
    "common/vitest.config.ts",
    "client/touchpoints/mobile/vitest.config.ts",
    "client/touchpoints/mobile/index.js",
    "client/touchpoints/mobile/app/index.ts",
    "client/touchpoints/mobile/src/index.ts",
    "server/services/railway/provider-runtime/vitest.config.ts",
  ]) {
    x.write(file, "export default {};\n");
  }
  x.write("client/src/leaf.ts", "export const a = 1;\n");
  x.write("client/src/middle.ts", 'export { a } from "./leaf";\n');
  x.write("client/src/leaf.test.ts", 'import "./leaf";\n');
  for (let i = 1; i < count; i++) {
    x.write(`client/src/many-${i}.test.ts`, 'import "./middle";\n');
  }
  for (let i = 0; i < 400; i++) {
    x.write(`client/src/other-${i}.test.ts`, "export {};\n");
  }
  x.git("add", ".");
  x.git("commit", "-qm", "tests");
  const base = x.git("rev-parse", "HEAD");
  x.git("update-ref", "refs/remotes/origin/main", base);
  x.write("client/src/leaf.ts", "export const a = 2;\n");
  x.git("commit", "-qam", "change");
  return { x, base };
}

test("small selections run locally unless the host needs GitHub", (t) => {
  for (const count of [REMOTE_TEST_LIMIT, REMOTE_TEST_LIMIT + 1]) {
    const { x, base } = changeWithManyTests(t, count);
    const planOf = (remoteClientTests = false) =>
      planAffectedChecks({
        remoteClientTests,
        root: x.root,
        base,
        head: "HEAD",
        changedFiles: ["client/src/leaf.ts"],
        trackedFiles: x.git("ls-files").split("\n"),
      });
    const plan = planOf();
    const local = plan.heavySteps
      .map(({ name }) => name)
      .filter((name) => name.startsWith("test:client"));
    if (count > REMOTE_TEST_LIMIT) {
      assert.deepEqual(local, []);
      assert.equal(plan.remoteStep?.name, `test:client on GitHub (${count})`);
      assert.equal(plan.remoteStep?.fallback?.name, "test:client (1/81)");

      process.env.MEMEX_LOCAL_CHECKS = "1";
      t.after(() => delete process.env.MEMEX_LOCAL_CHECKS);
      assert.equal(planOf(true).remoteStep, undefined);
      const onlyLocal = planOf();
      assert.equal(onlyLocal.remoteStep, undefined);
      assert.ok(
        onlyLocal.heavySteps.some(
          ({ name }) => name === `test:client (${count})`,
        ),
      );
      delete process.env.MEMEX_LOCAL_CHECKS;
    } else {
      assert.deepEqual(local, [`test:client (${count})`]);
      assert.equal(plan.remoteStep, undefined);
      const remote = planOf(true).remoteStep;
      assert.equal(remote?.testFiles.length, count);
      assert.deepEqual(remote?.fallback?.testFiles, remote?.testFiles);
    }
  }
});

test("a full selection sends its many direct tests to GitHub", (t) => {
  const { x, base } = changeWithManyTests(t, 1);
  const changed = ["client/vitest.config.ts"];
  for (let i = 0; i <= REMOTE_TEST_LIMIT; i++) {
    changed.push(`client/src/other-${i}.test.ts`);
  }
  for (const file of changed) x.write(file, "export default 1;\n");
  x.git("commit", "-qam", "config");
  const plan = planAffectedChecks({
    root: x.root,
    base,
    head: "HEAD",
    changedFiles: changed,
    trackedFiles: x.git("ls-files").split("\n"),
  });
  assert.equal(plan.remoteStep?.name, "test:client on GitHub (81)");
});

test("the affected checks need a passed secret scan for GitHub, and fall back to local tests", async (t) => {
  const { x, base } = changeWithManyTests(t, REMOTE_TEST_LIMIT + 1);
  const stub = (name: string) =>
    `process.exit(process.env.FAIL === "${name}" ? 1 : 0);\n`;
  x.write("scripts/check-effect.ts", stub("effect"));
  x.write("scripts/checks/check-format.ts", stub("format"));
  x.write("scripts/checks/lint.sh", "exit 0\n");
  writeFileSync(
    path.join(x.bin, "pnpm"),
    '#!/bin/sh\ntest -z "$MEMEX_REMOTE_CLIENT_TESTS"\n',
    {
      mode: 0o755,
    },
  );
  x.git("add", ".");
  x.git("commit", "-qm", "stubs");
  const check = async (extra: Record<string, string>, flags = ["--fresh"]) => {
    const result = spawnSync(
      process.execPath,
      [
        path.join(repoRoot, "scripts/checks/check-affected.mjs"),
        "--base",
        base,
        ...flags,
      ],
      {
        cwd: x.root,
        encoding: "utf8",
        env: x.env({ DEV_SLOT_BYPASS: "1", ...extra }),
      },
    );
    await x.eventually(() => x.remoteBranches() === "", "branch is deleted");
    return { status: result.status, output: result.stdout + result.stderr };
  };
  const passed = await check({});
  assert.equal(passed.status, 0, passed.output);
  assert.match(passed.output, /PASS test:client on GitHub \(81\)/);
  assert.doesNotMatch(passed.output, /test:client \(/);

  // The passes on GitHub count for the next commit too.
  x.write("client/src/other-1.test.ts", "export const changed = 1;\n");
  x.git("commit", "-qam", "one more test");
  const next = await check({}, []);
  assert.equal(next.status, 0, next.output);
  assert.match(next.output, /client: 1 of 82 test files run .*81 passed/);
  assert.doesNotMatch(next.output, /on GitHub/);

  x.write("client/src/other-1.test.ts", "export const changed = 2;\n");
  x.git("commit", "-qam", "another test");
  const small = await check({ MEMEX_REMOTE_CLIENT_TESTS: "1" }, []);
  assert.equal(small.status, 0, small.output);
  assert.match(small.output, /PASS test:client on GitHub \(1\)/);

  const failed = await check({
    CONCLUSION: "failure",
    FAILED_STEP: "Run tests",
  });
  assert.equal(failed.status, 1, failed.output);
  assert.match(failed.output, /FAIL test:client on GitHub/);

  const unavailable = await check({ NO_RUN: "1" });
  assert.equal(unavailable.status, 0, unavailable.output);
  assert.match(unavailable.output, /SKIP test:client on GitHub.*did not start/);
  assert.match(unavailable.output, /PASS test:client \(2\/82\)/);

  const calls = x.calls();
  x.commitSecret();
  const unscanned = await check({ SKIP_SECRET_CHECK: "1" });
  assert.equal(unscanned.status, 1, unscanned.output);
  assert.doesNotMatch(unscanned.output, /on GitHub/);
  assert.match(unscanned.output, /PASS test:client \(2\)/);
  assert.equal(x.calls(), calls);
});
