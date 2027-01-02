// Parses Vitest JSONL reporter streams and merges safe per-file test outcomes
// into the incremental pass record.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { AFFECTED_VITEST_REPORTER_PATH } from "./affected-vitest-reporter.mjs";

const isPlainObject = (value) =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function realPath(file) {
  const abs = path.resolve(file);
  try {
    return realpathSync(abs);
  } catch {
    const parent = path.dirname(abs);
    if (parent === abs) return abs;
    return path.join(realPath(parent), path.basename(abs));
  }
}

function normalizeRepoPath(raw, realRoot) {
  if (typeof raw !== "string" || !raw) return "";
  const rel = path.isAbsolute(raw)
    ? path.relative(realRoot, realPath(raw))
    : raw;
  return rel.split(path.sep).join("/");
}

/** Parses one Vitest step's JSONL event stream into passed/failed files and error flags. */
function parseVitestEventsFile(eventsFile, { root, expectedFiles }) {
  const realRoot = realPath(root);
  const expectedSet = new Set(expectedFiles);
  const passed = new Set();
  const failed = new Set();
  let unknownFailed = false;
  let observedUnhandledErrors = 0;
  let sawEnd = false;
  let endReason;
  let malformedLine = false;

  if (!eventsFile || !existsSync(eventsFile)) {
    return {
      passed,
      failed,
      unknownFailed,
      observedUnhandledErrors,
      sawEnd,
      endReason,
      malformedLine,
    };
  }

  const lines = readFileSync(eventsFile, "utf8")
    .split("\n")
    .filter((line) => line.trim().length > 0);
  for (const line of lines) {
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      malformedLine = true;
      continue;
    }
    if (!isPlainObject(event)) {
      malformedLine = true;
      continue;
    }
    if (
      typeof event.unhandledErrors === "number" &&
      event.unhandledErrors > 0
    ) {
      observedUnhandledErrors = Math.max(
        observedUnhandledErrors,
        event.unhandledErrors,
      );
    }
    if (event.type === "file") {
      const rel = normalizeRepoPath(event.file, realRoot);
      const errors = typeof event.errors === "number" ? event.errors : 0;
      const isFailed =
        event.state === "failed" || event.ok === false || errors > 0;
      const isPassed =
        // A cancelled run also reports the files that it never started as skipped.
        event.state === "passed" && event.ok === true && errors === 0;
      if (isFailed) {
        if (expectedSet.has(rel)) {
          failed.add(rel);
          passed.delete(rel);
        } else {
          unknownFailed = true;
        }
      } else if (isPassed && expectedSet.has(rel) && !failed.has(rel)) {
        passed.add(rel);
      }
    } else if (event.type === "end") {
      sawEnd = true;
      endReason = typeof event.reason === "string" ? event.reason : "unknown";
    }
  }

  return {
    passed,
    failed,
    unknownFailed,
    observedUnhandledErrors,
    sawEnd,
    endReason,
    malformedLine,
  };
}

/** Evaluates one executed Vitest step to decide which passes and failures are safe to record. */
export function evaluateStepEvents(outcome, { root }) {
  // GitHub names no files, so only a run without any failure proves its tests.
  if (outcome.isRemote) {
    const passed = new Set(outcome.code === 0 ? outcome.testFiles : []);
    return {
      suite: outcome.suite,
      passed,
      failed: new Set(),
      hasUnhandledError: outcome.code !== 0,
    };
  }
  const parsed = parseVitestEventsFile(outcome.eventsFile, {
    root,
    expectedFiles: outcome.testFiles ?? [],
  });
  const wasInterrupted = Boolean(
    outcome.interrupted ||
    outcome.signal === "SIGINT" ||
    outcome.signal === "SIGTERM" ||
    outcome.code === 130 ||
    outcome.code === 143 ||
    parsed.endReason === "interrupted",
  );
  const hasUnhandledError =
    parsed.malformedLine ||
    parsed.observedUnhandledErrors > 0 ||
    parsed.unknownFailed ||
    (!wasInterrupted && !parsed.sawEnd) ||
    (!wasInterrupted && outcome.code !== 0 && parsed.failed.size === 0);

  return {
    suite: outcome.suite,
    passed: hasUnhandledError ? new Set() : parsed.passed,
    failed: parsed.failed,
    hasUnhandledError,
  };
}

/** Merges per-step Vitest results into the persistent per-file pass record. */
export function mergeUnitTestResults({
  priorRecord,
  fresh = false,
  recordVersion,
  checkerHash,
  nodeVersion = process.version,
  head,
  trackedSet,
  stepResults,
  passedAt = new Date().toISOString(),
}) {
  const record =
    fresh || !priorRecord
      ? { version: recordVersion, nodeVersion, checkerHash, suites: {} }
      : structuredClone(priorRecord);
  record.version = recordVersion;
  record.nodeVersion = nodeVersion;
  record.checkerHash = checkerHash;
  if (!isPlainObject(record.suites)) record.suites = {};

  const bySuite = new Map();
  for (const res of stepResults) {
    if (!res.suite) continue;
    let list = bySuite.get(res.suite);
    if (!list) {
      list = [];
      bySuite.set(res.suite, list);
    }
    list.push(res);
  }

  let savedPassCount = 0;
  const discardedSuites = [];

  for (const [suite, results] of bySuite) {
    const suiteEntry = (record.suites[suite] ??= { passed: {}, failed: [] });
    const failedSet = new Set(suiteEntry.failed ?? []);
    const runFailed = new Set();
    const suiteHasUnhandledError = results.some((r) => r.hasUnhandledError);

    for (const res of results) {
      for (const file of res.failed) {
        runFailed.add(file);
        delete suiteEntry.passed[file];
        failedSet.add(file);
      }
    }

    if (suiteHasUnhandledError) {
      discardedSuites.push(suite);
    } else {
      for (const res of results) {
        for (const file of res.passed) {
          if (runFailed.has(file)) continue;
          suiteEntry.passed[file] = { commit: head, passedAt };
          failedSet.delete(file);
          savedPassCount += 1;
        }
      }
    }

    if (trackedSet) {
      for (const file of Object.keys(suiteEntry.passed)) {
        if (!trackedSet.has(file)) delete suiteEntry.passed[file];
      }
      for (const file of failedSet) {
        if (!trackedSet.has(file)) failedSet.delete(file);
      }
    }
    suiteEntry.failed = [...failedSet].sort();
  }

  return { record, savedPassCount, discardedSuites };
}

export function readJsonRecord(file) {
  try {
    return existsSync(file)
      ? JSON.parse(readFileSync(file, "utf8"))
      : undefined;
  } catch {
    return undefined;
  }
}

export function writeJsonRecord(file, record) {
  mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(temp, `${JSON.stringify(record, null, 2)}\n`);
  renameSync(temp, file);
}

export function buildVitestSteps({
  root,
  selectedBySuite,
  remainingBySuite,
  testWorkers,
  mobilePrefix,
  providerRuntimePrefix,
}) {
  const steps = [];
  const abs = (list) => list.map((f) => path.join(root, f));
  const reporterArgs = [
    "--reporter=default",
    `--reporter=${AFFECTED_VITEST_REPORTER_PATH}`,
  ];
  const add = (suite, label, args, files, total, cliFiles, extra) => {
    if (!files.length) return;
    const count =
      files.length < total ? `${files.length}/${total}` : String(files.length);
    steps.push({
      name: `${label} (${count})`,
      suite,
      testFiles: files,
      command: "pnpm",
      args: [
        ...args,
        ...reporterArgs,
        `--maxWorkers=${testWorkers}`,
        ...cliFiles,
      ],
      ...extra,
    });
  };
  const clientFiles = remainingBySuite.get("client") ?? [];
  add(
    "client",
    "test:client",
    ["--filter", "client", "run", "test:run", "--fileParallelism"],
    clientFiles,
    selectedBySuite.get("client")?.length ?? clientFiles.length,
    abs(clientFiles),
  );
  const serverFiles = remainingBySuite.get("server-unit") ?? [];
  add(
    "server-unit",
    "test:server-unit",
    ["--filter", "server", "exec", "vitest", "run", "--silent=passed-only"],
    serverFiles,
    selectedBySuite.get("server-unit")?.length ?? serverFiles.length,
    serverFiles.map((f) => path.relative("server", f)),
    { needsServiceDeps: true },
  );
  const mp = remainingBySuite.get("mobile-provider") ?? [];
  const mpSelected = selectedBySuite.get("mobile-provider") ?? [];
  const commonFiles = mp.filter((f) => f.startsWith("common/src/"));
  add(
    "mobile-provider",
    "test:common",
    [
      "exec",
      "vitest",
      "run",
      "--config",
      "common/vitest.config.ts",
      "--silent=passed-only",
    ],
    commonFiles,
    mpSelected.filter((f) => f.startsWith("common/src/")).length,
    abs(commonFiles),
  );
  const mobileFiles = mp.filter((f) => f.startsWith(mobilePrefix));
  add(
    "mobile-provider",
    "test:mobile",
    ["--filter", "mobile", "run", "test:run"],
    mobileFiles,
    mpSelected.filter((f) => f.startsWith(mobilePrefix)).length,
    abs(mobileFiles),
  );
  const providerFiles = mp.filter((f) =>
    f.startsWith(`${providerRuntimePrefix}src/`),
  );
  add(
    "mobile-provider",
    "test:provider-runtime",
    [
      "--filter",
      "memex-provider-runtime",
      "exec",
      "vitest",
      "run",
      "--silent=passed-only",
    ],
    providerFiles,
    mpSelected.filter((f) => f.startsWith(`${providerRuntimePrefix}src/`))
      .length,
    abs(providerFiles),
  );
  return steps;
}

/** Assigns a unique JSONL events file to each unit test step in a temporary directory. */
export function attachUnitEventFiles(root, steps) {
  const unitSteps = steps.filter((s) => Boolean(s.suite));
  if (!unitSteps.length) return undefined;
  const dir = mkdtempSync(path.join(os.tmpdir(), "affected-vitest-"));
  for (const [index, step] of unitSteps.entries()) {
    const eventsFile = path.join(dir, `${index}-${step.suite}.jsonl`);
    step.eventsFile = eventsFile;
    step.env = {
      MEMEX_AFFECTED_EVENTS_FILE: eventsFile,
      MEMEX_AFFECTED_REPO_ROOT: root,
    };
  }
  return dir;
}
