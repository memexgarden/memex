import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

const STATUS_FILENAME = "status.json";

function defaultUpdaterStatus() {
  return {
    state: "idle",
    operationId: null,
    phase: null,
    startedAt: null,
    updatedAt: null,
    completedAt: null,
    failedAt: null,
    fromVersion: null,
    toVersion: null,
    fromSchemaVersion: null,
    toSchemaVersion: null,
    backupId: null,
    backupCompletedAt: null,
    changedServices: [],
    migrationsStarted: false,
    pendingUpdaterImage: null,
    error: null,
    recovery: null,
  };
}

export async function readUpdaterStatus(stateDir) {
  const filePath = path.join(stateDir, STATUS_FILENAME);
  try {
    const raw = await readFile(filePath, "utf8");
    return { ...defaultUpdaterStatus(), ...JSON.parse(raw) };
  } catch (error) {
    if (error?.code === "ENOENT") return defaultUpdaterStatus();
    throw error;
  }
}

export async function writeUpdaterStatus(stateDir, nextStatus) {
  await mkdir(stateDir, { recursive: true, mode: 0o700 });
  const filePath = path.join(stateDir, STATUS_FILENAME);
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  const payload = {
    ...defaultUpdaterStatus(),
    ...nextStatus,
    updatedAt: new Date().toISOString(),
  };
  await writeFile(tmpPath, `${JSON.stringify(payload, null, 2)}\n`, {
    mode: 0o600,
  });
  await rename(tmpPath, filePath);
  return payload;
}
