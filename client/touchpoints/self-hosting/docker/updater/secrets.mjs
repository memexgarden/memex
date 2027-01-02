import { randomBytes } from "node:crypto";
import { chmod, chown, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

const MEMEX_UID = 1000;
const MEMEX_GID = 1000;
const POSTGRES_UID = 999;

async function ensureSecretFile(filePath, { overrideValue, mode, uid, gid }) {
  try {
    const existing = (await readFile(filePath, "utf8")).trim();
    if (existing) return existing;
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
  const value = overrideValue?.trim() || randomBytes(32).toString("hex");
  await writeFile(filePath, `${value}\n`, { mode, flag: "wx" }).catch(
    async (error) => {
      if (error?.code !== "EEXIST") throw error;
    },
  );
  await chmod(filePath, mode).catch(() => undefined);
  if (uid !== undefined && gid !== undefined && process.getuid?.() === 0) {
    await chown(filePath, uid, gid).catch(() => undefined);
  }
  return (await readFile(filePath, "utf8")).trim();
}

function escapeYamlDoubleQuoted(value) {
  return value.replaceAll("\\", "\\\\").replaceAll('"', '\\"');
}

/**
 * Generates first-run credentials shared across containers without overwriting
 * existing secrets. Only the updater mounts the secrets volume read-write.
 */
export async function ensureContainerSecrets({
  secretsDir,
  env = process.env,
}) {
  await mkdir(secretsDir, { recursive: true, mode: 0o755 });
  await chmod(secretsDir, 0o755).catch(() => undefined);

  const postgresPassword = await ensureSecretFile(
    path.join(secretsDir, "postgres-password"),
    {
      overrideValue: env.POSTGRES_PASSWORD,
      mode: 0o640,
      uid: POSTGRES_UID,
      gid: MEMEX_GID,
    },
  );
  const qdrantApiKey = await ensureSecretFile(
    path.join(secretsDir, "qdrant-api-key"),
    {
      overrideValue: env.QDRANT_API_KEY,
      mode: 0o644,
      uid: 0,
      gid: MEMEX_GID,
    },
  );
  const updaterToken = await ensureSecretFile(
    path.join(secretsDir, "updater-token"),
    {
      overrideValue: env.MEMEX_UPDATER_TOKEN,
      mode: 0o640,
      uid: 0,
      gid: MEMEX_GID,
    },
  );

  // Qdrant reads this generated file from the read-only secrets mount so the
  // operator never has to copy API keys into .env on first boot.
  const qdrantConfigPath = path.join(secretsDir, "qdrant-config.yaml");
  const expectedConfig = [
    "service:",
    `  api_key: "${escapeYamlDoubleQuoted(qdrantApiKey)}"`,
    "telemetry_disabled: true",
    "",
  ].join("\n");
  let existingConfig = "";
  try {
    existingConfig = await readFile(qdrantConfigPath, "utf8");
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
  if (existingConfig !== expectedConfig) {
    await writeFile(qdrantConfigPath, expectedConfig, { mode: 0o644 });
    await chmod(qdrantConfigPath, 0o644).catch(() => undefined);
    if (process.getuid?.() === 0) {
      await chown(qdrantConfigPath, 0, MEMEX_GID).catch(() => undefined);
    }
  }

  return {
    postgresPassword,
    qdrantApiKey,
    updaterToken,
  };
}
