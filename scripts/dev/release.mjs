/* oxlint-disable no-console -- Publication steps and draft report go to the terminal. */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { phase, startRelease } from "./release-timing.mjs";

const step = process.argv[2] ?? "all";
const publishes = ["ship-all", "push-all"].includes(step);
const validPublishArgs =
  publishes &&
  process.argv.length <= 4 &&
  (!process.argv[3] ||
    process.argv[3] === "--local" ||
    process.argv[3] === "--remote");

// The affected checks must not use GitHub either.
if (process.argv[3] === "--local") process.env.MEMEX_LOCAL_CHECKS = "1";

if (publishes || step === "draft" || step === "all") startRelease(step);

const STOP_GRACE_MS = 3000;
const SIGNAL_CODES = { SIGHUP: 129, SIGINT: 130, SIGTERM: 143 };

function runCommand(program, args, label) {
  const finish = label ? phase(label) : null;
  const result = spawnSync(program, args, { stdio: "inherit" });
  finish?.(result.status ?? 1);
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

function signalProcessGroup(pid, signal) {
  if (!pid) return;
  try {
    if (process.platform !== "win32") {
      process.kill(-pid, signal);
    } else {
      process.kill(pid, signal);
    }
  } catch (error) {
    // macOS answers EPERM for a group whose processes all ended just now.
    if (error?.code !== "ESRCH" && error?.code !== "EPERM") {
      throw error;
    }
  }
}

function waitForChild(child, finishPhase) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (code, error) => {
      if (settled) return;
      settled = true;
      if (error) {
        console.error(error.message);
      }
      finishPhase(code);
      resolve(code);
    };
    child.once("error", (error) => done(1, error));
    child.once("close", (code, signal) =>
      done(signal ? (SIGNAL_CODES[signal] ?? 1) : (code ?? 1), null),
    );
  });
}

async function runAffectedAndReview() {
  // Both processes read Git state at the same time; disabling optional index
  // locks keeps concurrent `git status` calls from racing on `.git/index.lock`.
  const childEnv = { ...process.env, GIT_OPTIONAL_LOCKS: "0" };
  const grouped = process.platform !== "win32";
  console.log(
    "[release] Running affected checks and local review in parallel.",
  );
  const finishAffected = phase("affected checks");
  const finishReview = phase("local review");
  const affected = spawn("pnpm", ["run", "ci:local:affected"], {
    env: childEnv,
    detached: grouped,
    stdio: "inherit",
  });
  const review = spawn(
    process.execPath,
    ["scripts/pr-ready.ts", "review-if-needed"],
    {
      env: childEnv,
      detached: grouped,
      stdio: ["ignore", "pipe", "pipe"],
    },
  );

  // Stream affected checks live and buffer review output until affected checks
  // close, then flush and stream the rest of the review live so `[affected]`
  // lines and the final review report stay intact without interleaving.
  const bufferedReview = [];
  let streamReview = false;
  let affectedClosed = false;
  let reviewClosed = false;
  const forwardReview = (stream, chunk) => {
    if (streamReview) {
      process[stream].write(chunk);
    } else {
      bufferedReview.push([stream, chunk]);
    }
  };
  review.stdout.on("data", (chunk) => forwardReview("stdout", chunk));
  review.stderr.on("data", (chunk) => forwardReview("stderr", chunk));

  const flushReviewOutput = () => {
    if (streamReview) return;
    streamReview = true;
    for (const [stream, chunk] of bufferedReview) {
      process[stream].write(chunk);
    }
    bufferedReview.length = 0;
  };

  let interruptedSignal = null;
  let graceTimer;
  const stopActive = (signal) => {
    if (!affectedClosed) signalProcessGroup(affected.pid, signal);
    if (!reviewClosed) signalProcessGroup(review.pid, signal);
  };
  const stopChildren = () => {
    // Always forward SIGTERM: non-interactive `/bin/sh` background children
    // ignore SIGINT, and `pr-ready.ts` handles SIGTERM (not SIGHUP) to tear
    // down its detached `pnpm run review:local` process group cleanly.
    stopActive("SIGTERM");
  };
  const onExit = () => {
    stopChildren();
  };
  const onSignal = (signal) => {
    if (interruptedSignal) {
      stopActive("SIGKILL");
      process.exit(SIGNAL_CODES[signal] ?? 1);
    }
    interruptedSignal = signal;
    stopChildren();
    graceTimer = setTimeout(() => {
      stopActive("SIGKILL");
      process.exit(SIGNAL_CODES[signal] ?? 1);
    }, STOP_GRACE_MS);
    graceTimer.unref();
  };

  process.once("exit", onExit);
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
    process.on(signal, onSignal);
  }

  const reviewDone = waitForChild(review, finishReview).then((code) => {
    reviewClosed = true;
    return code;
  });
  const affectedDone = waitForChild(affected, finishAffected).then((code) => {
    affectedClosed = true;
    if (!interruptedSignal) {
      if (code !== 0 && !reviewClosed) {
        console.error(
          "[release] Affected checks failed; waiting for local review to finish and save its result.",
        );
      }
      flushReviewOutput();
    }
    return code;
  });

  let affectedCode;
  let reviewCode;
  try {
    [affectedCode, reviewCode] = await Promise.all([affectedDone, reviewDone]);
  } finally {
    if (graceTimer) clearTimeout(graceTimer);
    process.off("exit", onExit);
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
      process.off(signal, onSignal);
    }
  }

  if (interruptedSignal) {
    process.exit(SIGNAL_CODES[interruptedSignal] ?? 1);
  }

  const affectedSummary =
    affectedCode === 0 ? "passed" : `failed (exit ${affectedCode})`;
  const reviewSummary =
    reviewCode === 0 ? "passed" : `failed (exit ${reviewCode})`;
  const summary = [
    "[release] Parallel checks summary:",
    `  - affected checks: ${affectedSummary}`,
    `  - local review: ${reviewSummary}`,
  ].join("\n");
  if (affectedCode !== 0 || reviewCode !== 0) {
    console.error(summary);
    console.error(
      "[release] Publication stopped: both affected checks and local review must pass before pushing or starting CI.",
    );
    process.exit(1);
  }
  console.log(summary);
}

async function checkDraftMigrationOrder(root, head) {
  const { migrationProblem, newMigrations, ORDER_QUERY } =
    await import("../migration-order.ts");
  if (newMigrations(root, head).size === 0) return false;
  const { callApi, errorMessage } = await import("../agent-review-shared.ts");
  const { openPull, repository } = await import("../pr-remote.ts");
  const { fail } = await import("../template-files.ts");
  const finish = phase("migration order");
  let problem;
  try {
    const { owner, name } = repository();
    problem = migrationProblem({
      root,
      head,
      number: () => openPull()?.number ?? 0,
      readPage: (after) => {
        const response = callApi({
          method: "POST",
          route: "graphql",
          body: { query: ORDER_QUERY, variables: { owner, name, after } },
        });
        if (!response?.data || response.errors?.length) {
          throw new Error(
            `GitHub refused the request: ${JSON.stringify(response?.errors)}`,
          );
        }
        return response.data;
      },
    });
  } catch (error) {
    finish(1);
    fail(`The migration order could not be checked: ${errorMessage(error)}`);
  }
  finish(problem ? 1 : 0);
  if (problem) fail(problem);
  return true;
}

async function runDraft() {
  if (process.argv.length > 3) {
    const { fail } = await import("../template-files.ts");
    fail("Use one of --local or --remote, only with pr:ship or pr:push.");
  }
  runCommand(process.execPath, ["scripts/pr-ready.ts", "merge"]);
  const { command, head, root } = await import("../pr-ready-state.ts");
  const { blackBoxCoverageLine } = await import("../pr-ready-checks.ts");
  const currentHead = head();
  const checkedMigrations = await checkDraftMigrationOrder(root, currentHead);
  runCommand("pnpm", ["run", "ci:local:affected"], "affected checks");
  runCommand(
    process.execPath,
    ["scripts/pr-ready.ts", "review"],
    "local review",
  );
  const recordPath = path.resolve(
    root,
    command("rev-parse", "--git-path", "affected-checks.json").stdout,
  );
  let stepList = "";
  if (existsSync(recordPath)) {
    try {
      const saved = JSON.parse(readFileSync(recordPath, "utf8"));
      if (saved?.head === currentHead && Array.isArray(saved.steps)) {
        stepList = saved.steps.map((entry) => entry.name).join(", ");
      }
    } catch {
      // Ignore unreadable local cache when formatting the summary.
    }
  }
  const base = command("merge-base", "HEAD", "origin/main").stdout.slice(0, 12);
  const main = command("rev-parse", "origin/main").stdout.slice(0, 12);
  const lines = [
    "- `pnpm run review:local`: passed",
    `- \`pnpm run ci:local:affected\`: passed${stepList ? ` (${stepList})` : ""}`,
    ...(checkedMigrations ? ["- migration order: passed"] : []),
    "- Full static checks, full test suites, backend integration, and browser tests: skipped locally (GitHub runs the rest)",
  ];
  console.log(
    `Checks at ${currentHead.slice(0, 12)}, on base ${base}, with no conflict with origin/main (${main}):\n${lines.join("\n")}${blackBoxCoverageLine(root)}\n- Ready to ship with \`pnpm run pr:ship\` (CI runs Checks, Tests, and Browser tests and live start once ready).`,
  );
}

if (step === "draft") {
  await runDraft();
  process.exit(0);
}

if (publishes || step === "ship" || step === "push") {
  const { requireMigrationOrder } = await import("../memex-merge-queue.ts");
  const finish = phase("migration order");
  requireMigrationOrder();
  finish();
}

const { acceptAffectedChecks, dropAffectedChecks } =
  await import("../memex-draft-ci-checks.ts");
if (step !== "mode") dropAffectedChecks();

// Run affected local checks and the local AI review in parallel after any
// needed merge of main. A merge changes HEAD, so it stays first. Both must
// finish and pass before pr-ready pushes, adds the remote-babysit label, or
// starts hosted CI. Letting both finish on failure preserves the saved review
// for incremental follow-up and reports every problem in one run. The
// publication step verifies the saved review again.
if (validPublishArgs) {
  runCommand(process.execPath, ["scripts/pr-ready.ts", "merge"]);
  const { head } = await import("../pr-ready-state.ts");
  const checkedHead = head();
  // A bug fix must name its regression test before the review. A later text
  // edit keeps the review pass, so the models would never check the test.
  const { shippablePull } = await import("../pr-remote.ts");
  shippablePull();
  await runAffectedAndReview();
  if (!process.argv[3]) {
    // Choose once. A second lookup in pr-ready.ts could fail and choose local,
    // and the pass of the affected checks would then stand for the full checks.
    const { mode } = await import("../pr-remote.ts");
    const chosen = mode();
    process.argv[3] = `--${chosen}`;
    console.log(
      chosen === "remote"
        ? "[release] Draft CI runs the full checks on GitHub. Use --local to run them on this computer."
        : "[release] The full checks run on this computer.",
    );
  }
  if (process.argv[3] === "--remote") acceptAffectedChecks(checkedHead);
}

await import("../pr-ready.ts");

if (publishes) {
  const { queueShippedPull } = await import("../memex-merge-queue.ts");
  const finish = phase("merge queue");
  await queueShippedPull();
  finish();
}
