import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

// Each case runs the lint commands of package.json with the real rules, in a
// small project. The files of this repository do not decide the result.
const repository = fileURLToPath(new URL("..", import.meta.url));
const COPIED = [
  "lint",
  "scripts/checks",
  "scripts/dev-slot.ts",
  "scripts/dev-slot-load.ts",
  "scripts/dev-slot-ripsaw.ts",
  "scripts/dev-slot-watch.ts",
  ".oxlintrc.json",
];
// `pnpm run lint` names these folders, and oxlint stops when one is missing.
const LINTED = ["server", "client", "common", "testing", ".agents/hooks"];

const LIST = "client/src/features/notes/ui/notes-list.tsx";
const CHANGES = "common/src/features/notes/utils/note-changes.ts";
const CLEAN = {
  [LIST]:
    "export function noteTitles(titles: Record<string, string>) {\n  return Object.values(titles);\n}\n",
  [CHANGES]: "export const noteChanges = 1;\n",
};
// The level of both rules in `.oxlintrc.json` is "warn".
const WARNINGS = [
  {
    file: LIST,
    text: "export function noteTitles(titlesById: Record<string, string>) {\n  return Object.values(titlesById);\n}\n",
    rule: "architecture(cache-map-reads)",
  },
  {
    file: CHANGES,
    text: "export const apiWriteEvents = 1;\n",
    rule: "architecture(removed-names)",
  },
];

function project(t: TestContext) {
  const root = realpathSync(
    mkdtempSync(path.join(os.tmpdir(), "lint-commands-")),
  );
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const write = (file: string, text: string) => {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), text);
  };
  for (const entry of COPIED) {
    cpSync(path.join(repository, entry), path.join(root, entry), {
      recursive: true,
    });
  }
  // The list names files of this repository, and each one must exist.
  write("scripts/checks/raw-dialog-exceptions.json", "{}");
  for (const folder of LINTED) {
    mkdirSync(path.join(root, folder), { recursive: true });
  }
  symlinkSync(
    path.join(repository, "node_modules"),
    path.join(root, "node_modules"),
  );
  const { scripts } = JSON.parse(
    readFileSync(path.join(repository, "package.json"), "utf8"),
  ) as { scripts: Record<string, string> };
  // The project uses the installed packages of this checkout through a link.
  // Without the setting, pnpm sees a package that needs no dependencies and
  // removes the installed ones through the link.
  write("pnpm-workspace.yaml", "verifyDepsBeforeRun: false\n");
  write(
    "package.json",
    JSON.stringify({
      name: "fixture",
      private: true,
      type: "module",
      scripts: Object.fromEntries(
        ["lint", "lint:files", "check:ui"].map((name) => [name, scripts[name]]),
      ),
    }),
  );
  // The rules that need types read a file only through a tsconfig.
  write("tsconfig.json", "{}");
  write(".gitignore", "node_modules\nchecks\n");
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: root, stdio: "pipe" });
  git("init", "--quiet");
  git("config", "user.name", "Test");
  git("config", "user.email", "test@example.com");
  git("add", "--all");
  git("commit", "--quiet", "--no-verify", "-m", "Base");
  for (const [file, text] of Object.entries(CLEAN)) {
    write(file, text);
  }

  // Stands in for Ripsaw. Jobs wait while the file `hold` exists.
  const hold = path.join(root, "hold");
  write(
    "checks/bin/ripsaw",
    `#!/bin/sh
while [ "$1" != -- ]; do
  if [ "$1" = -t ]; then limit=\${2%s}; fi
  shift
done
shift
while [ -e "$RIPSAW_HOLD" ]; do sleep 0.05; done
if [ "$limit" -lt 60 ]; then (sleep "$limit"; kill -TERM $$) & fi
RIPSAW_ACTIVE=1 exec "$@"
`,
  );
  chmodSync(path.join(root, "checks/bin/ripsaw"), 0o755);
  // The tests are part of a job. The commands of the project are not.
  const {
    DEV_SLOT_PAUSE_FILE,
    GITHUB_EVENT_PATH,
    MEMEX_SHARED_CHECK_RUN,
    RIPSAW_ACTIVE,
    ...inherited
  } = process.env;
  const env = {
    ...inherited,
    CI: "",
    DEV_SLOT_BYPASS: "",
    MEMEX_FULL_CHECK_CONFIRMED: "1",
    MEMEX_PUBLISH_BASE: "HEAD",
    MEMEX_SHARED_CHECK_ROOT: path.join(root, "checks/runs"),
    PATH: path.join(root, "checks/bin") + path.delimiter + process.env.PATH,
    RIPSAW_HOLD: hold,
  };
  const run = (...args: string[]) =>
    new Promise<{ status: number | null; output: string }>(
      (resolve, reject) => {
        const child = spawn("pnpm", ["run", ...args], { cwd: root, env });
        let output = "";
        child.stdout.on("data", (chunk) => (output += chunk));
        child.stderr.on("data", (chunk) => (output += chunk));
        child.once("error", reject);
        child.once("close", (status) => resolve({ status, output }));
      },
    );
  /** Lets jobs wait until the returned function ends that. */
  const holdJobs = () => {
    writeFileSync(hold, "");
    return () => rmSync(hold);
  };
  return { root, env, write, run, git, holdJobs };
}

test("the draft workflow rejects a committed UI violation on a clean merge", (t) => {
  const { root, git, write, env } = project(t);
  git("branch", "base");
  git("switch", "-qc", "draft");
  write(LIST, 'export const Card = () => <div className="bg-[#ffeeaa]"/>;\n');
  git("add", LIST, CHANGES);
  git("commit", "-qm", "Add an arbitrary background color");
  git("switch", "-q", "base");
  git("merge", "--no-ff", "--no-edit", "draft");
  assert.equal(git("status", "--porcelain").length, 0);
  const workflow = readFileSync(
    path.join(repository, ".github/workflows/effect-check.yml"),
    "utf8",
  );
  assert.match(workflow, /^ +run: pnpm run check:ui$/m);
  const event: NodeJS.ProcessEnv = {
    ...env,
    GITHUB_EVENT_PATH: path.join(root, "checks/event.json"),
  };
  delete event.MEMEX_PUBLISH_BASE;
  write(
    "checks/event.json",
    JSON.stringify({
      pull_request: {
        base: { sha: git("rev-parse", "HEAD^1").toString().trim() },
      },
    }),
  );
  const result = spawnSync("pnpm", ["run", "check:ui"], {
    cwd: root,
    env: event,
    encoding: "utf8",
  });
  assert.equal(result.status, 1, result.stderr);
  assert.ok(result.stderr.includes(LIST), result.stderr);
  assert.match(result.stdout, /[1-9]\d* findings/);
});

test("UI lint checks committed changes when GitHub creates a merge queue branch", (t) => {
  const { root, git, write, env } = project(t);
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  git("add", LIST, CHANGES);
  git("commit", "--quiet", "--no-verify", "-m", "Queue the UI changes");
  write(
    "push.json",
    JSON.stringify({
      ref: "refs/heads/gh-readonly-queue/main/pr-677-615077036e5b526a8e16df7c795a95f569474b0e",
      before: "0".repeat(40),
    }),
  );
  const event: NodeJS.ProcessEnv = {
    ...env,
    GITHUB_EVENT_NAME: "push",
    GITHUB_EVENT_PATH: path.join(root, "push.json"),
  };
  delete event.MEMEX_PUBLISH_BASE;
  const result = spawnSync("pnpm", ["run", "check:ui"], {
    cwd: root,
    env: event,
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /UI design · 2 changed files · 0 findings/);
});

const COMMANDS = [["lint"], ["lint:files", LIST, CHANGES]];

for (const command of COMMANDS) {
  test(`${command[0]} passes clean files and runs the UI check`, async (t) => {
    const result = await project(t).run(...command);

    assert.equal(result.status, 0, result.output);
    assert.match(result.output, /UI design · 2 changed files · 0 findings/);
  });

  for (const { file, text, rule } of WARNINGS) {
    test(`${command[0]} fails on a warning of ${rule}`, async (t) => {
      const fixture = project(t);
      fixture.write(file, text);
      const result = await fixture.run(...command);

      assert.equal(result.status, 1, result.output);
      assert.ok(result.output.includes(rule), result.output);
    });
  }
}

async function waitForRequests(root: string, name: string, count: number) {
  const requests = path.join(root, "checks/runs", name, "requests");
  const waiting = () =>
    existsSync(requests)
      ? readdirSync(requests).filter((file) => file.endsWith(".json")).length
      : 0;
  const deadline = Date.now() + 30_000;
  while (waiting() < count && Date.now() < deadline) {
    await sleep(50);
  }
  return waiting();
}

test("callers in one shared run fail only on their own warnings", async (t) => {
  const fixture = project(t);
  const [warning] = WARNINGS;
  assert.ok(warning);
  fixture.write(warning.file, warning.text);
  const startJobs = fixture.holdJobs();
  const both = Promise.all([
    fixture.run("lint:files", LIST),
    fixture.run("lint:files", CHANGES),
  ]);
  const queued = await waitForRequests(fixture.root, "lint-files", 2);
  startJobs();
  const [failed, passed] = await both;

  assert.equal(queued, 2);
  assert.match(failed.output, /for 2 request\(s\)/);
  assert.equal(failed.status, 1, failed.output);
  assert.equal(passed.status, 0, passed.output);
  assert.ok(!passed.output.includes(warning.rule), passed.output);
});

function isAlive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

test("a caller gets a result when its file is deleted while it waits", async (t) => {
  const fixture = project(t);
  const { root, write, run, holdJobs } = fixture;
  const extra = "client/src/features/notes/ui/old-list.tsx";
  write(extra, CLEAN[LIST]);
  const startJobs = holdJobs();
  const result = run("lint:files", LIST, extra);
  assert.equal(await waitForRequests(root, "lint-files", 1), 1);
  const runs = path.join(root, "checks/runs/lint-files/runs");
  const workers = () =>
    (existsSync(runs) ? readdirSync(runs) : [])
      .map((id) => path.join(runs, id, "worker.json"))
      .filter((file) => existsSync(file))
      .map((file) => JSON.parse(readFileSync(file, "utf8")).pid as number);
  assert.ok(await until(() => workers().length === 1));
  const [firstWorker] = workers();
  assert.ok(firstWorker);
  // The process that takes its place starts without the file.
  rmSync(path.join(root, extra));
  process.kill(firstWorker, "SIGTERM");
  assert.ok(await until(() => workers().some((pid) => pid !== firstWorker)));
  startJobs();
  const status = await Promise.race([
    result.then((ended) => ended.status),
    sleep(30_000, "still waiting", { ref: false }),
  ]);

  assert.equal(status, 0);
});

async function until(done: () => boolean) {
  const deadline = Date.now() + 10_000;
  while (!done() && Date.now() < deadline) {
    await sleep(50);
  }
  return done();
}

test("a stopped run also stops the process that its command waits for", async (t) => {
  const { root, env, write } = project(t);
  // The lint runner waits for oxlint in the same blocking way.
  write(
    "wait.mjs",
    'import { spawnSync } from "node:child_process";\nspawnSync(process.execPath, ["child.mjs"]);\n',
  );
  write(
    "child.mjs",
    'import { renameSync, writeFileSync } from "node:fs";\nwriteFileSync("pid.tmp", String(process.pid));\nrenameSync("pid.tmp", "pid");\nsetTimeout(() => {}, 60_000);\n',
  );
  const caller = spawn(
    process.execPath,
    [
      "scripts/checks/run-shared-check.mjs",
      "--no-confirm",
      "stop",
      process.execPath,
      "wait.mjs",
    ],
    { cwd: root, env, stdio: "ignore" },
  );
  const closed = once(caller, "close");
  const pidFile = path.join(root, "pid");
  const started = await until(() => existsSync(pidFile));
  // The caller leaves first, or it starts a new run for itself.
  caller.kill("SIGTERM");
  await closed;
  assert.ok(started);
  const child = Number(readFileSync(pidFile, "utf8"));
  t.after(() => {
    if (isAlive(child)) {
      process.kill(child, "SIGKILL");
    }
  });
  const runs = path.join(root, "checks/runs/stop/runs");
  const [run] = readdirSync(runs);
  assert.ok(run);
  const worker = JSON.parse(
    readFileSync(path.join(runs, run, "worker.json"), "utf8"),
  ) as { pid: number };
  assert.ok(isAlive(child));
  process.kill(worker.pid, "SIGTERM");

  assert.ok(await until(() => !isAlive(child)));
});

for (const [kind, limit, options, files] of [
  ["check over the time limit", "DEV_SLOT_MAX_MINUTES", [], []],
  ["check that stalls", "DEV_SLOT_STALL_MINUTES", [], []],
  [
    "merged lint over the time limit",
    "DEV_SLOT_MAX_MINUTES",
    ["--merge-lint-files"],
    ["--", "hang.mjs"],
  ],
] as const) {
  test(`a ${kind} stops, and it does not start again`, async (t) => {
    const { root, env, write } = project(t);
    // The report has no warning, so only the stop can fail the lint.
    write(
      "hang.mjs",
      `console.log('{ "diagnostics": [] }');\nsetTimeout(() => {}, 60_000);\n`,
    );
    const caller = spawn(
      process.execPath,
      [
        "scripts/checks/run-shared-check.mjs",
        "--no-confirm",
        ...options,
        "hang",
        process.execPath,
        "hang.mjs",
        ...files,
      ],
      { cwd: root, env: { ...env, [limit]: "0.02" } },
    );
    let output = "";
    caller.stderr.on("data", (chunk) => (output += chunk));
    const [status] = await once(caller, "close");

    assert.equal(status, 124, output);
    assert.match(
      output,
      /"hang" stopped, because it stalled or reached its time limit/,
    );
    const runs = path.join(root, "checks/runs/hang/runs");
    assert.equal(readdirSync(runs).length, 1);
  });
}

test("a full check that a person starts as a Ripsaw job needs a confirmation", (t) => {
  const { root, env } = project(t);
  const start = (more: Record<string, string>) =>
    spawnSync(
      process.execPath,
      ["scripts/checks/run-shared-check.mjs", "full", "echo", "checked"],
      {
        cwd: root,
        env: {
          ...env,
          MEMEX_FULL_CHECK_CONFIRMED: "",
          RIPSAW_ACTIVE: "1",
          ...more,
        },
        encoding: "utf8",
      },
    );
  const asked = start({});
  const confirmed = start({ MEMEX_FULL_CHECK_CONFIRMED: "1" });

  assert.equal(asked.status, 2, asked.stderr);
  assert.match(asked.stderr, /STOP: you are about to run/);
  assert.equal(confirmed.status, 0, confirmed.stderr);
  assert.equal(confirmed.stdout, "checked\n");
  // It never joins a shared run, because that one can wait for this job to end.
  assert.equal(existsSync(path.join(root, "checks/runs")), false);
});

test("a caller never gets a run with the environment of another caller", async (t) => {
  const { root, env, write, holdJobs } = project(t);
  write("mode.mjs", "console.log(`mode ${process.env.MODE}`);\n");
  const startJobs = holdJobs();
  const start = (mode: string) =>
    spawn(
      process.execPath,
      [
        "scripts/checks/run-shared-check.mjs",
        "--no-confirm",
        "mode",
        process.execPath,
        "mode.mjs",
      ],
      { cwd: root, env: { ...env, MODE: mode } },
    );
  // The first caller starts the process that waits for Ripsaw, and leaves.
  const first = start("first");
  const firstClosed = once(first, "close");
  const current = path.join(root, "checks/runs/mode/current.json");
  assert.ok(await until(() => existsSync(current)));
  const second = start("second");
  let output = "";
  second.stdout.on("data", (chunk) => (output += chunk));
  const secondClosed = once(second, "close");
  assert.equal(await waitForRequests(root, "mode", 2), 2);
  first.kill("SIGTERM");
  await firstClosed;
  startJobs();
  await secondClosed;

  assert.match(output, /mode second/);
  assert.doesNotMatch(output, /mode first/);
});

test("failed starts stay bounded when another caller replaces the current run", (t) => {
  const { root, env, write } = project(t);
  write(
    "fail-worker.mjs",
    `
    import { writeFileSync } from "node:fs";
    if (process.argv[2] === "--worker") {
      // Simulate another dispatch before the caller checks its worker again.
      writeFileSync("checks/runs/broken/current.json", JSON.stringify({ runId: "other" }));
      process.stderr.write("scheduler unavailable");
      process.exit(37);
    }
  `,
  );
  // A dead dispatch with different inputs does not use either attempt.
  const dir = path.join(root, "checks/runs/broken");
  write(
    "checks/runs/broken/current.json",
    JSON.stringify({
      runId: "other",
    }),
  );
  write(
    "checks/runs/broken/runs/other/result.json",
    JSON.stringify({ died: true }),
  );
  const result = spawnSync(
    process.execPath,
    [
      "scripts/checks/run-shared-check.mjs",
      "--no-confirm",
      "broken",
      process.execPath,
      "-v",
    ],
    {
      cwd: root,
      env: { ...env, NODE_OPTIONS: "--import=./fail-worker.mjs" },
      encoding: "utf8",
      timeout: 15000,
    },
  );
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /failed to start twice/);
  const runs = readdirSync(path.join(dir, "runs")).filter(
    (id) => id !== "other",
  );
  assert.equal(runs.length, 2);
  assert.deepEqual(readdirSync(path.join(dir, "requests")), []);
  for (const id of runs) {
    assert.match(
      readFileSync(path.join(dir, "runs", id, "startup.log"), "utf8"),
      /scheduler unavailable/,
    );
  }
});
