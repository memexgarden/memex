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
import {
  EXTENSION_GROUPS,
  groupsOfChange,
  groupsReachedBy,
} from "./ci/extension-inputs.ts";
import { createReferenceReader } from "./ci/input-references.ts";
import { loadProjectCiInputs } from "./ci-inputs.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const planScript = path.join(root, "scripts/ci/plan-extension.ts");
const SIGNED_IN = ["extension-shared-1", "extension-shared-2"];
const groups = (...files: string[]) => groupsOfChange(root, files);

test("the change of the server that broke two signed-in tests selects their groups", () => {
  // From `git diff --name-only 28f3de560a^1 28f3de560a` (#817).
  const saveOnly = [
    "server/src/features/page-interactions/utils/assert-social-provider-configured.ts",
    "server/src/features/page-interactions/utils/hydrate-youtube-content-for-save.ts",
    "client/src/features/youtube/ui/youtube-shorts-content-script-logic.ts",
    "server/src/features/social-content/services/social-content-provider-service.ts",
    "common/src/features/core/utils/social-provider-error-code.ts",
  ];
  for (const group of SIGNED_IN) assert.ok(groups(...saveOnly).includes(group));
  // Each file of the server is enough, although no test imports it.
  for (const group of SIGNED_IN)
    assert.ok(groups(saveOnly[0]!).includes(group));
});

test("a change that cannot reach the extension selects nothing", () => {
  assert.deepEqual(
    groups(
      "README.md",
      "docs/agents/ci.md",
      ".agents/core/AGENTS.md",
      "client/touchpoints/mobile/src/app.ts",
      "server/src/features/search/utils/library-browse.test.ts",
      "scripts/pr-ready.ts",
      "testing/e2e/scenarios/search/search.e2e.ts",
    ),
    [],
  );
});

test("a file that no rule names selects every group", () => {
  for (const file of [
    "new-setting.json",
    "package.json",
    "client/src/features/new-feature/index.ts",
    "server/database/migrations/m1_new.sql",
    "testing/e2e/extension/fixtures.ts",
    "scripts/ci/new-tool.mjs",
    ".github/workflows/ci.yml",
    ".github/actions/new-action/action.yml",
  ]) {
    assert.deepEqual(groups("docs/a.md", file), EXTENSION_GROUPS, file);
  }
});

test("a scenario and a website of one group select only that group", () => {
  const folder = "testing/e2e/scenarios/extension";
  assert.deepEqual(groups(`${folder}/fresh-install/sign-in.e2e.ts`), [
    "extension-fresh",
  ]);
  assert.deepEqual(groups(`${folder}/signed-in/save-page.e2e.ts`), SIGNED_IN);
  assert.deepEqual(groups("client/src/features/youtube/ui/a.ts"), SIGNED_IN);
});

// These name a file without running it in the extension groups: lists of left
// out tests, the installer, development commands and pages of the website.
const ONLY_NAMES =
  /^(?:scripts\/ci\/(?:black-box-groups|left-out-tests)\.mjs|scripts\/build-tools\/build-self-hosting-bundle\.mjs|client\/build-config\/dev\/.+|client\/touchpoints\/extension\/scripts\/run-dev-build\.mjs|client\/touchpoints\/web\/(?:website\/.+|component-library-page\.tsx|mobile-saved-page-main\.tsx)|client\/src\/features\/(?:app-runtime\/ui\/comparison-page\.tsx|core\/live\/create-public-website-runtime\.ts))$/;
const ENTRIES =
  /^(?:client\/(?:build|build-config|touchpoints\/(?:extension|in-page-runtimes))\/|client\/touchpoints\/web\/[^/]+$|server\/(?:functions|launcher|scripts\/database|services)\/|testing\/e2e\/(?:extension\/(?:run|prepare)\.ts|extension-part\.config\.ts|scenarios\/extension\/|scripts\/backend-namespace\.mjs)|scripts\/ci\/run-black-box\.mjs)/;

test("what the extension, its server and its tests load selects a group", () => {
  const project = loadProjectCiInputs(root);
  const files = execFileSync("git", ["ls-files", "-z"], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 1 << 28,
  })
    .split("\0")
    .filter(Boolean);
  const tracked = new Set(files);
  const selects = (file: string) => groupsReachedBy(file, project).length > 0;
  const referencesOf = createReferenceReader(files, (file) =>
    readFileSync(path.join(root, file), "utf8"),
  );
  const queue = files.filter((file) => ENTRIES.test(file) && selects(file));
  const seen = new Set(queue);
  const missed: string[] = [];
  for (let from = queue.pop(); from; from = queue.pop()) {
    for (const name of referencesOf(from)) {
      if (!tracked.has(name) || seen.has(name)) continue;
      if (selects(name)) {
        seen.add(name);
        queue.push(name);
      } else if (!ONLY_NAMES.test(from)) missed.push(`${from} -> ${name}`);
    }
  }
  assert.ok(seen.size > 3000);
  assert.deepEqual(missed, []);
});

const SERVER = "server/src/features/search/work.ts";

/** A pull request that merged into main, and its later entry in the queue. */
function setup(t: TestContext, change: string) {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "extension-plan-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const repo = path.join(dir, "repo");
  mkdirSync(repo);
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args],
      { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    ).trim();
  const commit = (file: string, text: string) => {
    mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    writeFileSync(path.join(repo, file), text);
    git("add", ".");
    git("commit", "-qm", "change");
  };
  const merge = () => {
    git("merge", "-q", "--no-ff", "-m", "merge", "feature");
    return git("rev-parse", "HEAD");
  };
  git("init", "-q", "-b", "main");
  commit("docs/a.md", "1");
  commit(SERVER, "1");
  git("switch", "-qc", "feature");
  commit(change, "2");
  const head = git("rev-parse", "HEAD");
  git("switch", "-q", "--detach", "main");
  const tested = merge();

  const answers = path.join(dir, "answers.json");
  writeFileSync(
    path.join(dir, "gh"),
    `#!${process.execPath}
const answers = JSON.parse(require("node:fs").readFileSync(${JSON.stringify(answers)}, "utf8"));
const key = Object.keys(answers).find((part) => process.argv[3].includes(part));
if (!key) process.exit(1);
console.log(typeof answers[key] === "string" ? answers[key] : JSON.stringify(answers[key]));
`,
    { mode: 0o755 },
  );
  const plan = (env: Record<string, string>, api: unknown = {}) => {
    writeFileSync(answers, JSON.stringify(api));
    const { status, stdout, stderr } = spawnSync(
      process.execPath,
      [planScript],
      {
        cwd: repo,
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: `${dir}${path.delimiter}${process.env.PATH}`,
          GITHUB_OUTPUT: "",
          GITHUB_REPOSITORY: "owner/name",
          GITHUB_RUN_ATTEMPT: "1",
          REDUCED: "false",
          ...env,
        },
      },
    );
    assert.equal(status, 0, stderr);
    const output = (name: string) =>
      JSON.parse(stdout.match(new RegExp(`^${name}=(.*)$`, "m"))![1]!);
    return {
      groups: output("extension-groups") as string[],
      markers: output("extension-markers") as Record<string, string>,
    };
  };
  const pull = {
    GITHUB_EVENT_NAME: "pull_request",
    GITHUB_REF: "refs/pull/7/merge",
  };
  const queue = {
    GITHUB_EVENT_NAME: "push",
    GITHUB_REF: "refs/heads/gh-readonly-queue/main/pr-7-abc",
  };
  const passedRun = {
    [`head_sha=${head}`]: {
      workflow_runs: [
        {
          id: 1,
          run_number: 1,
          head_sha: head,
          display_title: "CI",
          pull_requests: [{ number: 7 }],
        },
      ],
    },
    "runs/1/jobs": {
      jobs: [
        {
          name: "Checks",
          conclusion: "success",
          steps: [{ name: `Run checks on ${tested}`, conclusion: "success" }],
        },
        { name: "CI passed", conclusion: "success", steps: [] },
      ],
    },
  };
  return { commit, git, merge, passedRun, plan, pull, queue };
}

test("a pull request runs its groups once for the same files", (t) => {
  const { passedRun, plan, pull } = setup(t, SERVER);
  const first = plan(pull, { "actions/caches?ref=refs/pull/7/merge": "" });
  assert.deepEqual(first.groups, EXTENSION_GROUPS);
  const markers = Object.values(first.markers);
  assert.equal(new Set(markers).size, EXTENSION_GROUPS.length);

  const caches = (...keys: string[]) => ({
    "actions/caches?ref=refs/pull/7/merge": keys.join("\n"),
    ...passedRun,
  });
  assert.deepEqual(plan(pull, caches(markers[0]!)).groups, SIGNED_IN);
  assert.deepEqual(plan(pull, caches(...markers)).groups, []);
  // A manual run of all jobs, and a failed lookup, run them again.
  const again = { ...pull, GITHUB_RUN_ATTEMPT: "2" };
  assert.deepEqual(plan(again, caches(...markers)).groups, EXTENSION_GROUPS);
  assert.deepEqual(plan(pull).groups, EXTENSION_GROUPS);
  // A marker does not hide a later failure on the same commit.
  const failed = {
    ...caches(...markers),
    "runs/1/jobs": {
      jobs: [
        {
          name: "Extension / Black box (extension-fresh)",
          conclusion: "failure",
        },
        {
          name: "Extension / Black box (extension-shared-1)",
          conclusion: "success",
        },
      ],
    },
  };
  assert.deepEqual(plan(pull, failed).groups, ["extension-fresh"]);
});

test("a change of docs, a reduced draft and main run no group", (t) => {
  assert.deepEqual(
    setup(t, "docs/a.md").plan(setup(t, "docs/a.md").pull).groups,
    [],
  );
  const { plan, pull } = setup(t, SERVER);
  assert.deepEqual(plan({ ...pull, REDUCED: "true" }).groups, []);
  const main = { GITHUB_EVENT_NAME: "push", GITHUB_REF: "refs/heads/main" };
  assert.deepEqual(plan(main).groups, []);
});

test("a queue entry runs only the groups that the gain of main can break", (t) => {
  const { commit, git, merge, passedRun, plan, queue } = setup(t, SERVER);
  git("switch", "-q", "main");
  const start = git("rev-parse", "HEAD");
  const queued = (file?: string) => {
    git("reset", "-q", "--hard", start);
    if (file) commit(file, "gain");
    merge();
    return plan(queue, passedRun).groups;
  };
  assert.deepEqual(queued(), []);
  assert.deepEqual(queued("docs/b.md"), []);
  assert.deepEqual(queued("server/src/features/youtube/a.ts"), SIGNED_IN);
  assert.deepEqual(queued("server/src/features/auth/a.ts"), EXTENSION_GROUPS);
  // Without proof of the passed run, all groups run.
  assert.deepEqual(plan(queue).groups, EXTENSION_GROUPS);
});
