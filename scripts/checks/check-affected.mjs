/* oxlint-disable no-console -- Check progress, per-step timings and failures go to the terminal. */
// Fast local affected checks for `pr:ship`, `pr:push` and `pr:ready draft`.
// Compares committed work from the merge-base with origin/main to HEAD.
// `--tests` (`pnpm run test:affected`) runs only the tests, for the files of the
// checkout. It saves their passes, but no pass that lets a push through.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync, rmSync } from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { loadProjectCiInputs, matchesJobInput } from "../ci-inputs.ts";
import { groupsOfChange } from "../ci/extension-inputs.ts";
import { snapshotOf, snapshotOfIndex } from "../ci/plan-tests.ts";
import { createSelector } from "../ci/test-selection.ts";
import { ripsawPath } from "../dev-slot-ripsaw.ts";
import { resolveLocalWorkers, withStallWatch } from "../dev-slot.ts";
import { runWithConcurrency } from "../run-ci-checks.ts";
import { mobileReviewInputs } from "../dev/local-mobile-review-plan.mjs";
import {
  RECORD_VERSION,
  buildRecordedSteps,
  computeCheckerHash,
  directImportingTests,
  filterSuitesIncremental,
  formatReusedBreakdown,
  isValidPassRecord,
  persistUnitTestOutcomes,
  readTestPassesRecord,
  testPassesRecordPath,
} from "./affected-test-cache.mjs";
import {
  attachUnitEventFiles,
  buildVitestSteps,
  readJsonRecord,
  writeJsonRecord,
} from "./affected-vitest-events.mjs";
import { affectedWorkspaces } from "./affected-workspaces.mjs";
import { limitCheckWorkers } from "./local-workers.mjs";
import { BaseError, findBase, mergeBase } from "./publication-base.ts";
import { REMOTE_TEST_LIMIT, UNAVAILABLE } from "./remote-client-tests.mjs";
import { runStep } from "./run-affected-step.mjs";
import { commitOfFiles, planFiles, testsOnly } from "./uncommitted-work.mjs";

const UNIT_SUITES = ["client", "server-unit", "mobile-provider"];
// Each takes at most two seconds, so they run for every change. GitHub runs them
// too, and a merge of main alone can break them.
const QUICK_CHECKS = [
  "check:file-size",
  "check:touched-file-size",
  "check:instructions",
  "check:template-paths",
  "check:app-test-inputs",
  "check:preinstall-imports",
  "check:style-guide",
  "check:black-box-coverage",
];
const LINTABLE = /\.(?:[cm]?[jt]sx?)$/;
const PROVIDER_RT = "server/services/railway/provider-runtime/";
const MOBILE = "client/touchpoints/mobile/";

const gitBuf = (root, args) =>
  execFileSync("git", ["-c", "core.quotePath=false", ...args], {
    cwd: root,
    maxBuffer: 1 << 29,
    stdio: ["ignore", "pipe", "pipe"],
  });
const gitText = (root, args) => gitBuf(root, args).toString("utf8").trim();
const headOf = (root) => gitText(root, ["rev-parse", "HEAD"]);
const gitLines = (root, args) =>
  gitBuf(root, args).toString("utf8").split("\0").filter(Boolean);
const fmtSec = (ms) => `${(ms / 1000).toFixed(1)}s`;

export const hasSqlMigrationChange = (files) =>
  files.some(
    (f) =>
      f.startsWith("server/database/migrations/") &&
      (f.endsWith(".sql") || f.endsWith("migration-order.json")),
  );

export { affectedWorkspaces, directImportingTests };

export const passRecordPath = (root) =>
  path.resolve(
    root,
    gitText(root, ["rev-parse", "--git-path", "affected-checks.json"]),
  );

export const readPassRecord = readJsonRecord;
export const writePassRecord = writeJsonRecord;

function unitTestSteps({
  root,
  base,
  head,
  changedFiles,
  trackedFiles,
  testWorkers,
  savedPasses,
  fresh = false,
  cleanBefore = true,
  recordStatus = "missing",
  recordReason = undefined,
  remoteClientTests = false,
}) {
  const notices = [];
  const project = loadProjectCiInputs(root);
  if (
    !changedFiles.length ||
    (!hasSqlMigrationChange(changedFiles) &&
      !changedFiles.some((f) => matchesJobInput("appTests", f, project)))
  ) {
    return {
      steps: [],
      notices,
      suiteSummaries: [],
      selectedBySuite: new Map(),
      remainingBySuite: new Map(),
      reusedBySuite: new Map(),
    };
  }
  const headSnap = snapshotOfIndex(root, head);
  const baseSnap = snapshotOf(root, base, headSnap);
  const { select, testsOf } = createSelector(root, headSnap);
  const selections = select(baseSnap, UNIT_SUITES);
  const trackedSet = new Set(trackedFiles);
  const selectedBySuite = new Map();
  const direct = (suite) =>
    directImportingTests({
      root,
      candidates: testsOf(suite),
      changedFiles,
      trackedSet,
      read: headSnap.read,
    });
  for (const suite of UNIT_SUITES) {
    const sel = selections.get(suite);
    if (!sel) continue;
    if (sel.full) {
      const narrow = direct(suite);
      notices.push(
        `${suite}: selection requested full suite (${sel.reason}); running ${narrow.length} directly affected test file(s) — GitHub runs the full ${suite} group.`,
      );
      if (narrow.length) selectedBySuite.set(suite, narrow);
    } else {
      const present = sel.tests.filter((f) => existsSync(path.join(root, f)));
      if (present.length) selectedBySuite.set(suite, present);
    }
  }
  // Incremental filtering runs before any suite-size or remote-execution split
  // so only remaining test files count toward execution limits.
  const { remainingBySuite, reusedBySuite, suiteSummaries } =
    filterSuitesIncremental({
      root,
      head,
      headSnap,
      select,
      selectedBySuite,
      savedPasses,
      fresh,
      cleanBefore,
      recordStatus,
      recordReason,
    });
  // `--local` of the publication commands keeps each test on this computer.
  const clientTests = remainingBySuite.get("client") ?? [];
  const isRemote =
    clientTests.length > 0 &&
    (remoteClientTests || clientTests.length > REMOTE_TEST_LIMIT) &&
    process.env.MEMEX_LOCAL_CHECKS !== "1";
  const localBySuite = new Map(remainingBySuite);
  // Without an answer from GitHub, the directly affected tests run here.
  if (isRemote && clientTests.length > REMOTE_TEST_LIMIT) {
    const near = new Set(direct("client"));
    localBySuite.set(
      "client",
      clientTests.filter((file) => near.has(file)),
    );
  }
  const steps = buildVitestSteps({
    root,
    selectedBySuite,
    remainingBySuite: localBySuite,
    testWorkers,
    mobilePrefix: MOBILE,
    providerRuntimePrefix: PROVIDER_RT,
  });
  const remoteStep = isRemote
    ? {
        name: `test:client on GitHub (${clientTests.length})`,
        suite: "client",
        testFiles: clientTests,
        isRemote: true,
        command: process.execPath,
        args: [
          "scripts/checks/remote-client-tests.mjs",
          "--base",
          base,
          ...clientTests,
        ],
        fallback: steps[0]?.suite === "client" ? steps.shift() : undefined,
      }
    : undefined;
  return {
    steps,
    remoteStep,
    notices,
    suiteSummaries,
    selectedBySuite,
    remainingBySuite,
    reusedBySuite,
  };
}

export function planAffectedChecks({
  root,
  base,
  head,
  changedFiles,
  trackedFiles,
  testWorkers = 2,
  savedPasses = undefined,
  fresh = false,
  cleanBefore = true,
  recordStatus = "missing",
  recordReason = undefined,
  remoteClientTests = false,
}) {
  const existing = changedFiles.filter((f) => existsSync(path.join(root, f)));
  const nodeStep = (name, script) => ({
    name,
    command: process.execPath,
    args: [script, "--base", base],
  });
  const { scripts } = JSON.parse(
    readFileSync(path.join(root, "package.json"), "utf8"),
  );
  const lightSteps = [
    nodeStep("secrets", "scripts/checks/check-secrets.ts"),
    ...(hasSqlMigrationChange(changedFiles)
      ? [nodeStep("migrations", "scripts/checks/check-sql-migrations.ts")]
      : []),
    nodeStep("effect", "scripts/check-effect.ts"),
    nodeStep("format", "scripts/checks/check-format.ts"),
    ...QUICK_CHECKS.filter((name) => scripts?.[name]).map((name) => ({
      name,
      command: "pnpm",
      args: ["run", name],
    })),
    ...(mobileReviewInputs(root, base).length
      ? [
          {
            name: "share receptor",
            command: process.execPath,
            args: ["scripts/checks/check-share-receptor-paths.mjs"],
          },
          nodeStep(
            "store release notes",
            "scripts/deploy/release/check-release-notes.mjs",
          ),
        ]
      : []),
  ];
  const heavySteps = [];
  const lintable = existing.filter((f) => LINTABLE.test(f));
  if (lintable.length) {
    heavySteps.push({
      name: "lint:files",
      command: "bash",
      args: ["scripts/checks/lint.sh", "files", ...lintable],
      shared: true,
    });
  }
  for (const script of affectedWorkspaces(changedFiles)) {
    heavySteps.push({
      name: script,
      command: "pnpm",
      args: ["run", script],
      shared: script !== "check:provider-runtime",
    });
  }
  const unit = unitTestSteps({
    root,
    base,
    head,
    changedFiles,
    trackedFiles,
    testWorkers,
    savedPasses,
    fresh,
    cleanBefore,
    recordStatus,
    recordReason,
    remoteClientTests,
  });
  heavySteps.push(...unit.steps);
  // Any change can remove the last use of an export or start a new unused one.
  if (
    lintable.length ||
    changedFiles.some((f) => /(?:^|\/)(?:package\.json|knip\.[^/]+)$/.test(f))
  ) {
    heavySteps.push({
      name: "check:knip",
      command: "pnpm",
      args: ["run", "check:knip"],
      shared: true,
    });
  }
  if (changedFiles.some((f) => f.startsWith("lint/"))) {
    heavySteps.push({
      name: "test:lint-rules",
      command: "pnpm",
      args: ["run", "test:lint-rules"],
      shared: true,
    });
  }
  if (changedFiles.some((f) => f.startsWith("scripts/"))) {
    heavySteps.push({
      name: "test:scripts:affected",
      command: "pnpm",
      args: ["run", "test:scripts:affected"],
      shared: true,
    });
  }
  return {
    base,
    head,
    changedFiles,
    trackedFiles,
    lightSteps,
    heavySteps,
    remoteStep: unit.remoteStep,
    notices: unit.notices,
    suiteSummaries: unit.suiteSummaries,
    selectedBySuite: unit.selectedBySuite,
    remainingBySuite: unit.remainingBySuite,
    reusedBySuite: unit.reusedBySuite,
  };
}

async function runCli() {
  const { values } = parseArgs({
    options: {
      base: { type: "string" },
      fresh: { type: "boolean", default: false },
      tests: { type: "boolean", default: false },
    },
  });
  const root = process.cwd();
  const baseInfo = findBase(
    root,
    process.env,
    values.base || process.env.MEMEX_PUBLISH_BASE || undefined,
  );
  const base = mergeBase(root, baseInfo.commit);
  if (!base) {
    throw new BaseError(
      `HEAD has no common commit with ${baseInfo.from} (${baseInfo.commit}).`,
    );
  }
  // The commit of the files that `--tests` runs stands for a clean checkout.
  const cleanBefore =
    values.tests || gitText(root, ["status", "--porcelain"]) === "";
  const checkerHash = computeCheckerHash(root);
  const recordFile = passRecordPath(root);
  const testPassesFile = testPassesRecordPath(root);
  if (!values.fresh && !values.tests && cleanBefore) {
    const head = headOf(root);
    const saved = readPassRecord(recordFile);
    if (isValidPassRecord(saved, { head, base, checkerHash })) {
      const names = (saved.steps ?? []).map((s) => s.name).join(", ");
      const reusedInfo = formatReusedBreakdown(saved.reused);
      const reusedNote =
        reusedInfo.total > 0
          ? ` (includes ${reusedInfo.total} earlier test file pass(es): ${reusedInfo.breakdown})`
          : "";
      console.log(
        `[affected] Reusing passed affected checks for ${head.slice(0, 12)} (base ${base.slice(0, 12)}): ${names || "none"}${reusedNote}.`,
      );
      return 0;
    }
  }
  // The push hook reads this pass, so it must not outlive a run that fails.
  if (!values.tests && readPassRecord(recordFile)?.head === headOf(root)) {
    rmSync(recordFile, { force: true });
  }
  const loadedPasses =
    !values.fresh && cleanBefore
      ? readTestPassesRecord(testPassesFile, { checkerHash })
      : { record: undefined, status: "missing", reason: undefined };
  const cap = Math.min(2, resolveLocalWorkers(process.env) ?? 2);
  const planCommit = (head) =>
    planAffectedChecks({
      root,
      base,
      head,
      changedFiles: gitLines(root, [
        "diff",
        "--name-only",
        "--no-renames",
        "-z",
        base,
        head,
      ]),
      trackedFiles: gitLines(root, ["ls-files", "-z"]),
      testWorkers: cap,
      savedPasses: loadedPasses.record,
      fresh: values.fresh,
      cleanBefore,
      recordStatus: loadedPasses.status,
      recordReason: loadedPasses.reason,
      remoteClientTests:
        !values.tests && process.env.MEMEX_REMOTE_CLIENT_TESTS === "1",
    });
  const plan = values.tests
    ? testsOnly(planFiles(root, planCommit))
    : planCommit(headOf(root));
  const { head, changedFiles } = plan;
  const trackedSet = new Set(plan.trackedFiles);

  const totalStart = performance.now();
  console.log(
    `[affected] ${head.slice(0, 12)} vs base ${base.slice(0, 12)} (${changedFiles.length} changed file(s))`,
  );
  for (const notice of plan.notices) console.log(`[affected] ${notice}`);
  for (const line of plan.suiteSummaries) console.log(`[affected] ${line}`);
  const extensionGroups = groupsOfChange(root, changedFiles);
  if (extensionGroups.length) {
    console.log(`[affected] Only GitHub runs: ${extensionGroups.join(", ")}.`);
  }

  const env = {
    ...process.env,
    MEMEX_PUBLISH_BASE: base,
    PROJECT_PUBLISH_ROOT: root,
    PROJECT_PUBLISH_BASE: base,
    MEMEX_FULL_CHECK_CONFIRMED: "1",
    DEV_LOCAL_WORKERS: String(cap),
  };
  // Test fixtures run independent checks in their own repositories.
  delete env.MEMEX_REMOTE_CLIENT_TESTS;
  limitCheckWorkers(env);
  const useRipsaw = ripsawPath(process.env) !== undefined;
  const eventsDir = attachUnitEventFiles(root, [
    ...plan.heavySteps,
    ...(plan.remoteStep?.fallback ? [plan.remoteStep.fallback] : []),
  ]);

  let interruptedSignal = null;
  const activeChildren = new Set();
  const isInterrupted = () => interruptedSignal !== null;
  const onSignal = (sig) => {
    if (interruptedSignal) return;
    interruptedSignal = sig;
    for (const child of activeChildren) {
      try {
        child.kill(sig);
      } catch {
        // Child may already have exited.
      }
    }
  };
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);

  const outcomes = [];
  const finish = (o) => {
    outcomes.push(o);
    console.log(
      `[affected] ${o.code === 0 ? "PASS" : "FAIL"} ${o.name} (${fmtSec(o.durationMs)})`,
    );
    if (o.code !== 0 && o.output.trim()) {
      process.stderr.write(o.output);
      if (!o.output.endsWith("\n")) process.stderr.write("\n");
    }
  };
  const context = { root, env, activeChildren, isInterrupted };
  // GitHub does the work, so this takes no slot of the local steps.
  const runRemote = async () => {
    const step = plan.remoteStep;
    if (!step) return;
    // The copy on GitHub can be public, so it needs a passed secret scan.
    const scanned = outcomes.some((o) => o.name === "secrets" && !o.code);
    if (scanned) {
      const outcome = await runStep(step, { ...context, useRipsaw: false });
      if (outcome.code !== UNAVAILABLE) return finish(outcome);
      console.log(`[affected] SKIP ${step.name}: ${outcome.output.trim()}`);
    }
    if (step.fallback && !isInterrupted()) {
      finish(await runStep(step.fallback, { ...context, useRipsaw }));
    }
  };
  const execute = async () => {
    await runWithConcurrency(plan.lightSteps, 2, async (s) => {
      if (isInterrupted()) return;
      finish(await runStep(s, { ...context, useRipsaw: false }));
    });
    if (isInterrupted()) return outcomes;
    const remote = runRemote();
    if (plan.heavySteps.some((s) => s.needsServiceDeps)) {
      const { installServiceDependencies } =
        await import("../../testing/e2e/scripts/service-dependencies.mjs");
      await installServiceDependencies();
    }
    await runWithConcurrency(plan.heavySteps, cap, async (s) => {
      if (isInterrupted()) return;
      finish(await runStep(s, { ...context, useRipsaw }));
    });
    await remote;
    return outcomes;
  };

  try {
    // Match run-ci-checks: each Ripsaw job has its own watcher; wrap only without Ripsaw.
    if (useRipsaw) {
      await execute();
    } else {
      await withStallWatch(execute, "ci-local-affected");
    }
    const totalMs = performance.now() - totalStart;
    const failed = outcomes.filter((o) => o.code !== 0);
    const unchangedClean = values.tests
      ? commitOfFiles(root) === head
      : cleanBefore &&
        gitText(root, ["status", "--porcelain"]) === "" &&
        headOf(root) === head;

    let savedPassCount = 0;
    if (unchangedClean) {
      const persisted = persistUnitTestOutcomes({
        root,
        outcomes,
        testPassesFile,
        priorRecord: loadedPasses.record,
        fresh: values.fresh,
        checkerHash,
        head,
        trackedSet,
      });
      savedPassCount = persisted.savedPassCount;
      for (const suite of persisted.discardedSuites) {
        console.error(
          `[affected] ${suite}: unhandled error or incomplete run — saved no passes for this suite.`,
        );
      }
    }

    if (interruptedSignal) {
      const savedNote =
        unchangedClean && savedPassCount > 0
          ? `; saved ${savedPassCount} passed test file(s)`
          : "";
      console.error(
        `[affected] Interrupted (${interruptedSignal}) after ${fmtSec(totalMs)}${savedNote}.`,
      );
      return interruptedSignal === "SIGINT" ? 130 : 143;
    }

    if (failed.length) {
      const savedNote =
        unchangedClean && savedPassCount > 0
          ? ` (saved ${savedPassCount} passed test file(s))`
          : "";
      console.error(
        `[affected] Failed (${failed.length}/${outcomes.length}) in ${fmtSec(totalMs)}: ${failed.map((f) => f.name).join(", ")}${savedNote}`,
      );
      return 1;
    }

    const reusedInfo = formatReusedBreakdown(plan.reusedBySuite);
    const recordedSteps = buildRecordedSteps(outcomes, plan);
    if (unchangedClean && !values.tests) {
      writePassRecord(recordFile, {
        version: RECORD_VERSION,
        nodeVersion: process.version,
        checkerHash,
        head,
        base,
        passedAt: new Date().toISOString(),
        durationMs: Math.round(totalMs),
        steps: recordedSteps,
        ...(reusedInfo.total > 0 ? { reused: reusedInfo.map } : {}),
      });
    }
    const reusedSuffix =
      reusedInfo.total > 0
        ? `; reused ${reusedInfo.total} earlier test file pass(es) (${reusedInfo.breakdown})`
        : "";
    console.log(
      `[affected] Passed (${outcomes.length} step(s)) in ${fmtSec(totalMs)}${reusedSuffix}.`,
    );
    if (!unchangedClean) {
      console.log(
        values.tests
          ? "[affected] Passes not saved because a file or HEAD changed during the run."
          : "[affected] Pass not saved because the working tree was dirty or HEAD changed.",
      );
    }
    return 0;
  } finally {
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
    if (eventsDir) rmSync(eventsDir, { recursive: true, force: true });
  }
}

if (
  process.argv[1] &&
  realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
) {
  runCli()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err) => {
      console.error(
        `[affected] ${err instanceof Error ? err.message : String(err)}`,
      );
      process.exitCode = 1;
    });
}
