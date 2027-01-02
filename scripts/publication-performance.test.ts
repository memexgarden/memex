import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import test, { type TestContext } from "node:test";
import ts from "typescript";
import { BUNDLE_PATHS } from "./dev/render-benchmark-inputs.mjs";
import {
  formatBenchmarkSummary,
  resolveScheduleBase,
} from "./dev/publication-performance.mjs";

const command = join(import.meta.dirname, "dev/publication-performance.mjs");

function checkout(t: TestContext) {
  const cwd = mkdtempSync(join(tmpdir(), "publication-performance-"));
  t.after(() => rmSync(cwd, { force: true, recursive: true }));
  const file = (name: string) => join(cwd, name);
  const write = (name: string, value: string) =>
    writeFileSync(file(name), value);
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  git("init", "-q");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "Benchmark test");
  git("config", "commit.gpgsign", "false");
  git("config", "core.hooksPath", "/dev/null");
  mkdirSync(file("testing/performance"), { recursive: true });
  write(
    "testing/performance.project.mjs",
    `
    export default {
      automatic: { local: true, hosted: true },
      dataset: "dashboard", journeyVersion: "1", threshold: 0.2,
      metrics: ["commits"], paths: { include: ["client/"], exclude: ["*.md"] },
      probe: { rows: "li", rowKey: "id" }, chromium() {}, start() {}, journey() {}
    };
  `,
  );
  const project = new URL(
    "../testing/performance/project.mjs",
    import.meta.url,
  );
  write(
    "testing/performance/check.mjs",
    `
    import { appendFileSync, mkdirSync, writeFileSync, existsSync } from "node:fs";
    import { inputKey, loadProject } from "${project.href}";
    import { execFileSync } from "node:child_process";
    const key = inputKey(await loadProject());
    appendFileSync("runs", "x");
    if (process.env.FAIL) process.exit(1);
    if (process.env.WAIT_FOR_PEER) {
      process.stdout.write("measuring");
      while (!existsSync("peer-waiting")) await new Promise(resolve => setTimeout(resolve, 50));
    }
    const head = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
    const flags = [{ key: "1280/open/commits", prior: 1, median: 2, percent: 100 }];
    const summary = { "1280/open/commits": { median: 2, min: 1, max: 3 } };
    mkdirSync(".cache/render-benchmark", { recursive: true });
    writeFileSync(".cache/render-benchmark/passed.json", JSON.stringify({
      runner: "local", runId: "test-run", passed: true, key, head, summary, flags
    }));
    process.stdout.write("[render-benchmark] REVIEW " + JSON.stringify(flags[0]) + "\\n");
    process.stdout.write("[render-benchmark] PASS 1 review flags.\\n");
    if (process.env.MOVE_MAIN) execFileSync("git", ["branch", "-f", "main-copy", process.env.MOVE_MAIN]);
    if (process.env.EDIT) appendFileSync("client/page.ts", "// edited");
  `,
  );
  // Stands in for Ripsaw with one place for this job.
  mkdirSync(file("bin"));
  writeFileSync(
    file("bin/ripsaw"),
    `#!/bin/sh
echo "$@" >> jobs
while ! mkdir running 2>/dev/null; do : > peer-waiting; sleep 0.05; done
while [ "$1" != -- ]; do shift; done
shift
RIPSAW_ACTIVE=1 "$@"
code=$?
rmdir running
exit $code
`,
    { mode: 0o755 },
  );
  mkdirSync(file("client"));
  write("client/page.ts", "export {};");
  git("add", ".");
  git("commit", "-qm", "Base");
  const base = git("rev-parse", "HEAD");
  write("client/page.ts", "export const page = 1;");
  git("commit", "-qam", "Change rendering");
  const head = git("rev-parse", "HEAD");
  const options = (mode = "", env: Record<string, string> = {}) => ({
    cwd,
    env: {
      ...process.env,
      CI: "",
      DEV_SLOT_BYPASS: "",
      // The tests are part of a job. The benchmark here is not.
      DEV_SLOT_LIMITED_TASK: "",
      RIPSAW_ACTIVE: "",
      PATH: file("bin") + delimiter + process.env.PATH,
      MEMEX_PUBLISH_BASE: base,
      RENDER_BENCHMARK: mode,
      RENDER_SKIP_REASON: "",
      npm_lifecycle_event: "test",
      ...env,
    },
    timeout: 60000,
  });
  const run = (mode = "", env: Record<string, string> = {}) =>
    spawnSync(process.execPath, [command], {
      ...options(mode, env),
      encoding: "utf8",
    });
  const count = (name = "runs") =>
    existsSync(file(name)) ? readFileSync(file(name), "utf8").length : 0;
  return { file, write, git, head, run, count, options };
}

test("a repeat replays the summary and REVIEW without starting Chrome", (t) => {
  const { run, count, write, file } = checkout(t);
  const first = run();
  assert.equal(first.status, 0, first.stderr);
  write("client/ignored.md", "notes");
  const repeat = run();
  assert.equal(repeat.status, 0, repeat.stderr);
  assert.equal(count(), 1);
  assert.match(
    readFileSync(file("jobs"), "utf8"),
    /^run -j [^ ]+:ci-local-project -t \d+s --max-job 1 -- .*\n$/,
  );
  assert.match(repeat.stdout, /PASS 1 review flags/);
  assert.ok(repeat.stdout.includes(first.stdout.split("\n")[0]!));
  assert.equal(run("fresh").status, 0);
  assert.equal(count(), 2);
});

test("two simultaneous requests measure once and the waiter replays the pass", async (t) => {
  const { options, write, count } = checkout(t);
  const start = (env: Record<string, string>) => {
    const child = spawn(process.execPath, [command], options("", env));
    t.after(() => {
      if (child.exitCode === null) child.kill();
    });
    return { child, done: once(child, "close") };
  };
  const first = start({ WAIT_FOR_PEER: "1" });
  await once(first.child.stdout, "data", {
    signal: AbortSignal.timeout(30000),
  });
  const second = start({});
  assert.equal((await first.done)[0], 0);
  assert.equal((await second.done)[0], 0);
  assert.equal(count(), 1);
});

test("changes to rendering and bundle inputs invalidate the pass", (t) => {
  const { run, count, write, file, git } = checkout(t);
  mkdirSync(file("config"));
  const edits: [string, string][] = [
    ["client/new.ts", "export {};"],
    ["client/page.ts", "export const page = 2;"],
    ["testing/performance.project.baseline.json", "{}"],
    // The bundle reads this file. It is not in the registered paths.
    ["config/release-version.json", '{ "version": "2" }'],
  ];
  assert.equal(run().status, 0);
  for (const [index, [name, text]] of edits.entries()) {
    write(name, text);
    assert.equal(run().status, 0);
    assert.equal(count(), index + 2, name);
  }
  git("add", "config");
  git("commit", "-qm", "Change the version");
  assert.equal(run().status, 0);
  assert.equal(count(), edits.length + 2);
});

test("a commit that changes no input reuses the pass and records the new head", (t) => {
  const { run, count, write, file, git, head } = checkout(t);
  const read = (name: string) =>
    readFileSync(file(`.cache/render-benchmark/${name}`), "utf8");
  // Migrations were renamed like this between two publications of one branch.
  const migrations = "server/database/migrations";
  mkdirSync(file(migrations), { recursive: true });
  write(`${migrations}/20261228120000_grant.sql`, "select 1;");
  git("add", "server");
  git("commit", "-qm", "Add a migration");
  const measuredHead = git("rev-parse", "HEAD");
  const first = run();
  assert.equal(first.status, 0, first.stderr);
  const [passes, evidence] = [read("passes.json"), read("passed.json")];

  git(
    "mv",
    `${migrations}/20261228120000_grant.sql`,
    `${migrations}/20261228130000_grant.sql`,
  );
  git("commit", "-qm", "Rename the migration");
  const renamed = git("rev-parse", "HEAD");
  const repeat = run();
  assert.equal(repeat.status, 0, repeat.stderr);
  assert.equal(count(), 1);
  assert.match(repeat.stdout, /\[render-benchmark\] REVIEW /);
  assert.match(repeat.stdout, /PASS 1 review flags/);
  assert.ok(repeat.stdout.includes(measuredHead));
  assert.ok(repeat.stdout.includes(renamed));
  const record = JSON.parse(read("reused.json"));
  assert.equal(record.head, renamed);
  assert.equal(record.measuredHead, measuredHead);
  assert.equal(record.runId, JSON.parse(evidence).runId);
  // The measurement keeps the commit that it ran on.
  assert.equal(read("passes.json"), passes);
  assert.equal(read("passed.json"), evidence);

  // A merge of main moves the merge base.
  git("switch", "-qc", "other", `${head}~1`);
  mkdirSync(file("server"), { recursive: true });
  write("server/other.sql", "select 2;");
  git("add", "server");
  git("commit", "-qm", "Change of another branch");
  git("switch", "-q", "--detach", renamed);
  git("merge", "-q", "--no-edit", "other");
  const merged = run("", { MEMEX_PUBLISH_BASE: "other" });
  assert.equal(merged.status, 0, merged.stderr);
  assert.equal(count(), 1);
  assert.equal(JSON.parse(read("reused.json")).base, git("rev-parse", "other"));

  // A failure with the same inputs also ends the pass of the other commits.
  assert.notEqual(run("fresh", { FAIL: "yes" }).status, 0);
  assert.equal(existsSync(file(".cache/render-benchmark/reused.json")), false);
  git("switch", "-q", "--detach", measuredHead);
  assert.equal(run().status, 0);
  assert.equal(count(), 3);
});

test("an incomplete pass is measured again", (t) => {
  const { run, count, write, file } = checkout(t);
  const passes = ".cache/render-benchmark/passes.json";
  assert.equal(run().status, 0);
  const [pass] = JSON.parse(readFileSync(file(passes), "utf8"));
  // Earlier versions recorded no `inputs`.
  for (const [index, field] of [
    "inputs",
    "head",
    "runId",
    "flags",
    "summary",
  ].entries()) {
    write(passes, JSON.stringify([{ ...pass, [field]: undefined }]));
    assert.equal(run().status, 0);
    assert.equal(count(), index + 2, field);
  }
});

test("the bundle inputs cover each file that the Vite config loads", () => {
  const root = join(import.meta.dirname, "..");
  const queue = [
    "testing/search-evals/speed/dashboard-render/bundle.mjs",
    "client/touchpoints/web/vite.config.ts",
  ];
  const seen = new Set<string>();
  for (const name of queue) {
    if (seen.has(name)) continue;
    seen.add(name);
    if (!/\.[cm]?[jt]sx?$/.test(name)) continue;
    const { importedFiles } = ts.preProcessFile(
      readFileSync(join(root, name), "utf8"),
      true,
      true,
    );
    for (const { fileName } of importedFiles) {
      if (!fileName.startsWith(".")) continue;
      const target = join(dirname(name), fileName);
      const found = ["", ".ts", ".tsx", ".mts", ".mjs", ".js", "/index.ts"]
        .map((extension) => target + extension)
        .find((path) => existsSync(join(root, path)) && /\.\w+$/.test(path));
      if (found) queue.push(found);
    }
  }
  assert.ok(seen.size > 20, "the imports of the Vite config were not followed");
  const covered = [
    "client/",
    "common/",
    "testing/search-evals/speed/dashboard-render/bundle.mjs",
    ...BUNDLE_PATHS,
  ];
  assert.deepEqual(
    [...seen].filter(
      (name) => !covered.some((path) => name === path || name.startsWith(path)),
    ),
    [],
  );
});

test("skip needs a reason and failures cannot produce or revive a pass", (t) => {
  const { run, count, file } = checkout(t);
  assert.notEqual(run("skip").status, 0);
  assert.match(
    run("skip", { RENDER_SKIP_REASON: "requested" }).stdout,
    /requested/,
  );
  assert.equal(count(), 0);
  assert.equal(existsSync(file("jobs")), false);
  assert.equal(run().status, 0);
  assert.notEqual(run("fresh", { FAIL: "yes" }).status, 0);
  assert.equal(run().status, 0);
  assert.equal(count(), 3);
});

test("a pass cannot describe inputs edited during the run", (t) => {
  const { run, count } = checkout(t);
  const edited = run("", { EDIT: "1" });
  assert.notEqual(edited.status, 0);
  assert.match(edited.stderr, /inputs changed/);
  assert.equal(run().status, 0);
  assert.equal(count(), 2);
});

test("a merge of another branch during the run keeps the pass", (t) => {
  const { run, count, git, head } = checkout(t);
  git("branch", "main-copy", `${head}~1`);
  git("switch", "-q", "--detach", "main-copy");
  git("commit", "-qm", "Merge of another branch", "--allow-empty");
  const merged = git("rev-parse", "HEAD");
  git("switch", "-q", "--detach", head);
  const base = { MEMEX_PUBLISH_BASE: "main-copy" };
  const first = run("", { ...base, MOVE_MAIN: merged });
  assert.equal(first.status, 0, first.stderr);
  assert.equal(git("rev-parse", "main-copy"), merged);
  assert.equal(run("", base).status, 0);
  assert.equal(count(), 1);
});

test("RENDER_BENCHMARK=ci is rejected with a clear error", (t) => {
  const { run, count } = checkout(t);
  const result = run("ci");
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Unsupported RENDER_BENCHMARK="ci"/);
  assert.equal(count(), 0);
});

test("scheduled main benchmark resolves the last successful scheduled run or enters first-run state", (t) => {
  const { file, git } = checkout(t);
  const cwd = file(".");
  const baseCommit = git("rev-parse", "HEAD~1");
  const headCommit = git("rev-parse", "HEAD");

  const fromSchedule = resolveScheduleBase({
    cwd,
    env: { GITHUB_REPOSITORY: "acme/memex" },
    ghApi: () => ({
      workflow_runs: [
        { event: "workflow_dispatch", head_sha: headCommit },
        { event: "schedule", head_sha: baseCommit },
      ],
    }),
  });
  assert.equal(fromSchedule.base, baseCommit);
  assert.equal(fromSchedule.firstRun, false);
  assert.match(fromSchedule.source, /last successful scheduled run/);

  const firstRun = resolveScheduleBase({
    cwd,
    env: { GITHUB_REPOSITORY: "acme/memex" },
    ghApi: () => ({
      workflow_runs: [{ event: "workflow_dispatch", head_sha: headCommit }],
    }),
  });
  assert.equal(firstRun.base, "");
  assert.equal(firstRun.firstRun, true);
  assert.match(firstRun.source, /no earlier successful scheduled run/);

  assert.throws(
    () => resolveScheduleBase({ cwd, env: {} }),
    /GITHUB_REPOSITORY is required/,
  );
  assert.throws(
    () =>
      resolveScheduleBase({
        cwd,
        env: { GITHUB_REPOSITORY: "acme/memex" },
        ghApi: () => {
          throw new Error("API unavailable");
        },
      }),
    /API unavailable/,
  );
});

test("benchmark summary surfaces regressions, supports first-run reporting, and fails when fail-on-review is set", () => {
  const pass = {
    runId: "run-123",
    head: "abcdef1234567890",
    flags: [{ key: "1280/open/commits", prior: 10, median: 15, percent: 50 }],
    summary: {
      "1280/open/commits": { median: 15, min: 14, max: 16 },
    },
  };
  const alerting = formatBenchmarkSummary({
    pass,
    base: "1111111111111111",
    failOnReview: true,
  });
  assert.equal(alerting.failed, true);
  assert.match(alerting.markdown, /REGRESSION DETECTED/);
  assert.match(alerting.markdown, /1280\/open\/commits.*10.*15.*\+50%/);

  const nonBlocking = formatBenchmarkSummary({
    pass,
    base: "1111111111111111",
    failOnReview: false,
  });
  assert.equal(nonBlocking.failed, false);

  const clean = formatBenchmarkSummary({
    pass: { ...pass, flags: [] },
    base: "1111111111111111",
    failOnReview: true,
  });
  assert.equal(clean.failed, false);
  assert.match(clean.markdown, /PASS \(0 regressions\)/);

  const firstRun = formatBenchmarkSummary({
    pass,
    firstRun: true,
    failOnReview: true,
  });
  assert.equal(firstRun.failed, false);
  assert.match(firstRun.markdown, /FIRST RUN \(no comparison\)/);
  assert.match(
    firstRun.markdown,
    /No earlier successful scheduled run on `main`/,
  );
  assert.match(firstRun.markdown, /1280\/open\/commits.*15\.0/);
  assert.doesNotMatch(firstRun.markdown, /REGRESSION DETECTED|Baseline ref/);

  const skipped = formatBenchmarkSummary({
    pass: null,
    base: "1111111111111111",
    skipped: true,
    failOnReview: true,
  });
  assert.equal(skipped.failed, false);
  assert.match(skipped.markdown, /Skipped: no rendering input changed/);
});

test("daily rendering-benchmark workflow runs on main only, alerts on regressions, and blocks nothing", () => {
  const workflow = readFileSync(
    new URL("../.github/workflows/rendering-benchmark.yml", import.meta.url),
    "utf8",
  );
  const action = readFileSync(
    new URL(
      "../.github/actions/rendering-benchmark/action.yml",
      import.meta.url,
    ),
    "utf8",
  );
  const triggers = workflow.split("\non:\n")[1]?.split("\n\n")[0] ?? "";
  assert.match(triggers, /schedule:\n\s+- cron:/);
  assert.match(triggers, /workflow_dispatch:/);
  assert.doesNotMatch(triggers, /pull_request|merge_group/);
  assert.match(workflow, /github\.ref == 'refs\/heads\/main'/);
  assert.match(workflow, /uses: \.\/\.github\/actions\/rendering-benchmark/);
  assert.match(
    workflow,
    /first-run: \$\{\{ steps\.baseline\.outputs\.first-run \}\}/,
  );
  assert.match(workflow, /fail-on-review: "true"/);
  assert.doesNotMatch(action, /ui-plan\.mjs|verify-ui\.mjs|landing-evidence/);
});
