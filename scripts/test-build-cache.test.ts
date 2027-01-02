import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { describe } from "node:test";
import { fileURLToPath } from "node:url";
import { createContext, runInContext } from "node:vm";
import { parse } from "yaml";
import {
  buildInputHash,
  buildParts,
} from "../testing/e2e/scripts/build-inputs.ts";
import {
  pruneParts,
  staleParts,
} from "../testing/e2e/scripts/namespace-build.mjs";
import { loadProjectCiInputs, matchesJobInput } from "./ci-inputs.ts";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const read = (file: string) => readFileSync(path.join(repoRoot, file), "utf8");
const workflow = read(".github/workflows/ci.yml");
const action = read(".github/actions/test-build/action.yml");
const ciPlan = read(".github/actions/ci-plan/action.yml");

const NOT_FORCED = { runtime: false, web: false };
const BOTH_PRESENT = { runtime: true, web: true };
const REQUESTED_AT = 1_000;

function entry({
  hash,
  startedAt = 0,
}: {
  hash: string | null;
  startedAt?: number;
}) {
  return { dir: `part-${hash}`, hash, startedAt };
}

const builtState = {
  parts: {
    runtime: entry({ hash: "runtime-hash" }),
    web: entry({ hash: "web-hash" }),
  },
};
const sameHashes = { runtime: "runtime-hash", web: "web-hash" };

const baseStale = {
  state: builtState,
  hashes: sameHashes,
  force: NOT_FORCED,
  requestedAt: REQUESTED_AT,
  present: BOTH_PRESENT,
};

test("staleParts builds nothing when each part has the hash of its inputs", () => {
  assert.deepEqual(staleParts(baseStale), []);
});

test("staleParts builds only the part whose hash changed", () => {
  assert.deepEqual(
    staleParts({ ...baseStale, hashes: { ...sameHashes, runtime: "other" } }),
    ["runtime"],
  );
  assert.deepEqual(
    staleParts({ ...baseStale, hashes: { ...sameHashes, web: "other" } }),
    ["web"],
  );
});

test("staleParts builds a part that has no folder, whatever its hash", () => {
  assert.deepEqual(
    staleParts({ ...baseStale, present: { runtime: true, web: false } }),
    ["web"],
  );
});

test("staleParts builds every part when there is no state, or a hash is unknown", () => {
  assert.deepEqual(
    staleParts({
      ...baseStale,
      state: { parts: {} },
      present: { runtime: false, web: false },
    }),
    ["runtime", "web"],
  );
  assert.deepEqual(
    staleParts({
      ...baseStale,
      state: { parts: { ...builtState.parts, web: entry({ hash: null }) } },
    }),
    ["web"],
  );
});

test("staleParts builds a forced part, unless a build of it started after the request", () => {
  const older = {
    parts: {
      ...builtState.parts,
      runtime: entry({ hash: "runtime-hash", startedAt: REQUESTED_AT - 1 }),
    },
  };
  const newer = {
    parts: {
      ...builtState.parts,
      runtime: entry({ hash: "runtime-hash", startedAt: REQUESTED_AT }),
    },
  };
  const forced = { ...baseStale, force: { runtime: true, web: false } };
  assert.deepEqual(staleParts({ ...forced, state: older }), ["runtime"]);
  assert.deepEqual(staleParts({ ...forced, state: newer }), []);
});

async function prunedFolders(keepOld: number): Promise<string[]> {
  const root = mkdtempSync(path.join(os.tmpdir(), "test-build-parts-"));
  try {
    for (const dir of [
      "runtime-1",
      "runtime-2",
      "runtime-3",
      "runtime-4",
      "web-1",
      "web-2",
    ]) {
      mkdirSync(path.join(root, dir));
    }
    const state = {
      parts: {
        runtime: { dir: "runtime-4", hash: "runtimehash" },
        web: { dir: "web-2", hash: "webhash" },
      },
    };
    await pruneParts({ state, keepOld, root });
    return readdirSync(root).toSorted();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("pruneParts with keepOld 0 deletes each older folder and keeps the current ones", async () => {
  assert.deepEqual(await prunedFolders(0), ["runtime-4", "web-2"]);
});

test("pruneParts with keepOld 2 keeps the two newest older folders of each part", async () => {
  assert.deepEqual(await prunedFolders(2), [
    "runtime-2",
    "runtime-3",
    "runtime-4",
    "web-1",
    "web-2",
  ]);
});

// A part rebuilds only when a file in its paths changes.
describe("the hash of each part", () => {
  const gitEnv: NodeJS.ProcessEnv = {
    ...process.env,
    GIT_CONFIG_GLOBAL: os.devNull,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "Person",
    GIT_AUTHOR_EMAIL: "person@example.test",
    GIT_COMMITTER_NAME: "Person",
    GIT_COMMITTER_EMAIL: "person@example.test",
  };
  const files = [
    "server/src/handler.ts",
    "server/launcher/cli.mjs",
    "server/launcher/env-file.mjs",
    "server/launcher/operations-lock.mjs",
    "server/src/handler.test.ts",
    "client/src/screen.ts",
    "client/touchpoints/mobile/app.ts",
    "common/src/shared.ts",
    "scripts/build-tools/build.mjs",
    "package.json",
    "README.md",
  ];

  async function hashesAfterChange(file: string | null) {
    const root = mkdtempSync(path.join(os.tmpdir(), "test-build-cache-"));
    try {
      for (const name of files) {
        mkdirSync(path.dirname(path.join(root, name)), {
          recursive: true,
        });
        writeFileSync(path.join(root, name), "before\n");
      }
      execFileSync("git", ["init", "--quiet"], { cwd: root, env: gitEnv });
      execFileSync("git", ["add", "."], { cwd: root, env: gitEnv });
      execFileSync("git", ["commit", "--quiet", "-m", "base"], {
        cwd: root,
        env: gitEnv,
      });
      if (file) writeFileSync(path.join(root, file), "after\n");
      const hashes: Record<string, string> = {};
      for (const [name, part] of Object.entries(buildParts)) {
        hashes[name] = await buildInputHash({
          repoRoot: root,
          prefix: "test\0",
          paths: part.paths,
          ignoredFiles: part.ignoredFiles,
          env: {},
        });
      }
      return hashes;
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }

  const cases = [
    ["server/src/handler.ts", ["runtime"]],
    ["server/launcher/env-file.mjs", ["runtime"]],
    ["server/launcher/operations-lock.mjs", ["runtime"]],
    ["client/src/screen.ts", ["web"]],
    ["common/src/shared.ts", ["runtime", "web"]],
    ["scripts/build-tools/build.mjs", ["runtime", "web"]],
    ["package.json", ["runtime", "web"]],
    ["server/launcher/cli.mjs", []],
    ["server/src/handler.test.ts", []],
    ["client/touchpoints/mobile/app.ts", []],
    ["README.md", []],
  ] as const;
  for (const [file, changes] of cases) {
    test(`a change to ${file} changes the hash of: ${changes.join(", ") || "no part"}`, async () => {
      const before = await hashesAfterChange(null);
      const after = await hashesAfterChange(file);
      const changed = Object.keys(before).filter(
        (name) => before[name] !== after[name],
      );
      assert.deepEqual(changed, changes);
    });
  }
});

describe("the workflow and the action of the test build", () => {
  const stepOf = (name: string) => {
    const start = action.indexOf(`- name: ${name}\n`);
    assert.notEqual(start, -1, `${name} is missing`);
    const next = action.indexOf("\n    - name:", start + 1);
    return action.slice(start, next === -1 ? undefined : next);
  };

  test("the job names stay the same", () => {
    assert.match(workflow, /\n {4}name: Build the test backend\n/);
    assert.match(
      workflow,
      /\n {4}name: Browser tests and live start \(\$\{\{ github\.event\.pull_request\.head\.sha \|\| github\.sha \}\}\)\n/,
    );
  });

  const JOBS = [
    "plan",
    "checks",
    "lint",
    "scripts",
    "build",
    "tests",
    "server-unit-tests",
    "mobile-provider-tests",
    "backend-tests",
    "distributions",
    "self-hosted",
    "landing-evidence",
    "browser-tests",
    "live-start",
    "browser",
    "passed",
  ];

  // Translate Actions syntax for the JS evaluator.
  function runCi(o: {
    action: string;
    draft?: boolean;
    labels?: string[];
    label?: string;
    attempt?: number;
    fork?: boolean;
    checksPassed?: boolean;
  }) {
    const queue = o.action === "queue-push";
    const push = o.action === "push" || queue;
    const github = {
      repository: "org/repo",
      run_attempt: o.attempt ?? 1,
      event_name: push ? "push" : "pull_request",
      event: {
        action: push ? undefined : o.action,
        pull_request: {
          draft: push ? undefined : (o.draft ?? false),
          labels: o.labels ?? [],
          head: { repo: { full_name: o.fork ? "fork/repo" : "org/repo" } },
        },
        label: { name: o.label },
      },
      workflow: "CI",
      ref: queue
        ? "refs/heads/gh-readonly-queue/main/pr-1"
        : push
          ? "refs/heads/main"
          : "refs/pull/1/merge",
      run_id: 123,
    };
    const needs: Record<
      string,
      { result: string; outputs: Record<string, string> }
    > = {};
    const steps = {
      draft: { outputs: { passed: "" } },
      queue: { outputs: { passed: "" } },
      plan: { outputs: { "checks-and-lint-passed": "" } },
    };
    const context = createContext(
      {
        github,
        steps,
        needs,
        always: () => true,
        cancelled: () => false,
        contains: (items: string[], name: string) => items.includes(name),
        startsWith: (v: string, p: string) => v.startsWith(p),
        format: (p: string, v: string) => p.replace("{0}", v),
      },
      { codeGeneration: { strings: false, wasm: false } },
    );
    const field = (block: string, name: string) => {
      const line = block.split("\n").find((l) => l.startsWith(name + ": "));
      assert.ok(line, name);
      return line
        .slice(name.length + 2)
        .replace(/^&[\w-]+ /, "") // A YAML anchor.
        .replace(/\$\{\{ (.*?) \}\}/g, (_, expr: string) =>
          String(
            runInContext(
              expr
                .replaceAll(".labels.*.name", ".labels")
                .replace(/\.outputs\.([\w-]+)/g, '.outputs["$1"]'),
              context,
              { timeout: 100 },
            ),
          ),
        );
    };
    const job = (name: string) =>
      workflow.split("\n  " + name + ":\n")[1]!.split(/\n {2}[\w-]+:/)[0]!;
    const jobs = [];
    for (const name of JOBS) {
      const block = job(name);
      const deps =
        block.match(/^ {4}needs: (.*)$/m)?.[1]?.match(/[\w-]+/g) ?? [];
      const eligible =
        /^ {4}if: .*\b(always|cancelled)\(\)/m.test(block) ||
        deps.every((dep) => needs[dep]?.result === "success");
      const runs = eligible && field(block, "    if") === "true";
      needs[name] = { result: runs ? "success" : "skipped", outputs: {} };
      if (name === "plan" && runs) {
        needs.plan.outputs.reduced = field(block, "      reduced");
        for (const id of ["draft", "queue"] as const) {
          if (field(ciPlan.split(`id: ${id}`)[1]!, "      if") === "true")
            steps[id].outputs.passed = o.checksPassed ? "true" : "";
        }
        steps.plan.outputs["checks-and-lint-passed"] = field(
          ciPlan.split("checks-and-lint-passed:")[1]!,
          "    value",
        );
        needs.plan.outputs["checks-and-lint-passed"] = field(
          block,
          "      checks-and-lint-passed",
        );
      }
      if (runs) jobs.push(name);
    }
    const runs = (name: string) => field(stepOf(name), "      if") === "true";
    return {
      jobs,
      restore: runs("Restore the React Compiler results of main"),
      save: runs("Look for new React Compiler results"),
      title: field(workflow, "run-name"),
      group: field(workflow, "  group"),
      check: field(job("passed"), "    name"),
    };
  }

  test("a labelled draft runs the ready checks without cancelling a ready run", () => {
    const labels = ["remote-babysit"];
    const draft = runCi({ action: "synchronize", draft: true });
    const selected = runCi({
      action: "labeled",
      draft: true,
      label: "remote-babysit",
      labels,
    });
    const updated = runCi({ action: "synchronize", draft: true, labels });
    const ready = runCi({ action: "ready_for_review", labels });
    const push = runCi({ action: "push" });
    const queued = runCi({ action: "queue-push" });
    assert.match(workflow, /pull_request:\s+types:\s*\[[^\]]*\blabeled\b/);
    assert.deepEqual(draft.jobs, [
      ...JOBS.slice(0, 2),
      ...JOBS.slice(5, 9),
      "passed",
    ]);
    assert.equal(draft.check, "Draft checks passed");
    assert.deepEqual(ready.jobs, JOBS);
    assert.deepEqual(selected.jobs, ready.jobs);
    assert.equal(selected.title, "Draft CI");
    assert.deepEqual(updated, selected);
    const nonPr = ready.jobs.filter((j) => j !== "landing-evidence");
    assert.deepEqual(push.jobs, nonPr);
    assert.deepEqual(queued.jobs, nonPr);
    for (const r of [ready, selected, push, queued]) {
      assert.equal(r.check, "CI passed");
    }
    assert.equal(
      new Set([
        draft.group,
        selected.group,
        ready.group,
        push.group,
        queued.group,
      ]).size,
      5,
    );
  });

  test("only attempt 1 of a labelled in-repo ready PR or queue run reuses Checks and Lint", () => {
    const skip = (j: string[]) =>
      j.filter((x) => x !== "checks" && x !== "lint");
    const ready = {
      action: "ready_for_review",
      labels: ["remote-babysit"],
      checksPassed: true,
    };
    const full = runCi({ ...ready, checksPassed: false }).jobs;
    assert.deepEqual(runCi(ready).jobs, skip(full));
    for (const c of [
      { fork: true },
      { attempt: 2 },
      { labels: [] },
      { action: "synchronize", draft: true },
    ]) {
      assert.deepEqual(runCi({ ...ready, ...c }).jobs, full);
    }
    const qFull = runCi({ action: "queue-push" }).jobs;
    assert.deepEqual(
      runCi({ action: "queue-push", checksPassed: true }).jobs,
      skip(qFull),
    );
    for (const c of [
      { action: "queue-push", attempt: 2 },
      { action: "push" },
    ]) {
      assert.deepEqual(runCi({ ...c, checksPassed: true }).jobs, qFull);
    }
  });

  test("ignored labels cannot cancel CI or replace its required result", () => {
    for (const { draft, label } of [
      { draft: true, label: "other" },
      { draft: false, label: "other" },
      { draft: false, label: "remote-babysit" },
    ]) {
      const labels = ["remote-babysit", "other"];
      const active = runCi({ action: "synchronize", draft, labels });
      const ignored = runCi({
        action: "labeled",
        draft,
        labels,
        label,
      });
      assert.deepEqual(ignored.jobs, []);
      assert.notEqual(ignored.group, active.group);
      assert.notEqual(ignored.check, "CI passed");
      assert.notEqual(ignored.title, "Draft CI");
    }
  });

  test("the build job calls the action with the key of the plan job", () => {
    assert.match(
      workflow,
      /uses: \.\/\.github\/actions\/test-build\n +with:\n +key: \$\{\{ needs\.plan\.outputs\.build-key \}\}\n/,
    );
    assert.doesNotMatch(
      workflow,
      /cache\/save@.*\n +with:\n +path: \.cache\/e2e\/_build\n/,
    );
  });

  test("the test jobs restore the exact key and no older build", () => {
    const { jobs } = parse(workflow);
    for (const name of ["backend-tests", "browser-tests", "live-start"]) {
      const step = jobs[name].steps.find(
        (s: { name?: string }) => s.name === "Get the test build",
      );
      assert.match(step.uses, /^actions\/cache\/restore@/, name);
      assert.deepEqual(step.with, {
        path: ".cache/e2e/_build",
        key: "${{ needs.plan.outputs.build-key }}",
      });
    }
    assert.doesNotMatch(workflow, /restore-keys/);
  });

  test("older builds restore only on the first attempt", () => {
    const restore = stepOf("Restore an older test build");
    assert.match(restore, /if: \$\{\{ github\.run_attempt == 1 \}\}\n/);
    assert.match(restore, /key: \$\{\{ inputs\.key \}\}\n/);
    assert.match(
      restore,
      /restore-keys: \|\n +\$\{\{ steps\.prefixes\.outputs\.runtime \}\}\n +\$\{\{ steps\.prefixes\.outputs\.platform \}\}\n/,
    );
    assert.equal(action.match(/restore-keys/g)?.length, 2);
  });

  test("only main saves the React Compiler results, without older ones", () => {
    const folder = read(
      "client/build-config/plugins/react-babel-cache.ts",
    ).match(/cacheRoot = resolve\(repoRoot, "(.*)"\)/)![1]!;
    const restore = stepOf("Restore the React Compiler results of main");
    for (const action of ["push", "queue-push", "synchronize"]) {
      const first = runCi({ action });
      assert.equal(first.restore, action !== "push");
      assert.equal(first.save, action === "push");
      assert.equal(runCi({ action, attempt: 2 }).restore, false);
    }
    const look = stepOf("Look for new React Compiler results");
    assert.ok(look.includes(`[ -d ${folder} ]`));
    const save = stepOf("Save the React Compiler results on main");
    assert.match(
      save,
      /if: \$\{\{ steps\.react-compiler\.outputs\.new == 'true' \}\}\n/,
    );
    const keyOf = (step: string) => step.match(/^ +key: (.*)$/m)![1];
    assert.equal(keyOf(restore), keyOf(save));
    for (const step of [restore, save]) {
      assert.ok(step.includes(`path: ${folder}\n`));
    }
  });

  test("the prefixes cut the key after the platform and after the runtime hash", () => {
    const prefixes = stepOf("Make the prefixes of the older builds");
    const run = prefixes.slice(prefixes.indexOf("run: |"));
    const key = "e2e-build-Linux-X64-runtimehash-webhash";
    // Hosted runners pipe stdout.
    const bash = (script: string) => {
      const folder = mkdtempSync(path.join(os.tmpdir(), "test-build-key-"));
      const output = path.join(folder, "output");
      try {
        execFileSync("bash", ["-c", script], {
          env: { ...process.env, KEY: key, GITHUB_OUTPUT: output },
        });
        return readFileSync(output, "utf8");
      } finally {
        rmSync(folder, { recursive: true, force: true });
      }
    };
    const script = run
      .split("\n")
      .slice(1)
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith("#"))
      .join("\n");
    assert.equal(
      bash(script),
      "runtime=e2e-build-Linux-X64-runtimehash-\nplatform=e2e-build-Linux-X64-\nweb=webhash\n",
    );
  });

  test("the build drops old parts", () => {
    assert.match(
      stepOf("Build the backend and the web app"),
      /run: pnpm run e2e:ns build --no-old-parts\n/,
    );
  });

  test("the guard compares the built hashes with the key before the save", () => {
    const guard = stepOf("Check that the build matches the key");
    assert.match(guard, /build-key --built/);
    assert.match(guard, /"\$built" != "\$expected"/);
    assert.match(guard, /exit 1/);
    assert.ok(
      action.indexOf(guard) < action.indexOf("- name: Save the test build"),
    );
    assert.ok(
      action.indexOf("- name: Build the backend and the web app") <
        action.indexOf(guard),
    );
  });

  test("the save uses the exact key only", () => {
    const save = stepOf("Save the test build");
    assert.match(save, /uses: actions\/cache\/save@/);
    assert.match(save, /^ +key: \$\{\{ inputs\.key \}\}$/m);
    assert.doesNotMatch(save, /restore-keys/);
  });

  test("a change to the action runs the jobs that use the build", () => {
    const project = loadProjectCiInputs(repoRoot);
    for (const job of ["appTests", "browser", "liveStart"] as const) {
      assert.ok(
        matchesJobInput(job, ".github/actions/test-build/action.yml", project),
        job,
      );
    }
  });
});
