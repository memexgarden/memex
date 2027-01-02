import { Buffer } from "node:buffer";
import { once } from "node:events";
import {
  appendFileSync,
  closeSync,
  existsSync,
  openSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { mkdir, open, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import process from "node:process";
import { setTimeout as sleep } from "node:timers/promises";
import { spawn } from "node:child_process";
import { dirname, join, relative, resolve, sep } from "node:path";
import { performance } from "node:perf_hooks";
import { readTscWatchStatus, repoRoot } from "./tsc-watch-status.mjs";
import { isAlive, stopFile } from "../dev-slot-watch.ts";
import {
  resolveMaxMinutes,
  scheduleScript,
  withStallWatch,
} from "../dev-slot.ts";

import { readJson, tryLock, writeJsonAtomic } from "./shared-check-files.mjs";
import { confirmFullCheck } from "./confirm-full-check.mjs";
import { limitCheckWorkers } from "./local-workers.mjs";

limitCheckWorkers(process.env);
const now = () => performance.timeOrigin + performance.now();
const requestedAt = now();

const pollMs = 200;
const watcherPollMs = 100;
// tsc batches file events for about 250 ms. An idle watcher that starts no
// cycle within this window after a request has nothing newer to check.
const watcherSettleMs = 2000;
const keepFinishedRunsMs = 30 * 60_000;
const startupMarginMs = 10_000;
const timedOut = 124;
const runRoot = process.env.MEMEX_SHARED_CHECK_ROOT?.trim()
  ? resolve(process.env.MEMEX_SHARED_CHECK_ROOT)
  : resolve(repoRoot, "build/check-runs");
// A check inside a job or a shared run is part of that one.
const isHeldByParent =
  Boolean(process.env.MEMEX_SHARED_CHECK_RUN) ||
  process.env.DEV_SLOT_BYPASS === "1" ||
  Boolean(process.env.DEV_SLOT_PAUSE_FILE);

// Environment that changes what a command does. Callers only share a run
// when these match.
const fingerprintEnvNames = new Set([
  "BUILD_TARGET",
  "CI",
  "MODE",
  "NODE_ENV",
  "NODE_OPTIONS",
  "NO_CLEAN",
]);
const fingerprintEnvPrefixes = ["MEMEX_", "VITE_", "EXPO_", "SENTRY_"];
const ignoredEnvPrefixes = [
  "MEMEX_FULL_CHECK_CONFIRMED",
  "MEMEX_SHARED_CHECK_",
];

function usage() {
  process.stderr.write(
    "Usage: node scripts/checks/run-shared-check.mjs [--no-confirm] [--watcher-tsconfig <tsconfig>] [--merge-lint-files] <name> <command> [...args]\n",
  );
  process.exit(1);
}

function log(name, message) {
  process.stderr.write(`[shared-check:${name}] ${message}\n`);
}

function clock(time) {
  return new Date(time).toLocaleTimeString("en-GB", { hour12: false });
}

async function writeChunk(stream, chunk) {
  if (!stream.write(chunk)) await once(stream, "drain");
}

// Copies the bytes a log file gained since the last call to a stream.
async function pump(path, state, stream) {
  let handle;
  try {
    handle = await open(path, "r");
  } catch (error) {
    if (error?.code === "ENOENT") return;
    throw error;
  }
  try {
    const buffer = Buffer.alloc(64 * 1024);
    while (true) {
      const { bytesRead } = await handle.read(
        buffer,
        0,
        buffer.length,
        state.offset,
      );
      if (bytesRead === 0) return;
      state.offset += bytesRead;
      await writeChunk(stream, Buffer.from(buffer.subarray(0, bytesRead)));
    }
  } finally {
    await handle.close();
  }
}

// Only the detached worker is a job of Ripsaw. Once it starts, it serves all
// matching requests that arrived while it waited.
async function runWorker(runId) {
  await withStallWatch(async () => {
    const run = await startRun(runId);
    const exitCode = run ? await runCommand(run) : 0;
    await writeJsonAtomic(join(runsDir, runId, "result.json"), {
      exitCode,
      finishedAt: now(),
    });
  }, name);
}

// Assigns the waiting requests that match this process, because the command
// gets its environment. The others start another run.
async function startRun(runId) {
  const startedAt = now();
  const pending = await readPendingRequests(startedAt);
  const own = process.env.MEMEX_SHARED_CHECK_FINGERPRINT;
  const served = pending.filter(({ request }) => request.fingerprint === own);
  if (served.length === 0) return null;
  const first = served[0].request;
  const runDir = join(runsDir, runId);
  let args = first.args;
  if (first.merge) {
    const files = [...new Set(served.flatMap(({ request }) => request.files))];
    args = [...first.args, "--format", "json", ...files];
  }
  const meta = {
    name,
    runId,
    startedAt,
    cwd: first.cwd,
    command: first.command,
    args,
    served: served.map(({ request }) => request.id),
  };
  await writeJsonAtomic(join(runDir, "meta.json"), meta);
  await writeJsonAtomic(currentPath, { runId, startedAt });
  for (const { path, request } of served) {
    await writeJsonAtomic(path, { ...request, runId });
  }
  await pruneRuns(runId);
  return { runDir, meta };
}

function isOverTimeLimit() {
  const pauseFile = process.env.DEV_SLOT_PAUSE_FILE;
  if (pauseFile && existsSync(stopFile(dirname(pauseFile)))) return true;
  // Ripsaw does not tell why it stops a job. Its clock starts before this one.
  const limitMs = resolveMaxMinutes() * 60_000;
  return (
    process.env.RIPSAW_ACTIVE === "1" &&
    performance.now() > limitMs - startupMarginMs
  );
}

// A run that stalls or takes too long fails. A new run would hang too.
function failOverTimeLimit(runId) {
  if (!isOverTimeLimit()) return;
  const runDir = join(runsDir, runId);
  appendFileSync(
    join(runDir, "stderr.log"),
    `"${name}" stopped, because it stalled or reached its time limit.\n`,
  );
  writeFileSync(
    join(runDir, "result.json"),
    JSON.stringify({ exitCode: timedOut, finishedAt: now() }),
  );
}

async function runCommand({ runDir, meta }) {
  const stdoutFd = openSync(join(runDir, "stdout.log"), "a");
  const stderrFd = openSync(join(runDir, "stderr.log"), "a");
  const child = spawn("nice", ["-n", "10", meta.command, ...meta.args], {
    cwd: meta.cwd,
    env: process.env,
    stdio: ["ignore", stdoutFd, stderrFd],
  });
  const exitCode = await new Promise((resolveRun) => {
    child.once("error", (error) => {
      writeFile(join(runDir, "stderr.log"), `${error.message}\n`, {
        flag: "a",
      }).finally(() => resolveRun(1));
    });
    child.once("close", (code, signal) => resolveRun(signal ? 1 : (code ?? 1)));
  });
  closeSync(stdoutFd);
  closeSync(stderrFd);
  return exitCode;
}

const argv = process.argv.slice(2);
const workerRunId = argv[0] === "--worker" ? argv.splice(0, 2)[1] : undefined;
let skipConfirmation = false;
let watcherTsconfig;
let mergeLintFiles = false;
while (argv[0]?.startsWith("--")) {
  const option = argv.shift();
  if (option === "--no-confirm") skipConfirmation = true;
  else if (option === "--merge-lint-files") mergeLintFiles = true;
  else if (option === "--watcher-tsconfig" && argv[0]) {
    watcherTsconfig = resolve(argv.shift());
  } else usage();
}
const [name, command, ...commandArgs] = argv;
if (!/^[a-zA-Z0-9._-]+$/.test(name ?? "") || !command) usage();

// In merge mode the args after the first `--` are the caller's own files.
let baseArgs = commandArgs;
let callerArgs = [];
if (mergeLintFiles) {
  const marker = commandArgs.indexOf("--");
  if (marker >= 0) {
    baseArgs = commandArgs.slice(0, marker);
    callerArgs = commandArgs.slice(marker + 1).filter((arg) => arg !== "--");
  }
}
const ownFiles = callerArgs.map((file) => resolve(file));
const canMerge =
  mergeLintFiles &&
  ownFiles.length > 0 &&
  callerArgs.every((arg) => !arg.startsWith("-")) &&
  ownFiles.every((file) => existsSync(file));
const directArgs = [...baseArgs, ...callerArgs];

const nameDir = join(runRoot, name);
const requestsDir = join(nameDir, "requests");
const runsDir = join(nameDir, "runs");
const currentPath = join(nameDir, "current.json");
const dispatchLockDir = join(nameDir, "dispatch.lock");

function fingerprint() {
  const env = Object.entries(process.env)
    .filter(
      ([key]) =>
        (fingerprintEnvNames.has(key) ||
          fingerprintEnvPrefixes.some((prefix) => key.startsWith(prefix))) &&
        !ignoredEnvPrefixes.some((prefix) => key.startsWith(prefix)),
    )
    .sort(([a], [b]) => a.localeCompare(b));
  return JSON.stringify({
    cwd: process.cwd(),
    command,
    args: canMerge ? baseArgs : directArgs,
    merge: canMerge,
    env,
  });
}

// The check is part of the job or the shared run around it.
function runDirectly() {
  return new Promise((resolveRun) => {
    const child = spawn(command, directArgs, {
      cwd: process.cwd(),
      env: process.env,
      stdio: "inherit",
    });
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
      process.on(signal, () => child.kill(signal));
    }
    child.once("error", (error) => {
      process.stderr.write(`${error.message}\n`);
      resolveRun(1);
    });
    child.once("close", (code, signal) => resolveRun(signal ? 1 : (code ?? 1)));
  });
}

// Answers the check from a live tsc watcher of the same tsconfig. Returns
// null when there is no live watcher.
async function serveFromWatcher() {
  let announced = false;
  while (true) {
    const status = readTscWatchStatus(watcherTsconfig);
    if (!status || !isAlive(status.pid)) {
      if (announced) {
        log(name, "the tsc watcher stopped; running the check instead.");
      }
      return null;
    }
    if (!announced) {
      log(
        name,
        `using the running tsc watcher (pid ${status.pid}) of ${watcherTsconfig}`,
      );
      announced = true;
    }
    const finished = status.finishedAt !== null;
    const startedAfterRequest = status.startedAt > requestedAt;
    const idleSettled =
      finished &&
      now() >= Math.max(requestedAt, status.finishedAt) + watcherSettleMs;
    if ((startedAfterRequest && finished) || idleSettled) {
      if (status.output) process.stdout.write(`${status.output}\n`);
      log(
        name,
        `${status.errorCount} error(s) in the watcher cycle that started ${clock(status.startedAt)}${startedAfterRequest ? " (after your request)" : " (no change since; the watcher is idle)"}.`,
      );
      return status.errorCount === 0 ? 0 : 2;
    }
    await sleep(watcherPollMs);
  }
}

async function runState(runId) {
  const runDir = join(runsDir, runId);
  const result = await readJson(join(runDir, "result.json"));
  if (result) return { runDir, result };
  const worker = await readJson(join(runDir, "worker.json"));
  if (worker && isAlive(worker.pid)) return { runDir, result: null };
  // The worker writes its result before it exits.
  const finalResult = await readJson(join(runDir, "result.json"));
  if (finalResult) return { runDir, result: finalResult };
  // The worker died without a result (or its dispatcher died before it
  // started): mark the run dead so its callers are served by a new run.
  const died = { died: true, exitCode: null, finishedAt: now() };
  await mkdir(runDir, { recursive: true });
  await writeJsonAtomic(join(runDir, "result.json"), died);
  return { runDir, result: died };
}

async function readPendingRequests(startedAt) {
  const entries = await readdir(requestsDir).catch(() => []);
  const pending = [];
  for (const entry of entries) {
    if (!entry.endsWith(".json")) continue;
    const path = join(requestsDir, entry);
    const request = await readJson(path);
    if (!request) continue;
    if (!isAlive(request.pid)) {
      await rm(path, { force: true });
      continue;
    }
    if (request.requestedAt >= startedAt) continue;
    if (request.runId) {
      const result = await readJson(
        join(runsDir, request.runId, "result.json"),
      );
      if (!result?.died) continue;
    }
    pending.push({ path, request });
  }
  return pending.sort((a, b) => a.request.requestedAt - b.request.requestedAt);
}

async function pruneRuns(activeRunId) {
  const entries = await readdir(runsDir).catch(() => []);
  for (const entry of entries) {
    if (entry === activeRunId) continue;
    const result = await readJson(join(runsDir, entry, "result.json"));
    if (result && now() - result.finishedAt > keepFinishedRunsMs) {
      await rm(join(runsDir, entry), { recursive: true, force: true });
    }
  }
}

const announcements = new Set();
function announceOnce(key, message) {
  if (announcements.has(key)) return;
  announcements.add(key);
  log(name, message);
}

// Other callers can replace current.json between our attempts.
let dispatchedRun;
let failedStarts = 0;
async function tryDispatch() {
  if (!(await tryLock(dispatchLockDir, { pid: process.pid }))) return;
  try {
    const current = await readJson(currentPath);
    if (current) {
      const { result } = await runState(current.runId);
      if (!result) {
        if (!current.startedAt) {
          announceOnce(
            "slot",
            "waiting for the run to start. `pnpm run dev-slot:status` shows the jobs of Ripsaw.",
          );
        } else if (current.startedAt < requestedAt) {
          announceOnce(
            "running",
            `a run that started ${clock(current.startedAt)}, before your request, is in progress; waiting for it, then for the next run.`,
          );
        }
        return;
      }
    }
    if (dispatchedRun) {
      const { runDir, result } = await runState(dispatchedRun);
      if (!result) return;
      dispatchedRun = null;
      if (
        result.died &&
        !existsSync(join(runDir, "meta.json")) &&
        ++failedStarts >= 2
      ) {
        throw new Error(
          `Shared check failed to start twice. See ${join(runDir, "startup.log")}`,
        );
      }
    }
    const runId = `${Math.floor(now())}-${process.pid}`;
    const runDir = join(runsDir, runId);
    await mkdir(runDir, { recursive: true });
    await writeJsonAtomic(currentPath, {
      runId,
      startedAt: null,
    });
    const errorLog = openSync(join(runDir, "startup.log"), "a");
    let worker;
    try {
      worker = spawn(
        process.execPath,
        [import.meta.filename, "--worker", runId, ...process.argv.slice(2)],
        {
          detached: true,
          stdio: ["ignore", "ignore", errorLog],
          env: {
            ...process.env,
            MEMEX_SHARED_CHECK_FINGERPRINT: fingerprint(),
            MEMEX_SHARED_CHECK_RUN: name,
            MEMEX_FULL_CHECK_CONFIRMED: "1",
          },
        },
      );
      worker.unref();
    } finally {
      closeSync(errorLog);
    }
    await writeJsonAtomic(join(runDir, "worker.json"), { pid: worker.pid });
    dispatchedRun = runId;
  } finally {
    await rm(dispatchLockDir, { recursive: true, force: true });
  }
}

async function deliverMergedLint(runDir, exitCode) {
  const report = await readJson(join(runDir, "stdout.log"));
  if (!report) {
    await pump(join(runDir, "stdout.log"), { offset: 0 }, process.stdout);
    return exitCode;
  }
  const own = report.diagnostics
    .map((diagnostic) => ({
      ...diagnostic,
      path: resolve(diagnostic.filename),
    }))
    .filter(({ path }) =>
      ownFiles.some((file) => path === file || path.startsWith(file + sep)),
    );
  for (const { path, labels, severity, message, code, help } of own) {
    const { line, column } = labels[0]?.span ?? { line: 1, column: 1 };
    await writeChunk(
      process.stdout,
      `${relative(repoRoot, path)}:${line}:${column} ${severity} ${message} ${code ?? ""}${help ? `\n    ${help}` : ""}\n`,
    );
  }
  return own.length > 0 || exitCode === timedOut ? exitCode : 0;
}

async function waitInQueue() {
  await mkdir(requestsDir, { recursive: true });
  await mkdir(runsDir, { recursive: true });
  const id = `${requestedAt.toFixed(3)}-${process.pid}`;
  const requestPath = join(requestsDir, `${id}.json`);
  await writeJsonAtomic(requestPath, {
    id,
    pid: process.pid,
    requestedAt,
    fingerprint: fingerprint(),
    cwd: process.cwd(),
    command,
    args: canMerge ? baseArgs : directArgs,
    merge: canMerge,
    files: canMerge ? ownFiles : [],
  });
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
    process.once(signal, () => {
      rmSync(requestPath, { force: true });
      log(name, "left the queue; the shared run goes on for the others.");
      process.exit(signal === "SIGINT" ? 130 : 143);
    });
  }

  let streamedRunId = null;
  let stdoutState;
  let stderrState;
  while (true) {
    const request = await readJson(requestPath);
    let runId = request?.runId ?? null;
    const state = runId ? await runState(runId) : null;
    if (state?.result?.died) {
      announceOnce(
        `died-${runId}`,
        "the run serving you stopped before it finished; you are queued for a new run.",
      );
      runId = null;
    }
    if (!runId) {
      try {
        await tryDispatch();
      } catch (error) {
        await rm(requestPath, { force: true });
        throw error;
      }
    } else {
      if (runId !== streamedRunId) {
        const meta = await readJson(join(state.runDir, "meta.json"));
        log(
          name,
          `served by run ${runId}, started ${clock(meta.startedAt)} for ${meta.served.length} request(s).`,
        );
        streamedRunId = runId;
        stdoutState = { offset: 0 };
        stderrState = { offset: 0 };
      }
      if (!canMerge) {
        await pump(
          join(state.runDir, "stdout.log"),
          stdoutState,
          process.stdout,
        );
      }
      await pump(join(state.runDir, "stderr.log"), stderrState, process.stderr);
      if (state.result) {
        const exitCode = canMerge
          ? await deliverMergedLint(state.runDir, state.result.exitCode)
          : state.result.exitCode;
        await rm(requestPath, { force: true });
        return exitCode;
      }
    }
    await sleep(pollMs);
  }
}

if (workerRunId) {
  scheduleScript(name);
  // The callers of a stopped worker start a new run, so no process of the
  // old run may continue.
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
    process.on(signal, () => {
      failOverTimeLimit(workerRunId);
      process.kill(-process.pid, signal);
      process.exit(1);
    });
  }
  await runWorker(workerRunId);
} else if (isHeldByParent) {
  process.exitCode = await runDirectly();
} else {
  if (!skipConfirmation) {
    await confirmFullCheck([command, ...directArgs].join(" "));
  }
  let exitCode = null;
  if (watcherTsconfig) exitCode = await serveFromWatcher();
  if (exitCode === null) {
    // A job that waits for another job keeps the place that this one needs.
    exitCode = await (process.env.RIPSAW_ACTIVE === "1"
      ? runDirectly()
      : waitInQueue());
  }
  process.exitCode = exitCode;
}
