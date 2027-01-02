import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  APP_SUITES,
  HOSTED_JOBS,
  hostedJobInputs,
  SELECTED_MARKER_JOBS,
} from "./ci/job-inputs.ts";
import {
  HOSTED_ONLY_JOBS,
  JOB_NAMES,
  loadProjectCiInputs,
  matchesJobInput,
} from "./ci-inputs.ts";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const read = (file: string) => readFileSync(path.join(repoRoot, file), "utf8");
const project = loadProjectCiInputs(repoRoot);
// New files count before their commit too, so the cases below never skip one.
const tracked = execFileSync(
  "git",
  ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
  { cwd: repoRoot, encoding: "utf8", maxBuffer: 1 << 28 },
)
  .split("\0")
  .filter((file) => file && existsSync(path.join(repoRoot, file)));
const inputs = hostedJobInputs(tracked, project, read);
const jobsOf = (file: string) =>
  HOSTED_JOBS.filter((job) => inputs[job].has(file));

test("the plan covers every template job and keeps script tests local too", () => {
  const hosted = new Set(HOSTED_ONLY_JOBS);
  assert.deepEqual(new Set(project.hostedOnly), hosted);
  assert.deepEqual(new Set(JOB_NAMES), new Set([...hosted, "scriptTests"]));
  assert.deepEqual(hosted, new Set(["appTests", "browser", "liveStart"]));
});

test("each Vitest file is only in the key of the suite that runs it", () => {
  const runTests = read("scripts/ci/run-tests.mjs");
  const usesStack = new RegExp(
    runTests.match(/const USES_STACK = \/(.*)\/;/)![1]!,
  );
  const suites = [
    { root: "client", suite: "client" },
    { root: "server", suite: "server" },
    { root: "common", suite: "mobile-provider" },
    { root: "client/touchpoints/mobile", suite: "mobile-provider" },
    {
      root: "server/services/railway/provider-runtime",
      suite: "mobile-provider",
    },
  ];
  for (const { root, suite } of suites) {
    const list = read(`${root}/vitest.config.ts`).match(
      /(?:\binclude:|\bINCLUDE =) (\[[^\]]*\])/,
    )![1]!;
    const globs = JSON.parse(list.replace(/,\s*\]/, "]")) as string[];
    const files = tracked.filter((file) =>
      globs.some((glob) => path.matchesGlob(file, `${root}/${glob}`)),
    );
    assert.ok(files.length > 0, root);
    for (const file of files) {
      const expected =
        suite !== "server"
          ? suite
          : usesStack.test(read(file))
            ? "backend"
            : "server-unit";
      assert.deepEqual(jobsOf(file), [expected], file);
    }
  }
});

test("the app suites together keep each input of the template's app key", () => {
  for (const file of tracked) {
    assert.equal(
      APP_SUITES.some((suite) => inputs[suite].has(file)),
      matchesJobInput("appTests", file, project),
      file,
    );
  }
});

test("a file selects the jobs that can load it", () => {
  const every = [...HOSTED_JOBS];
  const cases: [file: string, jobs: string[]][] = [
    [".github/workflows/ci.yml", every],
    [".github/actions/memex-save-markers/action.yml", every],
    ["scripts/ci/run-tests.mjs", every],
    ["pnpm-lock.yaml", every],
    ["server/launcher/supervisor.mjs", every],
    // Server tests read these two, which are in the client workspace.
    ["client/src/files/icons/logo-16.png", every],
    ["client/touchpoints/self-hosting/ops/runner.mjs", every],
    [
      "client/src/features/dashboard/ui/dashboard-logic.ts",
      ["client", "mobile-provider", "browser", "live-start"],
    ],
    [
      "client/touchpoints/mobile/app.config.ts",
      ["mobile-provider", "browser", "live-start"],
    ],
    ["server/src/features/core/tests/test-search-deps.ts", ["backend"]],
    [
      "server/src/features/core/tests/test-workflows.ts",
      ["server-unit", "backend"],
    ],
    // The fixture bundles of a running test server load this helper.
    ["server/src/features/core/tests/test-services.ts", every],
    ["testing/e2e/scenarios/auth/sign-up.e2e.ts", ["browser"]],
    ["testing/e2e/black-box-coverage.json", []],
    ["testing/e2e/extension/run.ts", []],
    ["testing/e2e/self-hosted.config.ts", []],
    ["testing/e2e/self-hosted/save-note.e2e.ts", []],
    ["docs/agents/ci.md", []],
  ];
  for (const [file, jobs] of cases) {
    assert.ok(tracked.includes(file), file);
    assert.deepEqual(jobsOf(file), jobs, file);
  }
});

test("a left-out file goes back into the key when code of the job names it", () => {
  const app = "client/src/features/demo/ui/card.tsx";
  const icon = "client/src/features/demo/icons/card.svg";
  const page = "client/touchpoints/web/index.html";
  const helper = "server/src/features/demo/test-helper.ts";
  const start = "server/src/start.ts";
  const select = (source: string) => {
    const files = new Map([
      [app, `const icon = new URL("../icons/card.svg", import.meta.url);`],
      [icon, ""],
      [page, ""],
      [helper, ""],
      [start, source],
      ["server/src/demo.test.ts", ""],
      ["client/src/features/demo/ui/card.test.tsx", ""],
    ]);
    const all = hostedJobInputs(
      [...files.keys()],
      { include: { appTests: ["client/src/"] } },
      (file) => files.get(file)!,
    );
    return [app, icon, page].filter((file) => all["server-unit"].has(file));
  };
  assert.deepEqual(select(""), []);
  assert.deepEqual(select(`import type { A } from "../../${app}";`), []);
  assert.deepEqual(select(`path.join(root, "..", "client");`), []);
  for (const source of [
    `import { a } from "../../${app}";`,
    `await import("../../client/src/features/demo/ui/card.js");`,
    `import raw from "../../${app}?raw";`,
    `await import("../../${app}#part");`,
    `spawn("node", ["${app}"]);`,
    "readFile(`${root}/client/src/features/demo/ui/card.tsx`);",
    `path.join(root, "client", "src", "features", "demo", "ui", "card.tsx");`,
  ]) {
    // The walk also finds what the card itself names.
    assert.deepEqual(select(source), [app, icon], source);
  }
  assert.deepEqual(select("readdir(`${root}/client/touchpoints/web/`);"), [
    page,
  ]);
});

test("a Vite import and a literal file name can share the same spelling", () => {
  const app = "client/src/features/demo/card.ts";
  const literal = app + "?raw";
  const start = "server/src/start.ts";
  const inputs = hostedJobInputs(
    [app, literal, start],
    { include: { appTests: ["client/src/"] } },
    (file) => (file === start ? `import raw from "../../${literal}";` : ""),
  );
  assert.ok(inputs["server-unit"].has(app));
  assert.ok(inputs["server-unit"].has(literal));
});

test("a stack launcher can bring a server test helper back into the browser key", () => {
  const helper = "server/src/features/demo/tests/test-stack.ts";
  const launcher = "testing/e2e/pglite/start-app.ts";
  const inputs = hostedJobInputs(
    [helper, launcher],
    { include: { browser: ["testing/e2e/"] } },
    (file) => (file === launcher ? `import "../../../${helper}"` : ""),
  );
  assert.ok(inputs.browser.has(helper));
});

test("each marker is saved and found with the same folder and key", () => {
  const find = read(".github/actions/memex-find-markers/action.yml");
  const save = read(".github/actions/memex-save-markers/action.yml");
  const plan = read(".github/actions/ci-plan/action.yml");
  for (const job of [...HOSTED_JOBS, "scripts"]) {
    // The cache action makes the folder a part of the identity of a cache.
    assert.ok(
      find.includes(
        `path: .${job}-passed\n        key: \${{ inputs.${job}-key }}\n`,
      ),
      job,
    );
    assert.ok(
      save.includes(
        `path: .${job}-passed\n        key: \${{ fromJSON(inputs.plan).${job}-key }}\n`,
      ),
      job,
    );
    assert.ok(
      plan.includes(`${job}-key: \${{ steps.key.outputs.${job}-key }}\n`),
      job,
    );
  }
  for (const job of SELECTED_MARKER_JOBS) {
    assert.ok(
      find.includes(
        `path: .${job}-selected\n        key: \${{ inputs.${job}-selected-key }}\n`,
      ),
      `${job} selected find`,
    );
    assert.ok(
      save.includes(
        `path: .${job}-selected\n        key: \${{ fromJSON(inputs.plan).${job}-selected-key }}\n`,
      ),
      `${job} selected save`,
    );
    assert.ok(
      plan.includes(
        `${job}-selected-key: \${{ steps.key.outputs.${job}-selected-key }}\n`,
      ),
      `${job} selected plan`,
    );
  }
});

test("a run on main requires full markers while the merge queue also accepts selected markers", (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "main-markers-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const gh = path.join(dir, "gh");
  writeFileSync(
    gh,
    `#!/bin/sh
[ "$KEY" = "broken" ] && exit 1
[ "$KEY" = "saved" ] || [ "$KEY" = "selected-saved" ] && echo 1 || echo 0
`,
  );
  chmodSync(gh, 0o755);
  const runLookup = (allowSelected: string) => {
    const output = path.join(dir, `output-${allowSelected}`);
    writeFileSync(output, "");
    const result = spawnSync("bash", ["scripts/ci/main-markers.sh"], {
      cwd: repoRoot,
      encoding: "utf8",
      env: {
        PATH: `${dir}${path.delimiter}${process.env.PATH}`,
        GITHUB_REPOSITORY: "org/repo",
        GITHUB_OUTPUT: output,
        ALLOW_SELECTED: allowSelected,
        CLIENT_KEY: "new",
        CLIENT_SELECTED_KEY: "selected-saved",
        SERVER_UNIT_KEY: "saved",
        SERVER_UNIT_SELECTED_KEY: "new",
        BACKEND_KEY: "saved",
        BACKEND_SELECTED_KEY: "selected-saved",
        MOBILE_PROVIDER_KEY: "broken",
        MOBILE_PROVIDER_SELECTED_KEY: "broken",
        SCRIPTS_KEY: "new",
        BROWSER_KEY: "new",
        BROWSER_SELECTED_KEY: "selected-saved",
        LIVE_START_KEY: "new",
        DISTRIBUTIONS_KEY: "",
        SELF_HOSTED_KEY: "saved",
      },
    });
    assert.equal(result.status, 0, result.stderr);
    return readFileSync(output, "utf8").trim().split("\n");
  };

  // On `main` (ALLOW_SELECTED=false), selected-only caches MUST NOT skip jobs.
  assert.deepEqual(runLookup("false"), [
    "client-found=false",
    "server-unit-found=true",
    "backend-found=true",
    "mobile-provider-found=false",
    "scripts-found=false",
    "browser-found=false",
    "live-start-found=false",
    "distributions-found=false",
    "self-hosted-found=true",
  ]);
  // On the merge queue (ALLOW_SELECTED=true), selected caches skip matching suites.
  assert.deepEqual(runLookup("true"), [
    "client-found=true",
    "server-unit-found=true",
    "backend-found=true",
    "mobile-provider-found=false",
    "scripts-found=false",
    "browser-found=true",
    "live-start-found=false",
    "distributions-found=false",
    "self-hosted-found=true",
  ]);
});
