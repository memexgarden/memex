import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import test, { type TestContext } from "node:test";
import ts from "typescript";
import { BUNDLE_PATHS } from "./dev/render-benchmark-inputs.mjs";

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

test("CI reuse requires the latest same-PR Linux job and matching hosted evidence", (t) => {
  const { file, run, count, head, write } = checkout(t);
  const local = run();
  assert.equal(local.status, 0, local.stderr);
  const url = "https://github.com/example/project/actions/runs/10";
  const evidence = JSON.parse(
    readFileSync(file(".cache/render-benchmark/passed.json"), "utf8"),
  );
  write("hosted", JSON.stringify({ ...evidence, runner: "hosted" }));
  writeFileSync(
    file("gh"),
    `#!${process.execPath}
    import { copyFileSync } from "node:fs";
    const [cmd, arg, ...rest] = process.argv.slice(2);
    const head = "${head}";
    const change = process.env.CASE;
    const run = {
      id: 10, event: "pull_request", display_title: "Draft CI", html_url: "${url}",
      head_sha: change === "other-head" ? "wrong" : head, run_number: 10,
      pull_requests: [{ number: change === "other-pr" ? 11 : 12 }]
    };
    const job = {
      name: "Rendering benchmark", status: "completed", head_sha: head,
      conclusion: change === "failed" ? "failure" : "success",
      labels: [change === "mac" ? "macos-15" : "ubuntu-24.04"]
    };
    if (cmd === "pr") {
      process.stdout.write(JSON.stringify({
        state: "OPEN", number: 12, headRefOid: head, isCrossRepository: false,
        url: "https://github.com/example/project/pull/12"
      }));
    } else if (cmd === "api" && arg.includes("workflows/ci.yml")) {
      process.stdout.write(JSON.stringify({ workflow_runs: [run] }));
    } else if (cmd === "api" && arg.includes("runs/10/jobs")) {
      process.stdout.write(JSON.stringify({ jobs: [job] }));
    } else if (cmd === "run" && arg === "download" && rest.includes("render-benchmark-" + head) && change !== "missing") {
      copyFileSync("hosted", rest.at(-1) + "/passed.json");
    } else process.exit(1);
  `,
    { mode: 0o755 },
  );
  const ci = (scenario: string, mode = "ci") =>
    run(mode, {
      npm_lifecycle_event: "ci:local:project",
      PATH: file("") + ":" + process.env.PATH,
      CASE: scenario,
    });
  rmSync(file(".cache/render-benchmark/passes.json"));
  const hosted = run("", {
    MEMEX_PREFER_RENDER_CI: "1",
    MEMEX_RELEASE_ROOT: realpathSync(file(".")),
    PATH: file("") + ":" + process.env.PATH,
  });
  assert.equal(hosted.status, 0, hosted.stderr);
  assert.match(hosted.stdout, /Linux Draft CI/);
  const reused = ci("pass");
  assert.equal(reused.status, 0, reused.stderr);
  assert.ok(reused.stdout.includes(url));
  assert.match(reused.stdout, /Linux Draft CI/);
  assert.match(reused.stdout, /\[render-benchmark\] REVIEW /);
  for (const scenario of [
    "other-head",
    "other-pr",
    "failed",
    "mac",
    "missing",
  ]) {
    assert.notEqual(ci(scenario).status, 0, scenario);
  }
  write("client/page.ts", "export const page = 3;");
  assert.notEqual(ci("pass").status, 0);
  assert.equal(count(), 1);
});
