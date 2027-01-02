/* global process, fetch, AbortSignal, URL, setInterval */
import { spawn } from "node:child_process";
import {
  access,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  stat,
} from "node:fs/promises";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import {
  readDockerUpdaterStatus,
  syncDockerUpdateRequest,
} from "./docker-updater-client.mjs";
import { createBackupLocation } from "./backup-location.mjs";
import { replaceEnvironmentValues } from "./environment-text.mjs";
import { runPerformanceRequest } from "./performance-request.mjs";
import { runRestoreBackup } from "./restore.mjs";
import {
  acquireOperationsLock,
  messageOf,
  runInTurn,
} from "../../../../server/launcher/operations-lock.mjs";
import { persistOperation } from "../../../../server/launcher/restore-files.mjs";
import { OperatorError, requireStoppedWriters } from "./restore-target.mjs";
import { isSelfHostedOpsEnabled } from "./supervisor.mjs";

const installRoot = path.resolve(
  process.env.MEMEX_INSTALL_DIR ??
    process.env.MEMEX_INSTALL_ROOT ??
    "/opt/memex/current",
);
// The launcher home holds programs and data; its state folder is what the
// server reads and writes.
const homeRoot = path.resolve(
  process.env.MEMEX_HOME ?? process.env.MEMEX_STATE_ROOT ?? "/var/lib/memex",
);
const stateRoot = path.resolve(process.env.MEMEX_STATE_ROOT ?? homeRoot);
const operationsDirectory = path.join(stateRoot, "operations");
const backupsDirectory = path.join(stateRoot, "backups");
const envPath = path.resolve(
  process.env.MEMEX_ENV_FILE ?? path.join(installRoot, ".env"),
);
let operationsEnv = process.env;
const pollIntervalMs = 10_000;
const scheduledBackupIntervalHours = 24;
let running = false;

const WRITER_SERVICES = [
  "gateway",
  "core",
  "qdrant",
  "object-storage",
  "realtime",
  "rest",
  "workers",
  "provider-runtime",
];

function log(message) {
  process.stdout.write(`[memex-ops] ${message}\n`);
}

function run(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd ?? installRoot,
      uid: options.uid,
      gid: options.gid,
      env: options.replaceEnv
        ? options.env
        : { ...process.env, ...(options.env ?? {}) },
      stdio: options.quiet ? ["ignore", "pipe", "pipe"] : "inherit",
    });
    let stdout = "";
    let stderr = "";
    if (options.quiet) {
      child.stdout.on("data", (chunk) => (stdout += chunk));
      child.stderr.on("data", (chunk) => (stderr += chunk));
    }
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve({ stdout, stderr });
      else
        reject(
          new Error(
            `${command} exited with ${code}${stderr ? `: ${stderr.slice(-1000)}` : ""}`,
          ),
        );
    });
  });
}

const atomicJson = (file, value) => persistOperation(stateRoot, file, value);

function positiveInteger(value, fallback, minimum = 1, maximum = Infinity) {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= minimum
    ? Math.min(parsed, maximum)
    : fallback;
}

function postgresEnvironment() {
  const databaseUrl = operationsEnv.MEMEX_DATABASE_URL?.trim();
  const urlPassword = databaseUrl ? new URL(databaseUrl).password : "";
  return {
    PGPASSWORD: urlPassword
      ? decodeURIComponent(urlPassword)
      : (operationsEnv.POSTGRES_PASSWORD ?? ""),
  };
}

function postgresConnectionArguments(database, username) {
  const databaseUrl = operationsEnv.MEMEX_DATABASE_URL?.trim();
  if (databaseUrl) {
    const url = new URL(databaseUrl);
    url.username = username;
    url.password = "";
    url.pathname = `/${database}`;
    return ["--dbname", url.toString()];
  }
  return [
    "--host",
    operationsEnv.POSTGRES_HOST || "127.0.0.1",
    "--port",
    operationsEnv.POSTGRES_PORT || "54322",
    "--username",
    username,
    "--dbname",
    database,
  ];
}

const pathExists = (filePath) =>
  access(filePath).then(
    () => true,
    () => false,
  );

async function hasSystemdTarget() {
  if (process.platform !== "linux") return false;
  try {
    await run("systemctl", ["cat", "memex.target"], { quiet: true });
    return true;
  } catch {
    return false;
  }
}

function launcherCliPath(root = installRoot) {
  return path.join(root, "server", "launcher", "cli.mjs");
}

function launcherModuleUrl(filename) {
  return pathToFileURL(path.join(installRoot, "server", "launcher", filename))
    .href;
}

async function resolvePostgresTool(name) {
  if (
    operationsEnv.MEMEX_MANAGED_DEPLOYMENT === "true" ||
    operationsEnv.MEMEX_LAUNCHER_MODE === "railway"
  ) {
    return name;
  }
  const { resolveInstalledBinaries } = await import(
    launcherModuleUrl("services.mjs")
  );
  const { resolveBin } = await resolveInstalledBinaries({
    cacheDir:
      process.env.MEMEX_LAUNCHER_CACHE_DIR ?? path.join(homeRoot, "programs"),
  });
  const resolved = await resolveBin("postgres", name, { optional: true });
  return resolved || name;
}

function backupPassphrase() {
  const passphrase = operationsEnv.MEMEX_BACKUP_PASSPHRASE;
  if (passphrase?.trim()) {
    return {
      argument: "env:MEMEX_BACKUP_PASSPHRASE",
      env: { MEMEX_BACKUP_PASSPHRASE: passphrase },
      filePath: null,
    };
  }
  const filename =
    operationsEnv.MEMEX_BACKUP_PASSPHRASE_FILE ||
    path.join(stateRoot, "backup-recovery-key");
  return { argument: `file:${filename}`, filePath: filename };
}

function storageBackupRoot() {
  return path.resolve(
    operationsEnv.MEMEX_STORAGE_BACKUP_ROOT ??
      path.join(homeRoot, "data", "object-storage"),
  );
}

async function runLauncher(args, options = {}) {
  const root = options.installDir ?? installRoot;
  const mode = options.mode ?? "self-hosted";
  const home = options.stateRoot ?? homeRoot;
  const targetEnvPath = options.envPath ?? envPath;
  const cli = launcherCliPath(root);
  return run(
    process.execPath,
    [
      cli,
      ...args,
      "--mode",
      mode,
      "--home",
      home,
      "--repo-root",
      root,
      "--env-file",
      targetEnvPath,
      ...(options.portOffset !== undefined
        ? ["--port-offset", String(options.portOffset)]
        : []),
    ],
    { cwd: root, ...options },
  );
}

async function stopWriterServices() {
  if (await hasSystemdTarget()) {
    // The target also owns the sockets that can start writer services.
    await run("systemctl", ["stop", "memex.target"], { quiet: true });
    await run("systemctl", ["start", "memex-postgres.service"], {
      quiet: true,
    });
    await runLauncher(["wait-ready", "postgres"], { quiet: true });
    return;
  }
  const { stdout } = await runLauncher(["status", "--json"], { quiet: true });
  const writers = JSON.parse(stdout)
    .map((row) => row.name)
    .filter((name) => WRITER_SERVICES.includes(name));
  if (writers.length === 0) {
    throw new Error("No Memex writer services were found");
  }
  await runLauncher(["stop", ...writers], { quiet: true });
}

async function startAllServices() {
  if (await hasSystemdTarget()) {
    await run("systemctl", ["start", "memex.target"]);
    return;
  }
  if (await pathExists(launcherCliPath())) {
    await runLauncher(["start", "all"]);
  }
}

async function waitForPublicReadiness(timeoutMs = 120_000, explicitUrl = null) {
  const healthUrl = explicitUrl
    ? new URL(explicitUrl)
    : operationsEnv.MEMEX_INTERNAL_READINESS_URL
      ? new URL(operationsEnv.MEMEX_INTERNAL_READINESS_URL)
      : operationsEnv.MEMEX_DOCKER_INGRESS === "proxy"
        ? new URL("http://127.0.0.1:8080/readyz")
        : new URL("/readyz", operationsEnv.MEMEX_PUBLIC_ORIGIN);
  const deadline = Date.now() + timeoutMs;
  let readinessError = "readiness did not respond";
  while (Date.now() < deadline) {
    try {
      const response = await fetch(healthUrl, {
        signal: AbortSignal.timeout(10_000),
      });
      if (response.ok) return;
      readinessError = `readiness returned ${response.status}`;
    } catch (error) {
      readinessError = messageOf(error);
    }
    await sleep(3_000);
  }
  throw new Error(`Instance ${readinessError}`);
}

async function runEffect(effect) {
  // Loaded here, so that a restore also starts while the packages are missing.
  const { Effect } = await import("effect");
  return Effect.runPromise(effect);
}

async function createBackup(reason) {
  // Loaded here, so that a restore also starts while the packages are missing.
  const [backup, migration] = await Promise.all([
    import("./backup.mjs"),
    import("./backup-before-migration.mjs"),
  ]);
  const create =
    reason === "before-migration"
      ? migration.createBackupBeforeMigration
      : backup.createBackup;
  return runEffect(
    create({
      reason,
      stateRoot,
      installRoot,
      envPath,
      storageRoot: storageBackupRoot(),
      retention: positiveInteger(
        operationsEnv.MEMEX_BACKUP_RETENTION_COUNT,
        7,
        2,
        7,
      ),
      operationsEnv,
      log,
      run,
      atomicJson,
      pathExists,
      resolvePostgresTool,
      postgresConnectionArguments,
      postgresEnvironment,
      backupPassphrase,
    }).pipe(backup.assignBackupOwner(stateRoot, run)),
  );
}

function updateOptions(release) {
  return {
    release,
    managedDeployment: operationsEnv.MEMEX_MANAGED_DEPLOYMENT === "true",
    nativeOptions: {
      installRoot,
      envPath,
      run,
      runLauncher,
      pathExists,
      hasSystemdTarget,
      launcherCliPath,
      replaceEnvironmentValues,
    },
    stateRoot,
    log,
    createBackup,
    atomicJson,
    fromVersion: operationsEnv.MEMEX_SERVER_VERSION ?? null,
    waitForPublicReadiness,
  };
}

async function applyUpdate({ release }) {
  const { applyUpdate: applyUpdateEffect } = await import("./apply-update.mjs");
  return runEffect(applyUpdateEffect(updateOptions(release)));
}

function restoreBackup(backupId) {
  return runRestoreBackup(backupId, {
    stateRoot,
    backupsDirectory,
    installRoot,
    operationsEnv,
    log,
    run,
    atomicJson,
    pathExists,
    resolvePostgresTool,
    postgresConnectionArguments,
    postgresEnvironment,
    backupPassphrase,
    storageBackupRoot,
    stopWriterServices,
    startAllServices,
    waitForPublicReadiness,
  });
}

export function applyPerformanceRequest(request, options = {}) {
  return runPerformanceRequest(request, options, {
    installRoot,
    homeRoot,
    envPath,
    log,
    run,
    runLauncher,
    hasSystemdTarget,
    waitForPublicReadiness,
  });
}

// `backupsOnly`: the server runs this as its own user, and updates and
// performance changes need more rights than that.
function* processRequests({ io, guarded }, { backupsOnly = false } = {}) {
  let release;
  try {
    yield* guarded(io(() => mkdir(stateRoot, { recursive: true })));
    release = yield* guarded(
      io(() => acquireOperationsLock({ stateRoot, log })),
    );
    if (!release) return;
    yield* guarded(io(() => mkdir(operationsDirectory, { recursive: true })));
    yield* guarded(io(() => mkdir(backupsDirectory, { recursive: true })));
    // Docker uses manual Compose unless MEMEX_UPDATER_URL is configured.
    const dockerMode =
      !backupsOnly && Boolean(operationsEnv.MEMEX_DOCKER_INGRESS);
    const hasDockerUpdater =
      dockerMode && Boolean(operationsEnv.MEMEX_UPDATER_URL?.trim());
    const updaterStatus = hasDockerUpdater
      ? yield* guarded(io(() => readDockerUpdaterStatus(operationsEnv)))
      : null;
    const entries = yield* guarded(io(() => readdir(operationsDirectory)));
    for (const filename of entries.sort()) {
      if (!filename.endsWith(".json")) continue;
      if (
        dockerMode &&
        !filename.startsWith("performance-request-") &&
        !(hasDockerUpdater && filename === "update-request.json")
      )
        continue;
      if (backupsOnly && !filename.startsWith("backup-request-")) continue;
      if (updaterStatus?.running && filename !== "update-request.json")
        continue;
      const source = path.join(operationsDirectory, filename);
      try {
        const request = JSON.parse(
          yield* guarded(io(() => readFile(source, "utf8"))),
        );
        if (filename === "update-request.json") {
          if (hasDockerUpdater) {
            const outcome = yield* guarded(
              io(() =>
                syncDockerUpdateRequest({
                  operationsEnv,
                  request,
                  stateRoot,
                  atomicJson,
                  log,
                }),
              ),
            );
            if (!outcome.done) continue;
            if (outcome.failed) {
              throw new Error(outcome.error ?? "Docker update failed");
            }
          } else {
            yield* guarded(io(() => applyUpdate(request)));
          }
        } else if (filename.startsWith("backup-request-")) {
          yield* guarded(
            io(() =>
              createBackup(
                request.reason === "scheduled" ? "scheduled" : "manual",
              ),
            ),
          );
        } else if (filename.startsWith("performance-request-")) {
          yield* guarded(
            io(() => applyPerformanceRequest(request, { env: operationsEnv })),
          );
        } else {
          continue;
        }
        yield* guarded(io(() => rename(source, `${source}.complete`)));
      } catch (error) {
        log(`Operation ${filename} failed: ${messageOf(error)}`);
        yield* guarded(
          io(() =>
            atomicJson(`${source}.error`, {
              failedAt: new Date().toISOString(),
              error: messageOf(error),
            }),
          ),
        );
        yield* guarded(
          io(() => rename(source, `${source}.failed`).catch(() => undefined)),
        );
      }
    }
    yield* guarded(io(() => pruneOperationHistory()));
    if (backupsOnly || dockerMode) return;

    let lastBackup = null;
    try {
      lastBackup = JSON.parse(
        yield* guarded(
          io(() => readFile(path.join(stateRoot, "last-backup.json"), "utf8")),
        ),
      );
    } catch {
      /* No usable backup record. */
    }
    if (
      !lastBackup?.completedAt ||
      Date.parse(lastBackup.completedAt) +
        scheduledBackupIntervalHours * 3_600_000 <
        Date.now()
    ) {
      yield* guarded(io(() => createBackup("scheduled")));
    }
  } finally {
    if (release) yield* io(() => release());
  }
}

// The restore command must still start when the installed packages are missing.
async function runRequests(options) {
  if (running) return;
  running = true;
  try {
    const { Effect } = await import("effect");
    const operations = await import("../../../../server/launcher/io.mjs");
    await Effect.runPromise(
      Effect.gen(() => processRequests(operations, options)),
    );
  } finally {
    running = false;
  }
}

async function pruneOperationHistory() {
  const retention = positiveInteger(
    process.env.MEMEX_OPERATION_HISTORY_RETENTION_COUNT,
    100,
    20,
  );
  const candidates = (
    await Promise.all(
      (await readdir(operationsDirectory, { withFileTypes: true }))
        .filter(
          (entry) =>
            entry.isFile() && /\.(complete|failed|error)$/.test(entry.name),
        )
        .map(async (entry) => {
          const filePath = path.join(operationsDirectory, entry.name);
          return {
            filePath,
            modifiedAt: (await stat(filePath)).mtimeMs,
          };
        }),
    )
  ).sort((left, right) => right.modifiedAt - left.modifiedAt);
  await Promise.all(
    candidates
      .slice(retention)
      .map(({ filePath }) => rm(filePath, { force: true })),
  );
}

async function main() {
  const [command, argument, ...options] = process.argv.slice(2);
  const admin =
    command === "process-admin-requests" || command === "admin-update";
  if (admin && process.getuid?.() === 0)
    throw new OperatorError("Run Memex operations as the service account");
  if (process.env.MEMEX_ENV_FILE) {
    const { parseEnvFile } = await import(launcherModuleUrl("config.mjs"));
    let envText;
    try {
      envText = await readFile(envPath, "utf8");
    } catch (error) {
      if (error?.code === "EACCES" || error?.code === "EPERM") {
        throw new OperatorError(
          `Permission denied reading ${envPath}. Run with sudo.`,
        );
      }
      throw error;
    }
    operationsEnv = {
      ...parseEnvFile(envText),
      ...process.env,
    };
  }
  const opsEnabled = isSelfHostedOpsEnabled(operationsEnv);
  const inTurn = (operation) => runInTurn({ stateRoot, log }, operation);

  if (admin) {
    const { adminOperation } = await import("./admin-operations.mjs");
    await inTurn(() =>
      runEffect(
        adminOperation({
          command,
          argument,
          operationsDirectory,
          installRoot,
          updateOptions,
          discoveryOrigin:
            operationsEnv.MEMEX_INTERNAL_READINESS_URL ||
            operationsEnv.MEMEX_PUBLIC_ORIGIN,
          atomicJson,
          log,
          waitForPublicReadiness,
        }),
      ),
    );
  } else if (command === "backup") {
    await inTurn(() => createBackup("cli"));
  } else if (command === "process-backup-requests") {
    await runRequests({ backupsOnly: true });
  } else if (command === "test-backup-location") {
    // Settings come over stdin, so the keys never show in a process list.
    let input = "";
    for await (const chunk of process.stdin) input += chunk;
    try {
      await createBackupLocation(JSON.parse(input), installRoot).test();
    } catch (error) {
      // The server shows this one line to the admin.
      process.stderr.write(`Error: ${messageOf(error)}\n`);
      process.exitCode = 1;
    }
  } else if (command === "backup-before-migrate") {
    if (!opsEnabled) {
      log("Skipping pre-migration backup (self-hosted operations disabled)");
      return;
    }
    await createBackup("before-migration");
  } else if (command === "restore") {
    if (!argument) {
      throw new OperatorError("Usage: runner.mjs restore <backup-id>");
    }
    requireStoppedWriters(operationsEnv, options);
    await inTurn(() => restoreBackup(argument));
  } else if (command === "restore-latest") {
    if (!opsEnabled) {
      log(
        "Skipping automatic restore-latest (self-hosted operations disabled)",
      );
      return;
    }
    requireStoppedWriters(operationsEnv, [argument]);
    await inTurn(async () => {
      const backup = JSON.parse(
        await readFile(path.join(stateRoot, "last-backup.json"), "utf8"),
      );
      if (typeof backup.backupId !== "string") {
        throw new Error("Latest backup metadata is invalid");
      }
      await restoreBackup(backup.backupId);
    });
  } else if (command === "update") {
    if (!argument) {
      throw new OperatorError(
        "Usage: runner.mjs update <release-manifest-json>",
      );
    }
    const release = JSON.parse(await readFile(argument, "utf8"));
    await inTurn(() => applyUpdate({ release }));
  } else {
    if (!opsEnabled) {
      log("Self-hosted operations loop disabled; exiting cleanly");
      return;
    }
    log("Operations runner started");
    const tick = () =>
      runRequests().catch((error) => {
        log(`Operations cycle failed: ${messageOf(error)}`);
      });
    await tick();
    setInterval(() => void tick(), pollIntervalMs);
  }
}

// True through a symlinked install root too (/opt/memex/current).
if (import.meta.main) {
  try {
    await main();
  } catch (error) {
    if (error instanceof OperatorError || process.argv[2] === "admin-update") {
      process.stderr.write(`Error: ${error.message}\n`);
      process.exitCode = 1;
    } else {
      throw error;
    }
  }
}
