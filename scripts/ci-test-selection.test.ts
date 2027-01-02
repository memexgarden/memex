import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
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
import test from "node:test";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { outputLines, selectSincePassed } from "./ci/plan-tests.ts";
import {
  createSelector,
  FULL_SHARDS,
  SELECTED_SUITES,
  type SelectedSuite,
  shardsFor,
  type Snapshot,
} from "./ci/test-selection.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
type Files = Record<string, string>;

const snapshot = (files: Files, order = "[]", mode = "100644"): Snapshot => ({
  entries: Object.entries(files).map(([file, text]) => ({
    file,
    mode,
    sha: createHash("sha1").update(text).digest("hex"),
  })),
  order,
  read: (file) => files[file]!,
});

const demo = "client/src/features/demo";
const server = "server/src/features/demo";
// Unrelated tests, so that a selection stays under half of the suite.
const others = (folder: string, text = "") =>
  Object.fromEntries(
    ["a", "b", "c", "d"].map((name) => [
      `${folder}/other/${name}.test.ts`,
      text,
    ]),
  );
const tree: Files = {
  "package.json": "{}",
  "pnpm-lock.yaml": "",
  "scripts/ci/run-tests.mjs": "",
  "scripts/ci/stack.mjs": `import "../../testing/e2e/seed.ts";`,
  "testing/e2e/seed.ts": "",
  "client/vitest.config.ts": `const setupFiles = ["src/setup.ts"];`,
  "client/src/setup.ts": `import "./setup-helper";`,
  "client/src/setup-helper.ts": "",
  "server/vitest.config.ts": "",
  "common/vitest.config.ts": "",
  "common/src/features/demo/shared.ts": "",
  [`${demo}/leaf.ts`]: "",
  [`${demo}/middle.ts`]: `export * from "./leaf";`,
  [`${demo}/view.test.ts`]: `import { a } from "@/features/demo/middle";`,
  [`${demo}/shared.test.ts`]: `import "@app/common/features/demo/shared";`,
  [`${demo}/unused.ts`]: "",
  [`${demo}/names-unused.ts`]: `import "./unused";`,
  ...others("client/src/features"),
  [`${server}/work.ts`]: "",
  [`${server}/work.test.ts`]: `import "./work";`,
  [`${server}/tests/test-helper.ts`]: "",
  [`${server}/api.test.ts`]: `import "./tests/test-helper"; createTestBackend();`,
  ...others("server/src/features"),
  ...others("server/src/features/stack", "createTestBackend();"),
};

function selectionOf(
  suite: SelectedSuite,
  change: Record<string, string | undefined>,
  before: Files = tree,
) {
  const after = Object.fromEntries(
    Object.entries({ ...before, ...change }).filter(
      (entry): entry is [string, string] => entry[1] !== undefined,
    ),
  );
  const { select } = createSelector(root, snapshot(after));
  const selection = select(snapshot(before), [suite]).get(suite)!;
  return selection.full ? selection.reason : selection.tests;
}
/** The client tests that a change of `file` selects when `test` has `source`. */
const reaches = (file: string, source: string, more: Files = {}) =>
  selectionOf(
    "client",
    { [file]: "changed" },
    { ...tree, [file]: "", ...more, [`${demo}/case.test.ts`]: source },
  );

test("a change selects the tests that load it, across files and workspaces", () => {
  assert.deepEqual(selectionOf("client", { [`${demo}/leaf.ts`]: "x" }), [
    `${demo}/view.test.ts`,
  ]);
  assert.deepEqual(
    selectionOf("client", { "common/src/features/demo/shared.ts": "x" }),
    [`${demo}/shared.test.ts`],
  );
  assert.deepEqual(selectionOf("server-unit", { [`${server}/work.ts`]: "x" }), [
    `${server}/work.test.ts`,
  ]);
  const own = `${demo}/view.test.ts`;
  assert.deepEqual(selectionOf("client", { [own]: `${tree[own]!}//` }), [own]);
  // Another module names it, and no test loads either of them.
  assert.deepEqual(selectionOf("client", { [`${demo}/unused.ts`]: "x" }), []);
});

test("a removed, moved or replaced dependency selects its earlier users", () => {
  const leaf = `${demo}/leaf.ts`;
  const view = [`${demo}/view.test.ts`];
  assert.deepEqual(selectionOf("client", { [leaf]: undefined }), view);
  assert.deepEqual(
    selectionOf("client", {
      [leaf]: undefined,
      [`${demo}/moved.ts`]: "",
      [`${demo}/middle.ts`]: `export * from "./moved";`,
    }),
    view,
  );
  assert.match(
    selectionOf("client", { [`${demo}/leaf.tsx`]: "" }) as string,
    /leaf\.tsx shares its import path/,
  );
});

test("dependencies outside static imports select their tests", () => {
  const data = `${demo}/fixtures/data.json`;
  const selected = [`${demo}/case.test.ts`];
  for (const source of [
    `readFileSync(new URL("./fixtures/data.json", import.meta.url));`,
    `readFixture("data.json");`,
    "readFileSync(`${here}/fixtures/${name}`);",
    `readFileSync("./fixtures/" + name);`,
    `readFileSync(join(import.meta.dirname, "fixtures", name + ".json"));`,
    `readdirSync(join(import.meta.dirname, "fixtures"));`,
    `readdirSync(import.meta.dirname, { recursive: true });`,
    `import.meta.glob("./fixtures/*.json");`,
    `await import(/* @vite-ignore */ name); const folder = "./fixtures";`,
    `vi.mock("./fixtures/data.json");`,
    `import x from "./fixtures/data.json?raw";`,
    `spawn("node", ["client/src/features/demo/fixtures/data.json"]);`,
  ]) {
    assert.deepEqual(reaches(data, source), selected, source);
  }
  assert.deepEqual(
    reaches(data, `execFileSync("git", ["ls-files"]);`, {
      [`${demo}/names-data.ts`]: `import "./fixtures/data.json";`,
    }),
    selected,
  );
  assert.deepEqual(
    reaches(
      "client/packages/router/worker.ts",
      `import "demo-router/worker";`,
      {
        "client/packages/router/package.json": `{ "name": "demo-router" }`,
      },
    ),
    selected,
  );
  const page = `${demo}/page.html`;
  assert.deepEqual(
    reaches(
      `${demo}/style.css`,
      `readFileSync("client/src/features/demo/page.html")`,
      {
        [page]: `<link href="./style.css">`,
      },
    ),
    selected,
  );
  assert.deepEqual(
    reaches("client/src/features/far/button.tsx", `import "./app.css";`, {
      [`${demo}/app.css`]: `@import "tailwindcss";`,
      "client/src/features/far/index.ts": `import "./button";`,
    }),
    selected,
  );
});

test("a change that can reach each test selects the full suite", () => {
  const cases: [file: string, reason: RegExp][] = [
    ["package.json", /not code of one module/],
    ["pnpm-lock.yaml", /not code of one module/],
    ["scripts/ci/run-tests.mjs", /not code of one module/],
    ["client/package.json", /configures each test/],
    ["client/tsconfig.json", /configures each test/],
    ["client/.env.test", /configures each test/],
    ["client/vitest.config.ts", /configures each test/],
    ["client/src/setup.ts", /configures each test/],
    ["client/src/setup-helper.ts", /configures each test/],
    [`${demo}/new-and-unnamed.ts`, /no file names/],
    [`${demo}/two words.ts`, /has a space/],
  ];
  for (const [file, reason] of cases) {
    assert.match(selectionOf("client", { [file]: "x" }) as string, reason);
  }
  assert.equal(
    selectionOf("client", {
      [`${demo}/leaf.ts`]: "x",
      ...Object.fromEntries(
        Object.keys(others("client/src/features")).map((file) => [file, "x"]),
      ),
    }),
    "the change reaches most tests",
  );
  const { select } = createSelector(root, snapshot(tree, `["1.sql"]`));
  assert.deepEqual(select(snapshot(tree), ["client"]).get("client"), {
    full: true,
    reason: "the migration order changed",
  });
  const linked = createSelector(root, snapshot(tree, "[]", "120000"));
  assert.ok(linked.select(snapshot(tree), ["client"]).get("client")!.full);
});

test("a suite with a server selects tests only for changes outside the server", () => {
  for (const file of [
    `${server}/work.ts`,
    "common/src/features/demo/shared.ts",
  ]) {
    assert.match(
      selectionOf("backend", { [file]: "x" }) as string,
      /part of the server under test/,
    );
  }
  assert.match(
    selectionOf("browser", { "testing/e2e/seed.ts": "x" }) as string,
    /part of the server under test/,
  );
  const api = `${server}/api.test.ts`;
  for (const file of [api, `${server}/tests/test-helper.ts`]) {
    assert.deepEqual(selectionOf("backend", { [file]: `${tree[file]!} ` }), [
      api,
    ]);
  }
});

test("the comparison starts at the newest commit with a marker of a full pass", (t) => {
  const repo = realpathSync(mkdtempSync(path.join(tmpdir(), "plan-tests-")));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      ["-c", "user.name=t", "-c", "user.email=t@t", ...args],
      {
        cwd: repo,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      },
    ).trim();
  const commit = (files: Files) => {
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
      writeFileSync(path.join(repo, file), text);
    }
    git("add", ".");
    git("commit", "--quiet", "-m", "change");
    return git("rev-parse", "HEAD");
  };
  git("init", "--quiet");
  const keyOf = (suite = "client") => {
    const output = execFileSync(
      process.execPath,
      [path.join(root, "scripts/ci/job-inputs.ts")],
      {
        cwd: repo,
        encoding: "utf8",
        env: { ...process.env, GITHUB_OUTPUT: "" },
      },
    );
    return output.match(new RegExp("^" + suite + "-key=(.*)$", "m"))![1]!;
  };
  const first = commit({
    ...tree,
    "server/database/migrations/20250101000000_first.sql": "",
  });
  const markers = new Map([["browser" as const, new Set([keyOf("browser")])]]);
  assert.deepEqual(
    selectSincePassed(repo, [first], markers).result.get("browser"),
    { full: false, tests: [] },
  );
  assert.deepEqual(
    selectSincePassed(repo, [first], markers, true).result.get("browser"),
    { full: true, reason: "this head requires fresh browser evidence" },
  );
  const firstKey = keyOf();
  const second = commit({ "common/src/features/demo/shared.ts": "second" });
  const secondKey = keyOf();
  commit({ [`${demo}/leaf.ts`]: "third" });

  const plan = (...keys: string[]) => {
    const { result } = selectSincePassed(
      repo,
      [second, first],
      new Map([["client", new Set(keys)]]),
    );
    const selection = result.get("client");
    return selection && !selection.full ? selection.tests : selection;
  };
  const view = `${demo}/view.test.ts`;
  assert.deepEqual(plan(firstKey, secondKey), [view]);
  // Without the newer pass, its change counts too.
  assert.deepEqual(plan(firstKey), [`${demo}/shared.test.ts`, view]);
  // A selected marker can never serve as the baseline of a selection.
  assert.equal(plan(secondKey.replace("-passed-", "-selected-")), undefined);
  assert.equal(plan("client-passed-other"), undefined);
  assert.equal(plan(), undefined);

  const migration = "server/database/migrations/20250102000000_second.sql";
  writeFileSync(path.join(repo, migration), "select 1;");
  git("add", migration);
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    [path.join(root, "scripts/ci/plan-tests.ts"), "--base", "HEAD"],
    { cwd: repo, encoding: "utf8" },
  );
  assert.equal(status, 0, stderr);
  assert.match(stderr, /staged database migrations/);
  for (const suite of SELECTED_SUITES) {
    assert.match(stdout, new RegExp(`^${suite}-tests=$`, "m"));
    const shards = stdout.match(new RegExp(`^${suite}-shards=(.*)$`, "m"))!;
    assert.equal(JSON.parse(shards[1]!).length, FULL_SHARDS[suite]);
  }
});

test("the plan step runs all tests outside a first pull request or merge queue run", (t) => {
  const bin = mkdtempSync(path.join(tmpdir(), "plan-tests-gh-"));
  t.after(() => rmSync(bin, { recursive: true, force: true }));
  writeFileSync(path.join(bin, "gh"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  const first = {
    GITHUB_EVENT_NAME: "pull_request",
    GITHUB_BASE_REF: "main",
    GITHUB_REF: "refs/pull/42/merge",
    GITHUB_RUN_ATTEMPT: "1",
  };
  for (const change of [
    { GITHUB_EVENT_NAME: "push", GITHUB_REF: "refs/heads/main" },
    {
      GITHUB_EVENT_NAME: "push",
      GITHUB_REF: "refs/heads/gh-readonly-queue/main/pr-1",
      GITHUB_RUN_ATTEMPT: "2",
    },
    { GITHUB_EVENT_NAME: "merge_group" },
    { GITHUB_BASE_REF: "other" },
    { GITHUB_RUN_ATTEMPT: "2" },
    // The lookup of the markers fails.
    {},
  ]) {
    const { status, stdout } = spawnSync(
      process.execPath,
      ["scripts/ci/plan-tests.ts"],
      {
        cwd: root,
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: `${bin}${path.delimiter}${process.env.PATH}`,
          GITHUB_OUTPUT: "",
          ...first,
          ...change,
        },
      },
    );
    assert.equal(status, 0);
    for (const suite of SELECTED_SUITES) {
      assert.match(stdout, new RegExp(`^${suite}-tests=$`, "m"));
      const shards = stdout.match(new RegExp(`^${suite}-shards=(.*)$`, "m"))!;
      assert.equal(JSON.parse(shards[1]!).length, FULL_SHARDS[suite]);
    }
  }
});

test("a selection gets the shards for its work, and a full run gets all", () => {
  const all = Array.from({ length: 80 }, (_, index) => `${index}.test.ts`);
  const count = (tests: string[]) =>
    shardsFor("client", { full: false, tests }, all);
  assert.deepEqual(count([]), []);
  assert.deepEqual(count(all.slice(0, 1)), ["1/1"]);
  assert.deepEqual(count(all.slice(0, 11)), ["1/2", "2/2"]);
  for (const suite of SELECTED_SUITES) {
    const shards = shardsFor(suite, { full: true, reason: "" }, []);
    assert.equal(shards.length, FULL_SHARDS[suite]);
  }
});

test("each job of a selection has its tests, its shards and a check for both", () => {
  const read = (file: string) =>
    readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
  const workflow = read(".github/workflows/ci.yml");
  const plan = read(".github/actions/ci-plan/action.yml");
  const save = read(".github/actions/memex-save-markers/action.yml");
  const jobs: Record<SelectedSuite, string> = {
    client: "tests",
    "server-unit": "server-unit-tests",
    backend: "backend-tests",
    "mobile-provider": "mobile-provider-tests",
    browser: "browser-tests",
  };
  for (const suite of SELECTED_SUITES) {
    const outputs = `needs.plan.outputs.${suite}`;
    const block = workflow
      .split(`\n  ${jobs[suite]}:\n`)[1]!
      .split(/\n {2}[\w-]+:\n/)[0]!;
    for (const part of [
      `${outputs}-shards != '[]'`,
      `MEMEX_SELECTED_TESTS: \${{ ${outputs}-tests }}`,
    ]) {
      assert.ok(block.includes(part), `${suite}: ${part}`);
    }
    // A skipped job passes only when the plan says that no test is left.
    const gate = workflow.split("\n  passed:\n")[1]!;
    assert.ok(gate.includes(`${outputs}-shards == '[]'`), suite);
    for (const kind of ["tests", "shards"]) {
      assert.ok(
        plan.includes(`steps.tests.outputs.${suite}-${kind} }}`),
        suite,
      );
    }
    // A marker proves a full pass, so a selection must not save one.
    assert.ok(
      save.includes(`steps.eligible.outputs.${suite} == 'true'`),
      suite,
    );
  }
});

test("an oversized combined marker input falls back to full suites", () => {
  const tests = ["界".repeat(15000)];
  const lines = outputLines({
    result: new Map(
      SELECTED_SUITES.map((suite) => [suite, { full: false, tests }]),
    ),
    testsOf: () => tests,
  });
  assert.deepEqual(lines, outputLines(undefined));
});

test("full runs save full markers, selected runs save selected markers, and main never saves selected markers", (t) => {
  const cwd = mkdtempSync(path.join(tmpdir(), "marker-test-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const action = parse(
    readFileSync(
      path.join(root, ".github/actions/memex-save-markers/action.yml"),
      "utf8",
    ),
  );
  const runSave = (
    plan: Record<string, string>,
    env: Record<string, string>,
  ) => {
    const output = path.join(cwd, "output");
    writeFileSync(output, "");
    execFileSync("bash", ["-eo", "pipefail", "-c", action.runs.steps[0].run], {
      cwd,
      env: {
        ...process.env,
        GITHUB_OUTPUT: output,
        PLAN: JSON.stringify(plan),
        ...env,
      },
    });
    return readFileSync(output, "utf8").split("\n").filter(Boolean);
  };
  for (const list of ["", "[]", '["selected.test.ts"]']) {
    const plan = Object.fromEntries(
      SELECTED_SUITES.map((suite) => [suite + "-tests", list]),
    );
    for (const browserOnly of [true, false]) {
      const jobs = runSave(plan, {
        GITHUB_REF: "refs/pull/42/merge",
        BROWSER_ONLY: String(browserOnly),
        REDUCED: "false",
      });
      for (const suite of SELECTED_SUITES) {
        const inScope = browserOnly === (suite === "browser");
        assert.equal(
          jobs.includes(suite + "=true"),
          list === "" && inScope,
          `full ${suite}`,
        );
        assert.equal(
          jobs.includes(suite + "-selected=true"),
          list !== "" && inScope,
          `selected ${suite}`,
        );
      }
    }
    // `main` must never save selected markers.
    const mainJobs = runSave(plan, {
      GITHUB_REF: "refs/heads/main",
      BROWSER_ONLY: "false",
      REDUCED: "false",
    });
    for (const suite of SELECTED_SUITES) {
      assert.equal(mainJobs.includes(suite + "-selected=true"), false, suite);
      assert.equal(mainJobs.includes(suite + "=true"), list === "", suite);
    }
  }
  // Reduced runs save only the four app suites, never scripts/browser/live-start.
  const reducedJobs = runSave(
    {
      "client-tests": '["a.test.ts"]',
      "server-unit-tests": "",
      "backend-tests": "[]",
      "mobile-provider-tests": "",
      "mobile-provider-passed": "true",
    },
    {
      GITHUB_REF: "refs/pull/42/merge",
      BROWSER_ONLY: "false",
      REDUCED: "true",
    },
  );
  assert.deepEqual(reducedJobs.sort(), [
    "backend-selected=true",
    "client-selected=true",
    "server-unit=true",
  ]);
});
