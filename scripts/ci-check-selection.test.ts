import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { limitCheckWorkers } from "./checks/local-workers.mjs";
import { leftOutChecks } from "./ci/left-out-checks.mjs";

const { scripts } = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8"),
) as { scripts: Record<string, string> };

function notRun(names: string[]): string[] {
  const [, pattern] = /"\/(.+)\/"/.exec(scripts["ci:checks:fast"] ?? "") ?? [];
  assert.ok(pattern, "ci:checks:fast has no script regex");
  const selected = new RegExp(pattern);
  return names.filter(
    (name) => name.startsWith("check:") && !selected.test(name),
  );
}

test("each check:* script runs in CI or has a reason not to", () => {
  // An entry for a removed script, or for one that runs, fails here too.
  assert.deepEqual(
    notRun(Object.keys(scripts)).sort(),
    Object.keys(leftOutChecks).sort(),
    "Make the regex of ci:checks:fast and scripts/ci/left-out-checks.mjs agree.",
  );
  for (const [name, reason] of Object.entries(leftOutChecks)) {
    assert.ok(reason.trim(), `${name} needs a reason`);
  }
});

test("the regex selects new checks and their tests, not other second parts", () => {
  assert.deepEqual(
    notRun([
      "check:new",
      "check:new:tests",
      "check:new:watch",
      "check:new:all",
    ]),
    ["check:new:watch", "check:new:all"],
  );
});

test("ci:checks runs the fast checks and the affected script tests", () => {
  assert.equal(
    scripts["ci:checks"],
    "pnpm run ci:checks:fast && pnpm run test:scripts:affected",
  );
  assert.equal(
    scripts["test:scripts:affected"],
    `${scripts["test:scripts"]} --affected`,
  );
});

test("local compiler limits respect explicit settings and leave CI alone", () => {
  const local: NodeJS.ProcessEnv = { DEV_LOCAL_WORKERS: "2" };
  limitCheckWorkers(local);
  assert.equal(local.GOMAXPROCS, "2");
  assert.equal(local.MEMEX_REACT_COMPILER_WORKERS, "2");
  for (const env of [
    { CI: "true" },
    { DEV_SLOT_BYPASS: "1" },
    { GOMAXPROCS: "1", MEMEX_REACT_COMPILER_WORKERS: "3" },
  ]) {
    const before = { ...env };
    limitCheckWorkers(env);
    assert.deepEqual(env, before);
  }
});
