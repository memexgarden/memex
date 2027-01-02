import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { withFolderLock } from "../testing/e2e/scripts/folder-lock.mjs";
import { runShards } from "./dev/local-mobile-review-runner.mjs";
import { ensureQuickBoot, reviewAvd } from "./dev/mobile-quick-boot.mjs";
import {
  reviewResults,
  reviewSelection,
  reviewWorkers,
} from "./dev/mobile-review-results.mjs";

const machine = { cores: 12, memory: 32 * 1024 ** 3, load: 2, free: 55 };

test("the device limit drops when the machine is busy", (t) => {
  const old = process.env.MEMEX_MOBILE_REVIEW_WORKERS;
  delete process.env.MEMEX_MOBILE_REVIEW_WORKERS;
  t.after(() => {
    if (old !== undefined) process.env.MEMEX_MOBILE_REVIEW_WORKERS = old;
  });
  assert.equal(reviewWorkers(machine), 3);
  const options = { ...machine, requested: "3" };
  assert.equal(reviewWorkers(options), 3);
  assert.equal(reviewWorkers({ ...options, load: 12 }), 1);
  assert.equal(reviewWorkers({ ...options, free: 24 }), 1);
  assert.equal(reviewWorkers({ ...options, cores: 8 }), 2);
  assert.equal(reviewWorkers({ ...options, requested: "1" }), 1);
  assert.throws(() => reviewWorkers({ ...options, requested: "0" }));
});

interface Pair {
  target: string;
  titlePath: string[];
  file: string;
  source: { line: number };
}

const platform = "ios";
const buildKey = "ios";
const { pairs } = JSON.parse(
  execFileSync(
    "node_modules/.bin/e2e",
    [
      "list",
      "--config",
      "e2e.memex-mobile.config.ts",
      "--reporter",
      "json",
      "testing/e2e/mobile/auth/first-launch-sign-in.e2e.ts",
    ],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        E2E_MOBILE_PLATFORM: platform,
        E2E_MOBILE_PROVIDER: "testing/e2e/mobile/local-device-provider.ts",
        E2E_MOBILE_APP_ID: "garden.memex.go.main",
      },
    },
  ),
) as { pairs: Pair[] };

function result(pair: Pair, status = "passed", repeat = 0) {
  return {
    ...pair,
    targetId: platform,
    selected: true,
    status,
    repeat,
    attempts: [{ status, cleanup: "complete", secondaryErrors: [] }],
  };
}

function shard(results: ReturnType<typeof result>[], output = "ios") {
  const failed = results.filter((r) =>
    ["failed", "timed-out"].includes(r.status),
  ).length;
  const code = failed ? 1 : 0;
  return {
    code,
    output,
    run: {
      results,
      status: failed ? "failed" : "passed",
      exitCode: code,
      errors: [],
      summary: {
        selected: results.length,
        executed: results.length,
        failed,
        passed: results.length - failed,
      },
    },
  };
}

test("a sibling test in the same file stays passed and all three repeats must pass", () => {
  const first = pairs[0]!;
  const second = pairs[1]!;
  const selection = reviewSelection({
    platform,
    pairs,
    buildKey,
    previous: undefined,
  });
  const failed = reviewResults({
    platform,
    selection,
    buildKey,
    shards: [
      shard([result(first)]),
      shard([result(second, "failed")], "first-failure"),
    ],
  });
  assert.equal(failed.code, 1);
  const retry = reviewSelection({
    platform,
    pairs,
    buildKey,
    previous: failed.partial,
  });
  assert.deepEqual(retry.pending, [second]);
  assert.equal(retry.repeats, 3);
  const attempts = [0, 1, 2].map((i) => result(second, "passed", i));
  const finish = (results: typeof attempts) =>
    reviewResults({
      platform,
      selection: retry,
      buildKey,
      shards: [shard(results, "next")],
    });
  assert.throws(() => finish(attempts.slice(1)), /Missing/);
  assert.throws(() => finish([attempts[0]!, ...attempts]), /Unexpected/);
  const mixed = finish([
    attempts[0]!,
    result(second, "failed", 1),
    attempts[2]!,
  ]);
  assert.equal(mixed.code, 1);
  assert.equal(mixed.partial?.firstFailure, "first-failure");
  assert.equal(finish(attempts).code, 0);
  assert.equal(finish(attempts).firstFailure, "first-failure");
  assert.deepEqual(
    reviewSelection({
      platform,
      pairs,
      buildKey: "different",
      previous: failed.partial,
    }).pending,
    pairs,
  );
});

test("no platform pass for missing, duplicate, interrupted or inconsistent shard reports", () => {
  const selection = reviewSelection({
    platform,
    pairs,
    buildKey,
    previous: undefined,
  });
  const [a, b] = pairs.map((pair) => result(pair));
  const finish = (...shards: ReturnType<typeof shard>[]) =>
    reviewResults({ platform, selection, buildKey, shards });
  assert.throws(() => finish(shard([a!])), /Missing/);
  assert.throws(() => finish(shard([a!]), shard([a!])), /Unexpected/);
  for (const status of ["skipped", "interrupted", "flaky"])
    assert.throws(
      () => finish(shard([a!, result(pairs[1]!, status)])),
      /Unexpected/,
    );
  const dirty = result(pairs[0]!);
  dirty.attempts[0]!.cleanup = "failed";
  assert.throws(() => finish(shard([dirty, b!])), /Unexpected/);
  assert.throws(
    () => finish(shard([{ ...a!, targetId: "android" }, b!])),
    /Unexpected/,
  );
  const broken = shard([a!, b!]);
  broken.code = 1;
  assert.throws(() => finish(broken), /Incomplete/);
  assert.equal(finish(shard([a!]), shard([b!])).code, 0);
});

test("a device failure in one test keeps only its sibling's pass", () => {
  const selection = reviewSelection({
    platform,
    pairs,
    buildKey,
    previous: undefined,
  });
  const report = shard([result(pairs[0]!, "failed"), result(pairs[1]!)]);
  report.code = report.run.exitCode = 3;
  report.run.status = "error";
  const finish = () =>
    reviewResults({ platform, selection, buildKey, shards: [report] });
  assert.throws(finish, /Incomplete/);
  const error = { code: "ENGINE_FAILURE", phase: "body" };
  Object.assign(report.run.results[0]!.attempts[0]!, { error });
  const failure = finish();
  assert.equal(failure.code, 3);
  assert.equal(failure.partial?.passed.length, 1);
  error.phase = "teardown";
  assert.throws(finish, /Incomplete/);
});

test("Quick Boot prepares one private snapshot and rejects incomplete preparation", async (t) => {
  const home = mkdtempSync(path.join(tmpdir(), "review-avd-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const sdk = path.join(home, "sdk");
  const options = { home, sdk, arch: "arm64" as const };
  assert.equal(reviewAvd(options), null);
  const image = path.join(
    sdk,
    "system-images/android-36/google_apis/arm64-v8a",
  );
  for (const dir of [image, path.join(sdk, "emulator")]) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "source.properties"), "v1");
  }
  writeFileSync(path.join(image, "system.img"), "");
  const device = reviewAvd(options)!;
  assert.ok(device.root.startsWith(path.join(home, ".cache") + path.sep));
  await assert.rejects(
    ensureQuickBoot(device, async () => {}),
    /did not save/,
  );
  await withFolderLock(device.root + ".lock", async () => {
    await assert.rejects(
      ensureQuickBoot(device, async () => assert.fail(), AbortSignal.abort()),
      { name: "AbortError" },
    );
  });
  let saves = 0;
  const prepare = async () => {
    saves++;
    const dir = path.join(device.dir, "snapshots", "default_boot");
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "snapshot.pb"), "ready");
  };
  await Promise.all([
    ensureQuickBoot(device, prepare),
    ensureQuickBoot(device, prepare),
  ]);
  assert.equal(saves, 1);
  writeFileSync(path.join(image, "source.properties"), "v2");
  assert.notEqual(reviewAvd(options)!.root, device.root);
});

test("a timeout keeps sibling passes and needs three successful repeats", () => {
  const input = { platform, pairs, buildKey };
  const selection = reviewSelection({ ...input, previous: undefined });
  const timeout = result(pairs[1]!, "timed-out");
  const report = shard([result(pairs[0]!), timeout]);
  const failed = reviewResults({
    platform,
    selection,
    buildKey,
    shards: [report],
  });
  assert.equal(failed.code, 1);
  const retry = reviewSelection({ ...input, previous: failed.partial });
  assert.deepEqual(retry.pending, [pairs[1]!]);
  assert.equal(retry.repeats, 3);
  timeout.attempts[0]!.cleanup = "failed";
  assert.throws(
    () => reviewResults({ platform, selection, buildKey, shards: [report] }),
    /Unexpected/,
  );
});

test("the first failure follows attempt time, even when the second simulator fails first", () => {
  const selection = reviewSelection({
    platform,
    pairs,
    buildKey,
    previous: undefined,
  });
  const failures = pairs.map((pair, i) => {
    const failed = result(pair, "failed");
    Object.assign(failed.attempts[0]!, {
      startedAt: new Date(1000 * i).toISOString(),
      durationMs: i === 0 ? 3000 : 500,
    });
    return shard([failed], "device-" + i);
  });
  const outcome = reviewResults({
    selection,
    platform,
    buildKey,
    shards: failures,
  });
  assert.equal(outcome.firstFailure, "device-1");
  assert.equal(outcome.partial?.firstFailure, "device-1");
});

test("passing shards are removed and the original failure summary still opens its evidence after another run", async (t) => {
  const repoRoot = mkdtempSync(path.join(tmpdir(), "phone-evidence-"));
  t.after(() => rmSync(repoRoot, { recursive: true, force: true }));
  // The external runner embeds the project-relative output path in its summary.
  writeFileSync(
    path.join(repoRoot, "run"),
    `
    const fs = require("node:fs");
    const dir = process.argv[process.argv.indexOf("--output") + 1];
    fs.mkdirSync(dir, {recursive: true});
    const device = process.env.E2E_MOBILE_DEVICE_ID;
    const run = JSON.parse(process.env.REPORTS)[device];
    fs.writeFileSync(device + ".txt", dir);
    const log = dir + "/device.log";
    fs.writeFileSync(log, process.env.MESSAGE);
    fs.writeFileSync(dir + "/summary.md", "Evidence: " + log);
    fs.writeFileSync(dir + "/report.json", JSON.stringify({run}));
    process.exitCode = run.exitCode;
  `,
  );
  const run = (message: string) =>
    runShards({
      input: {
        buildKey,
        repoRoot,
        platform,
        e2eBin: process.execPath,
        interrupted: new AbortController().signal,
        scenarios: [],
      },
      devices: [{ id: "passing" }, { id: "failing" }],
      env: {
        MESSAGE: message,
        REPORTS: JSON.stringify({
          passing: shard([result(pairs[0]!)]).run,
          failing: shard([result(pairs[1]!, "failed")]).run,
        }),
      },
      selection: reviewSelection({
        platform,
        pairs,
        buildKey,
        previous: undefined,
      }),
    });
  const original = await run("first failure");
  assert.equal(original.code, 1);
  const passed = readFileSync(path.join(repoRoot, "passing.txt"), "utf8");
  assert.equal(existsSync(path.join(repoRoot, passed)), false);
  assert.equal(
    original.firstFailure,
    readFileSync(path.join(repoRoot, "failing.txt"), "utf8"),
  );
  const next = await run("second failure");
  assert.equal(next.code, 1);
  const summary = readFileSync(
    path.join(repoRoot, original.firstFailure, "summary.md"),
    "utf8",
  );
  const evidence = summary.slice("Evidence: ".length);
  assert.equal(
    readFileSync(path.join(repoRoot, evidence), "utf8"),
    "first failure",
  );
});
