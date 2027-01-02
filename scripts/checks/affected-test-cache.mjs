// Per-file incremental pass cache for `scripts/checks/check-affected.mjs`.
// Reuses the existing test selector (`createSelector` / `snapshotOf`) to check
// whether each saved file pass at commit C is still valid at HEAD.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import {
  extractRuntimeSpecifiers,
  resolveSpecifier,
} from "../check-app-test-inputs.ts";
import { snapshotOf } from "../ci/plan-tests.ts";
import {
  evaluateStepEvents,
  mergeUnitTestResults,
  writeJsonRecord,
} from "./affected-vitest-events.mjs";

export const RECORD_VERSION = 1;

const SCRIPT_REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const COMMIT_SHA = /^[0-9a-f]{40}$/;

// Any change to these scripts or selection rules invalidates saved records.
const CHECKER_FILES = [
  "scripts/checks/affected-workspaces.mjs",
  "scripts/checks/check-affected.mjs",
  "scripts/checks/affected-test-cache.mjs",
  "scripts/checks/affected-vitest-events.mjs",
  "scripts/checks/affected-vitest-reporter.mjs",
  "scripts/checks/local-workers.mjs",
  "scripts/checks/remote-client-tests.mjs",
  "scripts/checks/run-affected-step.mjs",
  "scripts/checks/uncommitted-work.mjs",
  "scripts/checks/publication-base.ts",
  "scripts/ci/plan-tests.ts",
  "scripts/ci/test-selection.ts",
  "scripts/ci/test-graph.ts",
  "scripts/ci/job-inputs.ts",
  "scripts/ci/input-references.ts",
  "scripts/ci-inputs.ts",
  "scripts/ci-inputs.project.json",
  "scripts/check-app-test-inputs.ts",
];

const isPlainObject = (value) =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export function testPassesRecordPath(root) {
  const rel = execFileSync(
    "git",
    [
      "-c",
      "core.quotePath=false",
      "rev-parse",
      "--git-path",
      "affected-test-passes.json",
    ],
    { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  ).trim();
  return path.resolve(root, rel);
}

/** Hashes the check and test-selection scripts so any edit invalidates saved passes. */
export function computeCheckerHash(root) {
  const hash = createHash("sha256").update(`v${RECORD_VERSION}\n`);
  for (const rel of CHECKER_FILES) {
    const localPath = path.join(root, rel);
    const scriptPath = path.join(SCRIPT_REPO_ROOT, rel);
    const target = existsSync(localPath)
      ? localPath
      : existsSync(scriptPath)
        ? scriptPath
        : undefined;
    hash.update(`${rel}\0`);
    hash.update(target ? readFileSync(target) : "<missing>");
    hash.update("\0");
  }
  return hash.digest("hex");
}

export function isValidPassRecord(
  saved,
  { head, base, checkerHash, nodeVersion = process.version },
) {
  return Boolean(
    isPlainObject(saved) &&
    saved.version === RECORD_VERSION &&
    saved.nodeVersion === nodeVersion &&
    saved.checkerHash === checkerHash &&
    saved.head === head &&
    saved.base === base,
  );
}

function validateSuiteRecord(value) {
  if (!isPlainObject(value) || !isPlainObject(value.passed)) return false;
  for (const [file, entry] of Object.entries(value.passed)) {
    if (
      !file ||
      !isPlainObject(entry) ||
      typeof entry.commit !== "string" ||
      !COMMIT_SHA.test(entry.commit)
    ) {
      return false;
    }
    if (entry.passedAt !== undefined && typeof entry.passedAt !== "string") {
      return false;
    }
  }
  if (
    value.failed !== undefined &&
    (!Array.isArray(value.failed) ||
      !value.failed.every((f) => typeof f === "string" && f.length > 0))
  ) {
    return false;
  }
  return true;
}

export function readTestPassesRecord(
  file,
  { checkerHash, nodeVersion = process.version },
) {
  if (!existsSync(file)) {
    return { record: undefined, status: "missing", reason: undefined };
  }
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return {
      record: undefined,
      status: "corrupt",
      reason: "saved record unreadable",
    };
  }
  if (!isPlainObject(parsed)) {
    return {
      record: undefined,
      status: "corrupt",
      reason: "saved record unreadable",
    };
  }
  if (parsed.version !== RECORD_VERSION) {
    return {
      record: undefined,
      status: "invalidated",
      reason: "record format changed",
    };
  }
  if (parsed.nodeVersion !== nodeVersion) {
    return {
      record: undefined,
      status: "invalidated",
      reason: `Node version changed (${String(parsed.nodeVersion ?? "unknown")} -> ${nodeVersion})`,
    };
  }
  if (parsed.checkerHash !== checkerHash) {
    return {
      record: undefined,
      status: "invalidated",
      reason: "check scripts changed",
    };
  }
  if (
    !isPlainObject(parsed.suites) ||
    !Object.values(parsed.suites).every(validateSuiteRecord)
  ) {
    return {
      record: undefined,
      status: "corrupt",
      reason: "saved record unreadable",
    };
  }
  return { record: parsed, status: "ok", reason: undefined };
}

const writeTestPassesRecord = writeJsonRecord;

function commitExists(root, commit) {
  const result = spawnSync("git", ["cat-file", "-e", `${commit}^{commit}`], {
    cwd: root,
    stdio: "ignore",
  });
  return result.status === 0;
}

function formatCommitCounts(counts, verb, reasonsMap) {
  const entries = [...counts.entries()];
  if (!entries.length) return [];
  if (entries.length > 3) {
    const total = entries.reduce((sum, [, n]) => sum + n, 0);
    return [`${total} ${verb} since ${entries.length} commits`];
  }
  return entries.map(([commit, n]) => {
    const short = commit.slice(0, 7);
    const reason = reasonsMap?.get(commit);
    return reason
      ? `${n} ${verb} since ${short}: ${reason}`
      : `${n} ${verb} since ${short}`;
  });
}

function formatSuiteLine({
  suite,
  total,
  runCount,
  reusedCount,
  reasons,
  wholeReason,
}) {
  if (wholeReason) {
    return `${suite}: ${runCount} of ${total} test files run (${wholeReason})`;
  }
  if (runCount === 0) {
    return `${suite}: 0 of ${total} test files run; ${reusedCount} passed already`;
  }
  if (reusedCount === 0 && reasons.length === 0) {
    return `${suite}: ${runCount} of ${total} test files run`;
  }
  const detail = reasons.length ? ` (${reasons.join(", ")})` : "";
  return `${suite}: ${runCount} of ${total} test files run${detail}; ${reusedCount} passed already`;
}

/**
 * Filters branch-selected unit test files against saved per-file passes.
 * Uses the existing `select` and `snapshotOf` on `C -> HEAD` for each pass commit C.
 */
export function filterSuitesIncremental({
  root,
  head,
  headSnap,
  select,
  selectedBySuite,
  savedPasses,
  fresh = false,
  cleanBefore = true,
  recordStatus = "missing",
  recordReason = undefined,
}) {
  const remainingBySuite = new Map();
  const reusedBySuite = new Map();
  const suiteSummaries = [];

  const wholeReason = fresh
    ? "--fresh"
    : !cleanBefore
      ? "working tree dirty"
      : recordStatus === "corrupt" || recordStatus === "invalidated"
        ? recordReason
        : undefined;

  if (!savedPasses || wholeReason) {
    for (const [suite, files] of selectedBySuite) {
      if (!files.length) continue;
      remainingBySuite.set(suite, [...files]);
      reusedBySuite.set(suite, 0);
      suiteSummaries.push(
        formatSuiteLine({
          suite,
          total: files.length,
          runCount: files.length,
          reusedCount: 0,
          reasons: [],
          wholeReason,
        }),
      );
    }
    return { remainingBySuite, reusedBySuite, suiteSummaries };
  }

  const commitsNeeded = new Map();
  for (const [suite, files] of selectedBySuite) {
    const suiteData = savedPasses.suites?.[suite];
    if (!suiteData || !files.length) continue;
    const failedSet = new Set(suiteData.failed ?? []);
    for (const file of files) {
      if (failedSet.has(file)) continue;
      const commit = suiteData.passed?.[file]?.commit;
      if (!commit) continue;
      let suites = commitsNeeded.get(commit);
      if (!suites) {
        suites = new Set();
        commitsNeeded.set(commit, suites);
      }
      suites.add(suite);
    }
  }

  const selectionByCommit = new Map();
  for (const [commit, suites] of commitsNeeded) {
    const suiteList = [...suites];
    if (commit === head) {
      selectionByCommit.set(
        commit,
        new Map(suiteList.map((s) => [s, { full: false, tests: [] }])),
      );
      continue;
    }
    if (!commitExists(root, commit)) {
      selectionByCommit.set(commit, { missing: true });
      continue;
    }
    try {
      const beforeSnap = snapshotOf(root, commit, headSnap);
      selectionByCommit.set(commit, select(beforeSnap, suiteList));
    } catch {
      selectionByCommit.set(commit, { missing: true });
    }
  }

  for (const [suite, files] of selectedBySuite) {
    if (!files.length) continue;
    const suiteData = savedPasses.suites?.[suite];
    const passedMap = suiteData?.passed ?? {};
    const failedSet = new Set(suiteData?.failed ?? []);

    const toRun = [];
    let reusedCount = 0;
    let failedBefore = 0;
    let unrun = 0;
    let missingCommit = 0;
    const affectedByCommit = new Map();
    const fullByCommit = new Map();
    const fullReasonByCommit = new Map();

    for (const file of files) {
      if (failedSet.has(file)) {
        toRun.push(file);
        failedBefore += 1;
        continue;
      }
      const entry = passedMap[file];
      if (!entry) {
        toRun.push(file);
        unrun += 1;
        continue;
      }
      const commit = entry.commit;
      const commitRes = selectionByCommit.get(commit);
      if (!commitRes || commitRes.missing) {
        toRun.push(file);
        missingCommit += 1;
        continue;
      }
      const sel = commitRes.get(suite);
      if (!sel) {
        toRun.push(file);
        unrun += 1;
        continue;
      }
      if (sel.full) {
        toRun.push(file);
        fullByCommit.set(commit, (fullByCommit.get(commit) ?? 0) + 1);
        fullReasonByCommit.set(commit, sel.reason);
        continue;
      }
      if (sel.tests.includes(file)) {
        toRun.push(file);
        affectedByCommit.set(commit, (affectedByCommit.get(commit) ?? 0) + 1);
        continue;
      }
      reusedCount += 1;
    }

    if (toRun.length) remainingBySuite.set(suite, toRun);
    reusedBySuite.set(suite, reusedCount);

    const reasons = [];
    if (failedBefore) reasons.push(`${failedBefore} failed before`);
    reasons.push(...formatCommitCounts(affectedByCommit, "affected"));
    reasons.push(
      ...formatCommitCounts(fullByCommit, "invalidated", fullReasonByCommit),
    );
    if (missingCommit) reasons.push(`${missingCommit} pass commit missing`);
    if (
      unrun &&
      (reusedCount > 0 ||
        failedBefore > 0 ||
        affectedByCommit.size > 0 ||
        fullByCommit.size > 0 ||
        missingCommit > 0)
    ) {
      reasons.push(`${unrun} not run yet`);
    }

    suiteSummaries.push(
      formatSuiteLine({
        suite,
        total: files.length,
        runCount: toRun.length,
        reusedCount,
        reasons,
        wholeReason: undefined,
      }),
    );
  }

  return { remainingBySuite, reusedBySuite, suiteSummaries };
}

export function persistUnitTestOutcomes({
  root,
  outcomes,
  testPassesFile,
  priorRecord,
  fresh,
  checkerHash,
  head,
  trackedSet,
}) {
  const unitOutcomes = outcomes.filter((o) => Boolean(o.suite));
  if (!unitOutcomes.length) return { savedPassCount: 0, discardedSuites: [] };
  const stepResults = unitOutcomes.map((o) => evaluateStepEvents(o, { root }));
  const merged = mergeUnitTestResults({
    priorRecord,
    fresh,
    recordVersion: RECORD_VERSION,
    checkerHash,
    head,
    trackedSet,
    stepResults,
  });
  writeTestPassesRecord(testPassesFile, merged.record);
  return {
    savedPassCount: merged.savedPassCount,
    discardedSuites: merged.discardedSuites,
  };
}

export function buildRecordedSteps(outcomes, plan) {
  const steps = outcomes.map(({ name, durationMs }) => ({
    name,
    durationMs: Math.round(durationMs),
  }));
  for (const [suite, count] of plan.reusedBySuite) {
    if (count > 0 && !(plan.remainingBySuite.get(suite)?.length > 0)) {
      const total = plan.selectedBySuite.get(suite)?.length ?? count;
      steps.push({
        name: `test:${suite} (0/${total}, ${count} reused)`,
        durationMs: 0,
      });
    }
  }
  return steps;
}

const MOBILE = "client/touchpoints/mobile/";
const EXTS = [".ts", ".tsx", ".mts", ".mjs", ".js", ".jsx", ".cjs", ".json"];

function expandImport(from, spec, tracked) {
  const hit = resolveSpecifier(from, spec, tracked);
  if (hit) return hit;
  let base;
  if (spec === "memex-sdk") base = "client/touchpoints/sdk/index.ts";
  else if (spec.startsWith("@/functions/"))
    base = `server/src/functions/${spec.slice(12)}`;
  else if (spec.startsWith("@/")) base = `client/src/${spec.slice(2)}`;
  else if (spec.startsWith("~common/"))
    base = `server/src/common/${spec.slice(8)}`;
  else if (spec.startsWith("~/")) {
    const home = from.startsWith(MOBILE)
      ? `${MOBILE}src/`
      : from.startsWith("server/")
        ? "server/src/"
        : "client/src/";
    base = home + spec.slice(2);
  } else return undefined;
  base = path.posix.normalize(base);
  if (tracked.has(base)) return base;
  const stem = base.replace(/\.(?:[cm]?js|jsx)$/, "");
  for (const ext of EXTS) {
    if (tracked.has(stem + ext)) return stem + ext;
    if (tracked.has(`${stem}/index${ext}`)) return `${stem}/index${ext}`;
  }
  return undefined;
}

/** Selects changed tests plus tests that directly import a changed file. */
export function directImportingTests({
  root,
  candidates,
  changedFiles,
  trackedSet,
  read,
}) {
  const changed = new Set(changedFiles);
  if (!changed.size) return [];
  const known = new Set([...trackedSet, ...changedFiles]);
  const out = [];
  for (const file of candidates) {
    if (!existsSync(path.join(root, file))) continue;
    if (changed.has(file)) {
      out.push(file);
      continue;
    }
    const src = read(file);
    const hit = extractRuntimeSpecifiers(src).some((s) => {
      const target = expandImport(file, s, known);
      return Boolean(target && changed.has(target));
    });
    if (hit) out.push(file);
  }
  return out.sort();
}

export function formatReusedBreakdown(reusedMapOrObj) {
  const entries =
    reusedMapOrObj instanceof Map
      ? [...reusedMapOrObj.entries()]
      : Object.entries(reusedMapOrObj ?? {});
  const nonZero = entries.filter(([, count]) => count > 0);
  const total = nonZero.reduce((sum, [, count]) => sum + count, 0);
  const breakdown = nonZero
    .map(([suite, count]) => `${suite}: ${count}`)
    .join(", ");
  return { total, breakdown, map: Object.fromEntries(nonZero) };
}
