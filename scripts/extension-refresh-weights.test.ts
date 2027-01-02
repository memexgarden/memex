import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  buildWeightsDocument,
  collectReportPaths,
  extractReportFileSeconds,
  formatShardComparison,
  runRefreshWeights,
  weightsTargetPath,
} from "../testing/e2e/extension/refresh-weights.ts";

test("namespace reports reject stale shard totals per mode", (t) => {
  const root = mkdtempSync(join(tmpdir(), "weights-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const paths = { repoRoot: root, cwd: root };
  const discover = () =>
    collectReportPaths({ ...paths, namespace: "demo", inputs: [] });
  function report(profile: string) {
    const dir = join(
      root,
      "testing/e2e/.artifacts",
      `extension-demo-${profile}`,
    );
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "report.json"), "{}");
    return dir;
  }
  const inputs = [report("fresh"), report("shared-1of4")];
  report("other-shared-1of5");
  assert.equal(discover().length, 2);
  report("shared-1of5");
  assert.throws(discover, /shared.*4 and 5.*explicit.*clean/);
  assert.equal(collectReportPaths({ ...paths, inputs }).length, 2);
  report("fresh-1of2");
  assert.throws(discover, /fresh.*explicit.*clean/);
});

test("refresh-weights extracts passing file durations, averages across runs and excludes failures", () => {
  const extracted = extractReportFileSeconds([
    {
      run: {
        results: [
          {
            file: "testing/e2e/scenarios/extension/signed-in/add-note.e2e.ts",
            selected: true,
            status: "passed",
            attempts: [{ durationMs: 10_440 }, { durationMs: 5_000 }],
          },
          {
            file: "./scenarios/extension/signed-in/skipped-fast-fail.e2e.ts",
            selected: true,
            status: "skipped",
            attempts: [],
          },
          {
            file: "scenarios/extension/signed-in/partially-skipped.e2e.ts",
            selected: true,
            status: "passed",
            attempts: [{ durationMs: 3_000 }],
          },
          {
            file: "scenarios/extension/signed-in/partially-skipped.e2e.ts",
            selected: true,
            status: "skipped",
            attempts: [],
          },
          {
            file: "scenarios\\extension\\signed-in\\expected-fail.e2e.ts",
            selected: true,
            status: "passed",
            attempts: [{ durationMs: 12_360 }],
          },
          {
            file: "scenarios/extension/signed-in/broken.e2e.ts",
            selected: true,
            status: "passed",
            attempts: [{ durationMs: 4_000 }],
          },
          {
            file: "scenarios/extension/signed-in/broken.e2e.ts",
            selected: true,
            status: "failed",
            attempts: [{ durationMs: 30_000 }],
          },
          {
            file: "scenarios/extension/signed-in/interrupted.e2e.ts",
            selected: true,
            status: "interrupted",
            attempts: [{ durationMs: 9_000 }],
          },
          {
            file: "scenarios/extension/signed-in/unselected-fail.e2e.ts",
            selected: false,
            status: "failed",
            attempts: [{ durationMs: 99_000 }],
          },
          {
            file: "scenarios/web/other.e2e.ts",
            selected: true,
            status: "passed",
            attempts: [{ durationMs: 5_000 }],
          },
        ],
      },
    },
    {
      run: {
        results: [
          {
            file: "scenarios/extension/signed-in/add-note.e2e.ts",
            selected: true,
            status: "passed",
            attempts: [{ durationMs: 25_440 }],
          },
        ],
      },
    },
  ]);

  assert.deepEqual(extracted.seconds, {
    "scenarios/extension/signed-in/add-note.e2e.ts": 20.4,
    "scenarios/extension/signed-in/expected-fail.e2e.ts": 12.4,
  });
  assert.deepEqual(extracted.excluded, {
    "scenarios/extension/signed-in/broken.e2e.ts": ["failed"],
    "scenarios/extension/signed-in/interrupted.e2e.ts": ["interrupted"],
    "scenarios/extension/signed-in/partially-skipped.e2e.ts": ["skipped"],
    "scenarios/extension/signed-in/skipped-fast-fail.e2e.ts": ["skipped"],
  });
});

test("refresh-weights buildWeightsDocument supports full prune mode and merge mode", () => {
  const scenarioFiles = [
    "scenarios/extension/signed-in/a.e2e.ts",
    "scenarios/extension/signed-in/b.e2e.ts",
  ];
  const existing = {
    refresh: "existing note",
    seconds: {
      "scenarios/extension/signed-in/a.e2e.ts": 10,
      "scenarios/extension/signed-in/obsolete.e2e.ts": 20,
    },
  };

  const full = buildWeightsDocument({
    existing,
    measured: {
      "scenarios/extension/signed-in/a.e2e.ts": 12.5,
      "scenarios/extension/signed-in/b.e2e.ts": 40,
      "scenarios/extension/signed-in/obsolete.e2e.ts": 99,
    },
    scenarioFiles,
    merge: false,
  });
  assert.deepEqual(full.document, {
    refresh: "existing note",
    seconds: {
      "scenarios/extension/signed-in/a.e2e.ts": 12.5,
      "scenarios/extension/signed-in/b.e2e.ts": 40,
    },
  });
  assert.deepEqual(full.pruned, [
    "scenarios/extension/signed-in/obsolete.e2e.ts",
  ]);
  assert.deepEqual(full.missing, []);

  const merged = buildWeightsDocument({
    existing,
    measured: {
      "scenarios/extension/signed-in/b.e2e.ts": 40,
    },
    scenarioFiles,
    merge: true,
  });
  assert.deepEqual(merged.document.seconds, {
    "scenarios/extension/signed-in/a.e2e.ts": 10,
    "scenarios/extension/signed-in/b.e2e.ts": 40,
    "scenarios/extension/signed-in/obsolete.e2e.ts": 20,
  });
  assert.deepEqual(merged.pruned, []);
  assert.deepEqual(merged.missing, ["scenarios/extension/signed-in/a.e2e.ts"]);
});

test("refresh-weights isolates local and CI targets, defaults to dry-run, and refuses incomplete full writes", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "refresh-weights-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const extensionDir = join(dir, "testing/e2e/extension");
  const artifactsDir = join(dir, "testing/e2e/.artifacts");
  mkdirSync(extensionDir, { recursive: true });
  mkdirSync(join(artifactsDir, "extension-demo-shared-1of2"), {
    recursive: true,
  });
  mkdirSync(join(artifactsDir, "extension-demo-shared-2of2"), {
    recursive: true,
  });

  const scenarioFiles = [
    "scenarios/extension/signed-in/a.e2e.ts",
    "scenarios/extension/signed-in/b.e2e.ts",
    "scenarios/extension/signed-in/c.e2e.ts",
    "scenarios/extension/signed-in/d.e2e.ts",
    "scenarios/extension/signed-in/e.e2e.ts",
  ];
  const ciDoc = {
    refresh: "ci refresh",
    seconds: {
      "scenarios/extension/signed-in/a.e2e.ts": 20,
      "scenarios/extension/signed-in/b.e2e.ts": 20,
      "scenarios/extension/signed-in/c.e2e.ts": 20,
      "scenarios/extension/signed-in/d.e2e.ts": 20,
    },
  };
  const localDoc = {
    refresh: "local refresh",
    seconds: {
      "scenarios/extension/signed-in/a.e2e.ts": 20,
      "scenarios/extension/signed-in/b.e2e.ts": 20,
      "scenarios/extension/signed-in/c.e2e.ts": 20,
      "scenarios/extension/signed-in/d.e2e.ts": 20,
      "scenarios/extension/signed-in/obsolete.e2e.ts": 15,
    },
  };
  const ciPath = weightsTargetPath("ci", extensionDir);
  const localPath = weightsTargetPath("local", extensionDir);
  const ciRaw = `${JSON.stringify(ciDoc, null, 2)}\n`;
  const localRaw = `${JSON.stringify(localDoc, null, 2)}\n`;
  writeFileSync(ciPath, ciRaw, "utf8");
  writeFileSync(localPath, localRaw, "utf8");

  writeFileSync(
    join(artifactsDir, "extension-demo-shared-1of2/report.json"),
    JSON.stringify({
      run: {
        results: [
          {
            file: "scenarios/extension/signed-in/a.e2e.ts",
            selected: true,
            status: "passed",
            attempts: [{ durationMs: 22_000 }],
          },
          {
            file: "scenarios/extension/signed-in/b.e2e.ts",
            selected: true,
            status: "passed",
            attempts: [{ durationMs: 18_000 }],
          },
          {
            file: "scenarios/extension/signed-in/e.e2e.ts",
            selected: true,
            status: "passed",
            attempts: [{ durationMs: 82_000 }],
          },
        ],
      },
    }),
  );
  const shard2Path = join(
    artifactsDir,
    "extension-demo-shared-2of2/report.json",
  );
  writeFileSync(
    shard2Path,
    JSON.stringify({
      run: {
        results: [
          {
            file: "scenarios/extension/signed-in/c.e2e.ts",
            selected: true,
            status: "passed",
            attempts: [{ durationMs: 25_000 }],
          },
          {
            file: "scenarios/extension/signed-in/d.e2e.ts",
            selected: true,
            status: "failed",
            attempts: [{ durationMs: 10_000 }],
          },
        ],
      },
    }),
  );

  // Without --merge, a failed/missing file aborts and writes nothing.
  assert.throws(
    () =>
      runRefreshWeights({
        namespace: "demo",
        inputs: [],
        target: "local",
        merge: false,
        write: true,
        repoRoot: dir,
        cwd: dir,
        extensionDir,
        scenarioFiles,
      }),
    /Missing passing timings for 1 scenario file\(s\): scenarios\/extension\/signed-in\/d\.e2e\.ts/,
  );
  assert.equal(readFileSync(localPath, "utf8"), localRaw);
  assert.equal(readFileSync(ciPath, "utf8"), ciRaw);

  // With --merge and dry-run, preview is generated without modifying either file.
  const dryRun = runRefreshWeights({
    namespace: "demo",
    inputs: [],
    target: "local",
    merge: true,
    write: false,
    repoRoot: dir,
    cwd: dir,
    extensionDir,
    scenarioFiles,
  });
  assert.equal(dryRun.wrote, false);
  assert.match(dryRun.output, /Dry run for local weights/);
  assert.match(dryRun.output, /Shared shards \(4\):/);
  assert.match(dryRun.output, /Shared shards \(5\):/);
  assert.match(dryRun.output, /->/);
  assert.match(dryRun.output, /Δ/);
  assert.equal(readFileSync(localPath, "utf8"), localRaw);
  assert.equal(readFileSync(ciPath, "utf8"), ciRaw);

  // Now mark shard 2 passing and write local weights: prunes obsolete, never touches CI weights.json.
  writeFileSync(
    shard2Path,
    JSON.stringify({
      run: {
        results: [
          {
            file: "scenarios/extension/signed-in/c.e2e.ts",
            selected: true,
            status: "passed",
            attempts: [{ durationMs: 25_000 }],
          },
          {
            file: "scenarios/extension/signed-in/d.e2e.ts",
            selected: true,
            status: "passed",
            attempts: [{ durationMs: 30_000 }],
          },
        ],
      },
    }),
  );

  const localWrite = runRefreshWeights({
    namespace: "demo",
    inputs: [],
    target: "local",
    merge: false,
    write: true,
    repoRoot: dir,
    cwd: dir,
    extensionDir,
    scenarioFiles,
  });
  assert.equal(localWrite.wrote, true);
  assert.equal(readFileSync(ciPath, "utf8"), ciRaw);
  const updatedLocal = JSON.parse(readFileSync(localPath, "utf8")) as {
    seconds: Record<string, number>;
  };
  assert.deepEqual(updatedLocal.seconds, {
    "scenarios/extension/signed-in/a.e2e.ts": 22,
    "scenarios/extension/signed-in/b.e2e.ts": 18,
    "scenarios/extension/signed-in/c.e2e.ts": 25,
    "scenarios/extension/signed-in/d.e2e.ts": 30,
    "scenarios/extension/signed-in/e.e2e.ts": 82,
  });

  // Explicit --target ci writes only weights.json and leaves weights.local.json untouched.
  const localAfterWrite = readFileSync(localPath, "utf8");
  const ciWrite = runRefreshWeights({
    inputs: [artifactsDir],
    target: "ci",
    merge: true,
    write: true,
    repoRoot: dir,
    cwd: dir,
    extensionDir,
    scenarioFiles,
  });
  assert.equal(ciWrite.wrote, true);
  assert.equal(readFileSync(localPath, "utf8"), localAfterWrite);
  const updatedCi = JSON.parse(readFileSync(ciPath, "utf8")) as {
    seconds: Record<string, number>;
  };
  assert.equal(updatedCi.seconds["scenarios/extension/signed-in/e.e2e.ts"], 82);

  const comparison = formatShardComparison(
    ciDoc.seconds,
    updatedLocal.seconds,
    scenarioFiles,
    [4, 5],
  );
  assert.match(comparison, /Shared shards \(4\):/);
  assert.match(comparison, /Shared shards \(5\):/);
  assert.match(comparison, /max: .+ -> .+ \(Δ /);
  assert.match(comparison, /spread: .+ -> .+ \(Δ /);
});
