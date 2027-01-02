import { readFile } from "node:fs/promises";
import path from "node:path";

async function readUpdaterToken(operationsEnv) {
  if (operationsEnv.MEMEX_UPDATER_TOKEN?.trim()) {
    return operationsEnv.MEMEX_UPDATER_TOKEN.trim();
  }
  const tokenFile = operationsEnv.MEMEX_UPDATER_TOKEN_FILE?.trim();
  if (!tokenFile) return "";
  try {
    return (await readFile(tokenFile, "utf8")).trim();
  } catch {
    return "";
  }
}

async function updaterFetch(updaterUrl, pathname, token, options = {}) {
  const response = await fetch(new URL(pathname, updaterUrl), {
    ...options,
    headers: {
      accept: "application/json",
      authorization: `Bearer ${token}`,
      ...(options.body ? { "content-type": "application/json" } : {}),
      ...(options.headers ?? {}),
    },
    signal: AbortSignal.timeout(options.timeoutMs ?? 15_000),
  });
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(
      body?.message ||
        body?.error ||
        `Updater request ${pathname} failed (${response.status})`,
    );
  }
  return body;
}

export function usesSystemPostgresTools(operationsEnv) {
  const host = operationsEnv.POSTGRES_HOST?.trim() ?? "";
  return (
    operationsEnv.MEMEX_MANAGED_DEPLOYMENT === "true" ||
    operationsEnv.MEMEX_LAUNCHER_MODE === "railway" ||
    (Boolean(host) &&
      !/^(127\.0\.0\.1|localhost|::1|0\.0\.0\.0|::)$/i.test(host))
  );
}

export async function readDockerUpdaterStatus(operationsEnv) {
  const updaterUrl = operationsEnv.MEMEX_UPDATER_URL?.trim();
  if (!updaterUrl) return null;
  const token = await readUpdaterToken(operationsEnv);
  if (!token) return null;
  try {
    return await updaterFetch(updaterUrl, "/status", token);
  } catch {
    return null;
  }
}

/**
 * Coordinates an update-request.json entry with the dedicated Docker updater.
 * Returns { done: false } while the updater is running so the operations lock
 * is released before the updater executes a pre-migration backup inside memex.
 */
export async function syncDockerUpdateRequest({
  operationsEnv,
  request,
  stateRoot,
  atomicJson,
  log,
}) {
  const updaterUrl = operationsEnv.MEMEX_UPDATER_URL?.trim();
  if (!updaterUrl) {
    throw new Error("MEMEX_UPDATER_URL is not configured");
  }
  const token = await readUpdaterToken(operationsEnv);
  if (!token) {
    throw new Error("Updater authentication token is unavailable");
  }
  const targetVersion = request.release?.version;
  if (!targetVersion) {
    throw new Error("Update request is missing target release version");
  }
  const requestId =
    typeof request.requestedAt === "string" && request.requestedAt.trim()
      ? request.requestedAt.trim()
      : null;
  const statusPath = path.join(stateRoot, "last-update.json");
  const current = await updaterFetch(updaterUrl, "/status", token);

  if (current.toVersion === targetVersion) {
    if (current.state === "complete") {
      await atomicJson(statusPath, {
        state: "complete",
        completedAt: current.completedAt ?? new Date().toISOString(),
        fromVersion: current.fromVersion,
        toVersion: current.toVersion,
        version: current.toVersion,
        backupId: current.backupId ?? null,
      });
      log(`Docker updater completed update to ${targetVersion}`);
      return { done: true, failed: false };
    }
    const sameAttempt = !requestId || current.requestId === requestId;
    if (
      sameAttempt &&
      (current.state === "failed" || current.state === "rolled_back")
    ) {
      await atomicJson(statusPath, {
        state: "failed",
        failedAt: current.failedAt ?? new Date().toISOString(),
        fromVersion: current.fromVersion,
        toVersion: current.toVersion,
        backupId: current.backupId ?? null,
        error: current.error ?? "Docker update failed",
        recovery: current.recovery ?? null,
      });
      return {
        done: true,
        failed: true,
        error: current.error ?? "Docker update failed",
      };
    }
    if (current.running || current.state === "running") {
      await atomicJson(statusPath, {
        state: "running",
        startedAt: current.startedAt ?? new Date().toISOString(),
        fromVersion: current.fromVersion,
        toVersion: current.toVersion,
        phase: current.phase ?? null,
      });
      return { done: false, failed: false };
    }
  }

  const dispatched = await updaterFetch(updaterUrl, "/update", token, {
    method: "POST",
    body: JSON.stringify({
      operation: "update",
      instanceId: request.instanceId ?? operationsEnv.MEMEX_INSTANCE_ID ?? "",
      version: targetVersion,
      ...(requestId ? { requestId } : {}),
    }),
  });
  await atomicJson(statusPath, {
    state: "running",
    startedAt: dispatched?.status?.startedAt ?? new Date().toISOString(),
    fromVersion:
      dispatched?.status?.fromVersion ??
      operationsEnv.MEMEX_SERVER_VERSION ??
      null,
    toVersion: targetVersion,
    phase: dispatched?.status?.phase ?? "verifying",
  });
  log(`Dispatched Docker update to ${targetVersion}`);
  return { done: false, failed: false };
}
