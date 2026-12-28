import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { mobileRoot } from "./deploy/release/mobile-closure.mjs";
import {
  CACHE_REL_DIR,
  readPassCache,
} from "./dev/local-mobile-review-plan.mjs";
import { git } from "./pr-ship-fixture.ts";

function reviewFixture(t: TestContext) {
  const root = mkdtempSync(path.join(os.tmpdir(), "mobile-pass-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = (name: string) => path.join(root, name);
  const write = (name: string, value: string) => {
    mkdirSync(path.dirname(file(name)), { recursive: true });
    writeFileSync(file(name), value);
  };
  const entry = "scripts/dev/local-mobile-review.mjs";
  const source = (name: string) =>
    path.resolve(import.meta.dirname, "..", name);
  git(root, "init", "--initial-branch=main");
  write(".gitignore", ".cache\nnode_modules\n");
  write(`${mobileRoot}/index.js`, "");
  write(`${mobileRoot}/src/main.ts`, "");
  write(`${mobileRoot}/app/index.ts`, "");
  git(root, "add", ".");
  git(root, "commit", "-m", "Start");
  write(`${mobileRoot}/index.js`, 'import "./src/main";\n');

  mkdirSync(file("scripts/dev"), { recursive: true });
  copyFileSync(source(entry), file(entry));
  for (const name of [
    "scripts/dev/local-mobile-review-plan.mjs",
    "scripts/dev/mobile-review-process.mjs",
    "scripts/deploy",
    "scripts/checks",
    "testing/e2e/scripts",
  ]) {
    mkdirSync(path.dirname(file(name)), { recursive: true });
    symlinkSync(source(name), file(name));
  }
  write(
    "scripts/dev/exclusive-job.mjs",
    `import { spawnSync } from "node:child_process";
     import { existsSync, renameSync } from "node:fs";
     export function scheduleExclusiveJob() {
       if (process.env.QUEUE === "started") return;
       if (process.env.QUEUE === "closed") throw new Error("Used the queue");
       if (existsSync("waiting.json")) renameSync("waiting.json", "${CACHE_REL_DIR}/passed.json");
       const { status } = spawnSync(process.execPath, process.argv.slice(1), {
         stdio: "inherit",
         env: { ...process.env, QUEUE: "started" },
       });
       process.exit(status);
     }`,
  );
  write(
    "node_modules/@expo/fingerprint/index.js",
    `exports.createFingerprintAsync = async (_, { platforms: [platform] }) => ({
       hash: require("node:fs").readFileSync(platform, "utf8"),
     });`,
  );
  write("ios", "ios native");
  write("android", "android native");
  write("node_modules/.bin/e2e", "");
  write("node_modules/.bin/agent-device", "");
  write(".cache/e2e/mobile/namespace.json", '{"baseUrl":"http://localhost"}');
  write(
    ".cache/e2e/mobile/.env",
    "STRIPE_SECRET_KEY=test\nMEMEX_PUBLISHABLE_KEY=test\n",
  );
  write(
    "scripts/dev/local-mobile-review-runner.mjs",
    `import { appendFileSync } from "node:fs";
     import { holdSignals, runCommand } from "./mobile-review-process.mjs";
     const cancelReview = 'process.kill(process.ppid, "SIGTERM"); setInterval(() => {}, 1000);';
     Object.defineProperty(process, "platform", { value: "darwin" });
     globalThis.fetch = async () => new Response("");
     export const preferredIosUdid = undefined;
     export const listSimulators = () => ({
       devices: { "iOS-19-0": [{ name: "iPhone", isAvailable: true }] },
     });
     export const detectAndroidAvd = () => process.env.AVD;
     export const ensureAppBuild = ({ platform }) => {
       appendFileSync("builds", platform + "\\n");
       if (process.env.FAIL === platform + "-build") throw new Error("No app");
       return { buildKey: platform };
     };
     export const runMobileE2e = async ({ repoRoot, platform }) => {
       if (process.env.FAIL === platform + "-throw") throw new Error("No device");
       if (process.env.FAIL === platform + "-cancel") {
         const { interrupted } = holdSignals();
         await runCommand(repoRoot, process.execPath, ["-e", cancelReview]);
         interrupted.throwIfAborted();
       }
       return process.env.FAIL === platform ? 7 : 0;
     };`,
  );

  function run({
    fail = "",
    args = [] as string[],
    noQueue = false,
    avd = "phone",
  } = {}) {
    write("builds", "");
    const result = spawnSync(
      process.execPath,
      [entry, "--base", "HEAD", ...args],
      {
        cwd: root,
        encoding: "utf8",
        env: {
          ...process.env,
          MEMEX_MOBILE_REVIEW_NAMESPACE: "mobile",
          MEMEX_MOBILE_REVIEW_FRESH: "",
          QUEUE: noQueue ? "closed" : "",
          FAIL: fail,
          AVD: avd,
        },
      },
    );
    const status = fail.includes("-") ? 1 : fail ? 7 : 0;
    assert.equal(result.status, status, result.stdout + result.stderr);
    return readFileSync(file("builds"), "utf8").split("\n").filter(Boolean);
  }
  const passes = () => readPassCache(file(CACHE_REL_DIR)).passes;
  const deferPass = () =>
    renameSync(file(`${CACHE_REL_DIR}/passed.json`), file("waiting.json"));
  return { run, write, passes, deferPass };
}

test("a cached pass and a dry run stay out of the phone queue", (t) => {
  const { run } = reviewFixture(t);
  assert.deepEqual(run({ noQueue: true, args: ["--dry-run"] }), []);
  assert.deepEqual(run(), ["ios", "android"]);
  assert.deepEqual(run({ noQueue: true }), []);
  assert.deepEqual(run({ args: ["--fresh"] }), ["ios", "android"]);
});

test("a pass recorded while waiting prevents a second run", (t) => {
  const { run, deferPass } = reviewFixture(t);
  run();
  deferPass();
  assert.deepEqual(run(), []);
});

test("an Android failure blocks review but keeps the iOS pass", (t) => {
  const { run, passes } = reviewFixture(t);
  assert.deepEqual(run({ fail: "android" }), ["ios", "android"]);
  assert.deepEqual(passes(), {});
  assert.deepEqual(run({ fail: "android" }), ["android"]);
  assert.deepEqual(run(), ["android"]);
  assert.equal(Object.keys(passes()).length, 1);
  assert.deepEqual(run({ noQueue: true }), []);
});

test("Android still runs after an iOS failure and a fresh failure replaces a pass", (t) => {
  const { run, passes } = reviewFixture(t);
  run();
  assert.deepEqual(run({ fail: "ios", args: ["--fresh"] }), ["ios", "android"]);
  assert.deepEqual(passes(), {});
  assert.deepEqual(run(), ["ios"]);
});

for (const [name, fail] of [
  ["the iOS app cannot be built", "ios-build"],
  ["no iPhone simulator can be leased", "ios-throw"],
] as const) {
  test(`Android still runs when ${name}`, (t) => {
    const { run, passes } = reviewFixture(t);
    assert.deepEqual(run({ fail }), ["ios", "android"]);
    assert.deepEqual(passes(), {});
    assert.deepEqual(run(), ["ios"]);
  });
}

test("a cancelled iOS run does not start Android", (t) => {
  const { run } = reviewFixture(t);
  assert.deepEqual(run({ fail: "ios-cancel" }), ["ios"]);
});

test("native changes invalidate one pass and shared changes invalidate both", (t) => {
  const { run, write } = reviewFixture(t);
  run();
  write("android", "changed");
  assert.deepEqual(run(), ["android"]);
  write("ios", "changed");
  assert.deepEqual(run(), ["ios"]);
  for (const name of [
    `${mobileRoot}/src/main.ts`,
    "client/touchpoints/web/mobile-saved-page-main.tsx",
    "testing/e2e/mobile/other.e2e.ts",
    "testing/e2e/fixtures-backend.ts",
  ]) {
    write(name, "// changed\n");
    assert.deepEqual(run(), ["ios", "android"], name);
  }
});

test("an iOS-only pass cannot cover Android when it becomes available", (t) => {
  const { run } = reviewFixture(t);
  assert.deepEqual(run({ avd: "" }), ["ios"]);
  assert.deepEqual(run({ fail: "android" }), ["android"]);
  assert.deepEqual(run(), ["android"]);
});

test("a whole-review record alone gives no platform a pass", (t) => {
  const { run, write, passes } = reviewFixture(t);
  run();
  write(`${CACHE_REL_DIR}/passed.json`, JSON.stringify({ passes: passes() }));
  assert.deepEqual(run(), ["ios", "android"]);
});
