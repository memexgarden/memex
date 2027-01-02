import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import {
  buildReplacementContainerSpec,
  containerMatchesImage,
  DockerApiError,
} from "./docker-client.mjs";
import { ManifestError, selectSignedDockerRelease } from "./manifest.mjs";
import { readUpdaterStatus, writeUpdaterStatus } from "./state.mjs";

const SERVICE_REPLACE_ORDER = ["postgres", "qdrant", "memex"];

class UpdaterError extends Error {
  constructor(code, message, { rolledBack = false } = {}) {
    super(message);
    this.name = "UpdaterError";
    this.code = code;
    this.rolledBack = rolledBack;
  }
}

function toSafeFailureMessage(error) {
  if (
    error instanceof UpdaterError ||
    error instanceof DockerApiError ||
    error instanceof ManifestError
  ) {
    return error.message;
  }
  return "Unexpected updater error";
}

function serviceNameOf(container) {
  return container.Labels?.["com.docker.compose.service"] ?? "";
}

function cleanContainerName(name) {
  return String(name ?? "").replace(/^\/+/, "");
}

function resolveSocketBind(currentUpdater, containerSocketPath) {
  const mounts = Array.isArray(currentUpdater?.Mounts)
    ? currentUpdater.Mounts
    : [];
  const socketMount = mounts.find(
    (entry) => entry?.Destination === containerSocketPath && entry?.Source,
  );
  if (socketMount) {
    return `${socketMount.Source}:${containerSocketPath}`;
  }
  const binds = Array.isArray(currentUpdater?.HostConfig?.Binds)
    ? currentUpdater.HostConfig.Binds
    : [];
  const matchingBind = binds.find((entry) => {
    const parts = String(entry).split(":");
    return parts.length >= 2 && parts[1] === containerSocketPath;
  });
  if (matchingBind) {
    return matchingBind;
  }
  return `${containerSocketPath}:${containerSocketPath}`;
}

async function fetchManifestJson(url, { timeoutMs = 15_000, fetchFn = fetch }) {
  let response;
  try {
    response = await fetchFn(url, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    throw new UpdaterError(
      "manifest_fetch_failed",
      "Could not download the signed release manifest",
    );
  }
  if (!response.ok) {
    throw new UpdaterError(
      "manifest_fetch_failed",
      `Release manifest request failed (HTTP ${response.status})`,
    );
  }
  try {
    return await response.json();
  } catch {
    throw new UpdaterError(
      "manifest_parse_failed",
      "Release manifest response was not valid JSON",
    );
  }
}

async function waitForMemexVersion({
  memexBaseUrl,
  expectedVersion,
  timeoutMs = 180_000,
  fetchFn = fetch,
}) {
  const deadline = Date.now() + timeoutMs;
  let lastReason = "Memex did not become ready before timeout";
  while (Date.now() < deadline) {
    try {
      const ready = await fetchFn(new URL("/readyz", memexBaseUrl), {
        signal: AbortSignal.timeout(10_000),
      });
      if (!ready.ok) {
        lastReason = `Memex readiness check returned HTTP ${ready.status}`;
        await sleep(2_000);
        continue;
      }
      const discoveryResponse = await fetchFn(
        new URL("/.well-known/mem?schemaVersion=2", memexBaseUrl),
        {
          headers: { accept: "application/json" },
          signal: AbortSignal.timeout(10_000),
        },
      );
      if (!discoveryResponse.ok) {
        lastReason = `Memex discovery check returned HTTP ${discoveryResponse.status}`;
        await sleep(2_000);
        continue;
      }
      const discovery = await discoveryResponse.json();
      if (!expectedVersion || discovery.serverVersion === expectedVersion) {
        return discovery;
      }
      lastReason = "Memex started with a different version than requested";
    } catch {
      lastReason = "Could not reach Memex readiness endpoint";
    }
    await sleep(2_000);
  }
  throw new UpdaterError("readiness_timeout", lastReason);
}

export function createUpdaterEngine({
  docker,
  trust,
  stateDir,
  projectName,
  selfContainerId = null,
  memexBaseUrl = "http://memex:8080",
  fetchFn = fetch,
  readinessTimeoutMs = 180_000,
  log = (line) => process.stdout.write(`[memex-updater] ${line}\n`),
}) {
  let activeRun = null;

  async function save(patch) {
    const current = await readUpdaterStatus(stateDir);
    return writeUpdaterStatus(stateDir, { ...current, ...patch });
  }

  async function getProjectServices() {
    const containers = await docker.listProjectContainers(projectName);
    const byService = new Map();
    for (const summary of containers) {
      const service = serviceNameOf(summary);
      if (!service) continue;
      if (cleanContainerName(summary.Names?.[0]).includes("-previous-")) {
        continue;
      }
      const inspected = await docker.inspectContainer(summary.Id);
      byService.set(service, inspected);
    }
    return byService;
  }

  async function readLiveMemexInfo() {
    try {
      const response = await fetchFn(
        new URL("/.well-known/mem?schemaVersion=2", memexBaseUrl),
        {
          headers: { accept: "application/json" },
          signal: AbortSignal.timeout(10_000),
        },
      );
      if (!response.ok) return null;
      return await response.json();
    } catch {
      return null;
    }
  }

  async function reconcileOnStartup() {
    const status = await readUpdaterStatus(stateDir);
    if (status.state !== "running") return status;

    if (status.phase === "replacing_updater" && status.pendingUpdaterImage) {
      const self = selfContainerId
        ? await docker.inspectContainer(selfContainerId).catch(() => null)
        : null;
      const targetInfo = await docker
        .inspectImage(status.pendingUpdaterImage)
        .catch(() => null);
      if (
        !self ||
        containerMatchesImage(self, status.pendingUpdaterImage, targetInfo)
      ) {
        log(`Completed updater self-upgrade to ${status.toVersion}`);
        return save({
          state: "complete",
          phase: "complete",
          completedAt: new Date().toISOString(),
          pendingUpdaterImage: null,
          error: null,
          recovery: null,
        });
      }
      return save({
        state: "failed",
        phase: "updater_self_upgrade_failed",
        failedAt: new Date().toISOString(),
        pendingUpdaterImage: null,
        error: "Updater self-upgrade rolled back to the previous image.",
        recovery:
          "Memex updated, but the updater container rolled back. Check docker compose logs updater and retry the update.",
      });
    }

    const live = await readLiveMemexInfo();
    if (live?.serverVersion && live.serverVersion === status.toVersion) {
      return save({
        state: "complete",
        phase: "complete",
        completedAt: new Date().toISOString(),
        pendingUpdaterImage: null,
        error: null,
        recovery: null,
      });
    }

    return save({
      state: "failed",
      phase: "interrupted",
      failedAt: new Date().toISOString(),
      error: `Update to ${status.toVersion ?? "unknown"} was interrupted before completion.`,
      recovery: status.backupId
        ? `Check container logs and restore backup ${status.backupId} if needed before retrying.`
        : "Check container logs with docker compose logs and retry the update.",
    });
  }

  async function runPreMigrationBackup(memexContainer) {
    const result = await docker.execInContainer(memexContainer.Id, [
      "node",
      "client/touchpoints/self-hosting/ops/runner.mjs",
      "backup",
    ]);
    if (result.exitCode !== 0) {
      throw new UpdaterError(
        "backup_failed",
        `Pre-migration backup failed (exit ${result.exitCode})`,
      );
    }
    const readMeta = await docker.execInContainer(memexContainer.Id, [
      "node",
      "-e",
      "const fs=require('node:fs'); console.log(fs.readFileSync('/data/state/last-backup.json','utf8'));",
    ]);
    if (readMeta.exitCode !== 0) {
      throw new UpdaterError(
        "backup_metadata_unreadable",
        "Could not verify completed pre-migration backup metadata",
      );
    }
    let metadata;
    try {
      metadata = JSON.parse(readMeta.output.trim());
    } catch {
      throw new UpdaterError(
        "backup_metadata_invalid",
        "Pre-migration backup metadata is not valid JSON",
      );
    }
    if (!metadata?.backupId || !metadata?.completedAt) {
      throw new UpdaterError(
        "backup_metadata_incomplete",
        "Pre-migration backup metadata is incomplete",
      );
    }
    return metadata;
  }

  async function swapSingleContainer({
    service,
    current,
    targetImage,
    allowRollback,
    verifyReady,
  }) {
    const originalName = cleanContainerName(current.Name);
    const backupName = `${originalName}-previous-${Date.now()}`;
    const spec = buildReplacementContainerSpec(current, targetImage);
    await docker.stopContainer(current.Id);
    await docker.renameContainer(current.Id, backupName);
    let created = null;
    try {
      created = await docker.createContainer(originalName, spec);
      await docker.startContainer(created.Id);
      await docker.waitContainerHealthy(created.Id, {
        timeoutMs: readinessTimeoutMs,
      });
      if (verifyReady) {
        await verifyReady(created.Id);
      }
      await docker
        .removeContainer(current.Id, { force: true })
        .catch(() => undefined);
      return { id: created.Id, rolledBack: false };
    } catch (error) {
      const safeReason = toSafeFailureMessage(error);
      if (allowRollback) {
        log(
          `${service} failed readiness (${safeReason}); rolling back to previous container`,
        );
        if (created?.Id) {
          await docker.stopContainer(created.Id, 30).catch(() => undefined);
          await docker
            .removeContainer(created.Id, { force: true })
            .catch(() => undefined);
        }
        await docker.renameContainer(current.Id, originalName);
        await docker.startContainer(current.Id);
        await docker
          .waitContainerHealthy(current.Id, { timeoutMs: readinessTimeoutMs })
          .catch(() => undefined);
        throw new UpdaterError(
          "rolled_back",
          `${service} failed readiness and was rolled back to the previous image: ${safeReason}`,
          { rolledBack: true },
        );
      }
      throw error;
    }
  }

  async function spawnSelfUpgradeHelper(currentUpdater, targetImage) {
    const helperName = `${cleanContainerName(currentUpdater.Name)}-self-upgrade-${Date.now()}`;
    const socketBind = resolveSocketBind(currentUpdater, docker.socketPath);
    const securityOpt = Array.isArray(currentUpdater.HostConfig?.SecurityOpt)
      ? [...currentUpdater.HostConfig.SecurityOpt]
      : undefined;
    const helperSpec = {
      Image: targetImage,
      Entrypoint: ["node"],
      Cmd: ["/app/updater/self-upgrade.mjs", currentUpdater.Id, targetImage],
      Env: [`MEMEX_DOCKER_SOCKET=${docker.socketPath}`],
      Labels: {
        "com.docker.compose.project": projectName,
        "memex.updater.helper": "true",
      },
      HostConfig: {
        AutoRemove: true,
        Binds: [socketBind],
        ...(securityOpt ? { SecurityOpt: securityOpt } : {}),
      },
    };
    const created = await docker.createContainer(helperName, helperSpec);
    await docker.startContainer(created.Id);
  }

  async function executeUpdate({
    requestedVersion = null,
    requestId = null,
  } = {}) {
    const existing = await readUpdaterStatus(stateDir);
    if (
      existing.state === "complete" &&
      requestedVersion &&
      existing.toVersion === requestedVersion
    ) {
      return existing;
    }

    const operationId = randomUUID();
    const live = await readLiveMemexInfo();
    const currentVersion = live?.serverVersion || trust.version;
    // Discovery's schemaVersion is the /.well-known/mem format version (2),
    // not the release schemaVersion. Track the installed release schemaVersion
    // from the last completed update or the updater's own release metadata.
    const currentSchemaVersion = Number(
      existing.state === "complete" &&
        Number.isSafeInteger(existing.toSchemaVersion)
        ? existing.toSchemaVersion
        : (trust.schemaVersion ?? 0),
    );

    if (!trust.releaseManifestUrl) {
      throw new UpdaterError(
        "missing_manifest_url",
        "MEMEX_RELEASE_MANIFEST_URL is not configured on updater",
      );
    }

    await save({
      state: "running",
      operationId,
      requestId,
      phase: "verifying",
      startedAt: new Date().toISOString(),
      completedAt: null,
      failedAt: null,
      fromVersion: currentVersion,
      toVersion: requestedVersion,
      fromSchemaVersion: currentSchemaVersion,
      toSchemaVersion: null,
      backupId: null,
      backupCompletedAt: null,
      changedServices: [],
      migrationsStarted: false,
      pendingUpdaterImage: null,
      error: null,
      recovery: null,
    });

    let backupId = null;
    let schemaChanged = false;
    let migrationsStarted = false;

    try {
      const document = await fetchManifestJson(trust.releaseManifestUrl, {
        timeoutMs: 15_000,
        fetchFn,
      });
      const selected = selectSignedDockerRelease({
        document,
        trust,
        currentVersion,
        currentSchemaVersion,
        requestedVersion,
      });
      if (!selected) {
        return await save({
          state: "complete",
          phase: "up_to_date",
          completedAt: new Date().toISOString(),
          toVersion: currentVersion,
          toSchemaVersion: currentSchemaVersion,
        });
      }

      const { release, images } = selected;
      schemaChanged = release.schemaVersion > currentSchemaVersion;

      const services = await getProjectServices();
      const memexContainer = services.get("memex");
      if (!memexContainer) {
        throw new UpdaterError(
          "missing_memex_container",
          `Could not find memex container in Compose project "${projectName}"`,
        );
      }

      await save({
        phase: "pulling",
        toVersion: release.version,
        toSchemaVersion: release.schemaVersion,
      });

      const changedServices = [];
      for (const service of [...SERVICE_REPLACE_ORDER, "updater"]) {
        const current = services.get(service);
        if (!current) continue;
        const targetImage = images[service];
        const inspectedImage = await docker.inspectImage(targetImage);
        if (containerMatchesImage(current, targetImage, inspectedImage)) {
          continue;
        }
        changedServices.push(service);
      }

      if (changedServices.length === 0) {
        return await save({
          state: "complete",
          phase: "up_to_date",
          completedAt: new Date().toISOString(),
          toVersion: release.version,
          toSchemaVersion: release.schemaVersion,
          changedServices: [],
        });
      }

      if (release.requiresBackup !== false || schemaChanged) {
        await save({ phase: "backing_up", changedServices });
        log(`Requesting pre-migration backup before ${release.version}`);
        const backup = await runPreMigrationBackup(memexContainer);
        backupId = backup.backupId;
        await save({
          backupId: backup.backupId,
          backupCompletedAt: backup.completedAt,
        });
      }

      await save({ phase: "pulling", changedServices });
      for (const service of changedServices) {
        log(`Pulling verified image for ${service}: ${images[service]}`);
        const pulled = await docker.pullImage(images[service]);
        if (!pulled?.Id) {
          throw new UpdaterError(
            "image_pull_failed",
            `Verified image for ${service} is unavailable after pull`,
          );
        }
      }

      for (const service of SERVICE_REPLACE_ORDER) {
        if (!changedServices.includes(service)) continue;
        const current = services.get(service);
        const allowRollback = service === "memex" ? !schemaChanged : false;
        if (service === "memex" && schemaChanged) {
          migrationsStarted = true;
        }
        await save({
          phase: `replacing_${service}`,
          migrationsStarted,
        });
        log(`Replacing ${service} with ${images[service]}`);
        await swapSingleContainer({
          service,
          current,
          targetImage: images[service],
          allowRollback,
          verifyReady:
            service === "memex"
              ? () =>
                  waitForMemexVersion({
                    memexBaseUrl,
                    expectedVersion: release.version,
                    timeoutMs: readinessTimeoutMs,
                    fetchFn,
                  })
              : null,
        });
      }

      if (changedServices.includes("updater") && services.has("updater")) {
        const currentUpdater = services.get("updater");
        await save({
          phase: "replacing_updater",
          pendingUpdaterImage: images.updater,
        });
        log(`Spawning self-upgrade helper for updater: ${images.updater}`);
        await spawnSelfUpgradeHelper(currentUpdater, images.updater);
        return await readUpdaterStatus(stateDir);
      }

      log(`Update to ${release.version} completed`);
      return await save({
        state: "complete",
        phase: "complete",
        completedAt: new Date().toISOString(),
        error: null,
        recovery: null,
      });
    } catch (error) {
      const safeMessage = toSafeFailureMessage(error);
      const rolledBack = Boolean(error?.rolledBack);
      const recovery = rolledBack
        ? "The previous memex container was restored automatically. Review container logs before retrying."
        : migrationsStarted
          ? `Migrations may have started. Do not downgrade memex without restoring backup ${backupId ?? "from /backups"}. Run docker compose stop memex, pin the previous MEMEX_IMAGE in .env, restore the backup with docker compose run --rm --entrypoint node memex client/touchpoints/self-hosting/ops/runner.mjs restore ${backupId ?? "<backup-id>"}, then run docker compose up -d --wait.`
          : "No database migration ran. Check docker compose logs updater and retry the update.";
      log(
        `Update failed (${rolledBack ? "rolled back" : "stopped"}): ${safeMessage}`,
      );
      if (migrationsStarted) {
        log(`Recovery guidance (backup ${backupId ?? "unknown"}): ${recovery}`);
      }
      return await save({
        state: rolledBack ? "rolled_back" : "failed",
        phase: rolledBack ? "rolled_back" : "failed",
        failedAt: new Date().toISOString(),
        error: safeMessage,
        recovery,
      });
    }
  }

  function startUpdate({ requestedVersion = null, requestId = null } = {}) {
    if (activeRun) {
      return { started: false, promise: activeRun };
    }
    const promise = executeUpdate({ requestedVersion, requestId }).finally(
      () => {
        activeRun = null;
      },
    );
    activeRun = promise;
    return { started: true, promise };
  }

  return {
    getStatus: () => readUpdaterStatus(stateDir),
    isRunning: () => activeRun !== null,
    reconcileOnStartup,
    startUpdate,
    executeUpdate,
  };
}
