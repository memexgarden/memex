/* global process, URL */
// Writes the instance configuration for a new self-hosted Memex: secrets,
// release metadata, the public origin, local storage, and backup defaults
// (backups stay off until an admin sets a location). No admin: the installer
// link authorizes the first claim on public Linux hosts.
//
// Usage: node configure.mjs --env-path <path> --home <path> --install-root <path> [--url <origin>]
import { Effect } from "effect";
import { randomBytes } from "node:crypto";
import { chmod, chown, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";

import { changeEnvFile } from "../../../../server/launcher/env-file.mjs";
import { shellQuote } from "../../../../server/launcher/exec.mjs";
import { deriveInstanceCredentials } from "../../../../server/launcher/instance-credentials.mjs";
import { io } from "../../../../server/launcher/io.mjs";
import {
  buildObjectStorageEnvironment,
  parseEnvFile,
  updateEnvironment,
} from "../../../../server/launcher/storage-environment.mjs";
import { buildFeatureEnvironment } from "../../../../server/launcher/feature-environment.mjs";
import {
  loadPerformanceProfilesEffect,
  validatePerformanceValues,
} from "../../../../server/launcher/performance.mjs";

import {
  buildOriginEnvironment,
  DEFAULT_PUBLIC_ORIGIN,
  discoverPublicOrigin,
  domainOrigin,
  parsePublicOrigin,
} from "../../../../server/launcher/public-origin.mjs";
import {
  readExternalServiceEnvironment,
  readReleaseMetadata,
} from "./external-env.mjs";

export { DEFAULT_PUBLIC_ORIGIN, parsePublicOrigin };
export const DEFAULT_INSTANCE_NAME = "My Memex";
export const DEFAULT_QDRANT_URL = "http://127.0.0.1:6333";
export const DEFAULT_QDRANT_PRIVATE_HTTP_HOST = "127.0.0.1";
export const DEFAULT_QDRANT_COLLECTION = "memex_search_v1";

export function buildQdrantEnvironment(currentEnvironment = {}) {
  const { serviceSecrets } = deriveInstanceCredentials(currentEnvironment, {
    generateRoot: true,
    includeDatabasePassword: false,
  });
  return {
    QDRANT_URL: currentEnvironment.QDRANT_URL?.trim() || DEFAULT_QDRANT_URL,
    QDRANT_PRIVATE_HTTP_HOST:
      currentEnvironment.QDRANT_PRIVATE_HTTP_HOST?.trim() ||
      DEFAULT_QDRANT_PRIVATE_HTTP_HOST,
    QDRANT_API_KEY: serviceSecrets.QDRANT_API_KEY,
    QDRANT_READ_API_KEY: serviceSecrets.QDRANT_READ_API_KEY,
    QDRANT_COLLECTION:
      currentEnvironment.QDRANT_COLLECTION?.trim() || DEFAULT_QDRANT_COLLECTION,
    QDRANT_SYNC_ENABLED: "true",
  };
}

const releaseMetadata = () => readReleaseMetadata(process.env);

// The instance's database password, signing secret and project keys. Values
// already in the env file are kept, so a re-run never changes them.
export function buildInstanceSecrets(currentEnvironment = {}) {
  return deriveInstanceCredentials(currentEnvironment, {
    generateRoot: true,
    includeDatabasePassword: true,
  }).instanceSecrets;
}

// Writes the env file and the state folders. Secrets and the settings an
// admin chose later (admin email, instance name, sign-up providers, storage,
// SMTP) keep their current values on a re-run.
/** A new instance starts on the Normal preset, which Admin settings then show. */
const loadDefaultPerformance = Effect.fnUntraced(function* () {
  const profiles = yield* loadPerformanceProfilesEffect();
  const { settingValues, envVars } = validatePerformanceValues(
    Object.fromEntries(
      profiles.settings.map((setting) => [setting.id, setting.values.normal]),
    ),
    profiles,
  );
  return { version: profiles.version, settingValues, envVars };
});

const writeDefaultPerformance = Effect.fnUntraced(
  function* (stateRoot, defaultPerformance) {
    const filename = path.join(stateRoot, "performance-settings.json");
    const settings = {
      version: defaultPerformance.version,
      preset: "normal",
      values: defaultPerformance.settingValues,
      updatedAt: new Date().toISOString(),
      updatedBy: "setup",
    };
    yield* io(() =>
      writeFile(filename, `${JSON.stringify(settings, null, 2)}\n`, {
        mode: 0o600,
      }),
    );
    return filename;
  },
);

// Protect the first claim wherever an operator publishes a native instance,
// including one that was initially reachable only through an SSH tunnel.
function setupAccess(current, publicOrigin) {
  if (
    current.MEMEX_ADMIN_EMAILS?.trim() ||
    current.MEMEX_SETUP_TOKEN?.trim() ||
    parsePublicOrigin(publicOrigin).local
  )
    return {};
  return { MEMEX_SETUP_TOKEN: randomBytes(32).toString("base64url") };
}

const writeConfigEffect = Effect.fnUntraced(function* (options) {
  const installRoot = path.resolve(options.installRoot);
  const envPath = path.resolve(options.envPath);
  const launcherHome = path.resolve(options.launcherHome);
  const stateRoot = path.resolve(
    options.stateRoot ?? path.join(launcherHome, "state"),
  );
  const webRoot = path.resolve(
    options.webRoot ?? path.join(installRoot, "dist/server/self-hosted/web"),
  );
  const detectedOrigin =
    options.detectUrl && !options.publicOrigin
      ? yield* discoverPublicOrigin(process.env)
      : DEFAULT_PUBLIC_ORIGIN;
  let publicOrigin;
  const release = releaseMetadata();
  const rawUid = process.env.MEMEX_HOST_UID ?? process.getuid?.() ?? "";
  const rawGid = process.env.MEMEX_HOST_GID ?? process.getgid?.() ?? "";
  const uid = Number(rawUid);
  const gid = Number(rawGid);
  if (!Number.isInteger(uid) || uid < 0 || !Number.isInteger(gid) || gid < 0) {
    return yield* Effect.fail(
      new Error("Installer host UID and GID are invalid"),
    );
  }
  yield* io(() =>
    mkdir(path.dirname(envPath), { recursive: true, mode: 0o750 }),
  );
  const stateDirectories = [
    stateRoot,
    path.join(stateRoot, "backups"),
    path.join(stateRoot, "operations"),
    path.join(stateRoot, "restore"),
  ];
  yield* Effect.all(
    stateDirectories.map((directory) =>
      io(() => mkdir(directory, { recursive: true, mode: 0o750 })),
    ),
    { concurrency: "unbounded" },
  );
  yield* io(() =>
    mkdir(path.join(installRoot, "secrets"), { recursive: true }),
  );
  const recoveryKeyPath = path.join(stateRoot, "backup-recovery-key");
  const existingRecoveryKey = yield* io(() =>
    readFile(recoveryKeyPath, "utf8"),
  ).pipe(
    Effect.map((value) => value.trim()),
    Effect.catch((error) =>
      error?.code === "ENOENT" ? Effect.succeed("") : Effect.fail(error),
    ),
  );
  const defaultPerformance = yield* loadDefaultPerformance();
  let recoveryKey = existingRecoveryKey;
  let isNewInstance = false;
  const log = (message) => {
    process.stderr.write(`${message}\n`);
  };
  yield* io(() =>
    changeEnvFile({ envPath, log }, (current) => {
      const currentEnvironment = parseEnvFile(current);
      isNewInstance = !currentEnvironment.JWT_SECRET;
      const originValues = buildOriginEnvironment(
        options.publicOrigin ||
          currentEnvironment.MEMEX_PUBLIC_ORIGIN ||
          detectedOrigin,
      );
      publicOrigin = originValues.MEMEX_PUBLIC_ORIGIN;
      const externalEnv = readExternalServiceEnvironment(process.env);
      const credentials = deriveInstanceCredentials(
        {
          ...currentEnvironment,
          ...(externalEnv.POSTGRES_DB
            ? { POSTGRES_DB: externalEnv.POSTGRES_DB }
            : {}),
          ...(externalEnv.POSTGRES_PASSWORD &&
          !currentEnvironment.POSTGRES_PASSWORD
            ? { POSTGRES_PASSWORD: externalEnv.POSTGRES_PASSWORD }
            : {}),
          ...(existingRecoveryKey
            ? { MEMEX_BACKUP_PASSPHRASE: existingRecoveryKey }
            : {}),
        },
        { generateRoot: true, includeDatabasePassword: true },
      );
      recoveryKey = existingRecoveryKey || credentials.backupPassphrase;

      const kept = (name, fallback) =>
        Object.hasOwn(currentEnvironment, name)
          ? currentEnvironment[name]
          : fallback;
      const keptAll = (values) =>
        Object.fromEntries(
          Object.entries(values).map(([name, value]) => [
            name,
            kept(name, value),
          ]),
        );
      const storageMode = kept("MEMEX_STORAGE_MODE", "local");
      const values = {
        ...(isNewInstance ? defaultPerformance.envVars : {}),
        MEMEX_LAUNCHER_MODE: "self-hosted",
        MEMEX_LAUNCHER_HOME: launcherHome,
        MEMEX_REPO_ROOT: installRoot,
        ...originValues,
        ...(process.env.MEMEX_DOCKER_INGRESS
          ? { MEMEX_DOCKER_INGRESS: process.env.MEMEX_DOCKER_INGRESS }
          : {}),
        ...(externalEnv.POSTGRES_HOST
          ? { POSTGRES_HOST: externalEnv.POSTGRES_HOST }
          : {}),
        ...(externalEnv.POSTGRES_PORT
          ? { POSTGRES_PORT: externalEnv.POSTGRES_PORT }
          : {}),
        ...(externalEnv.MEMEX_UPDATER_URL
          ? { MEMEX_UPDATER_URL: externalEnv.MEMEX_UPDATER_URL }
          : {}),
        ...(externalEnv.MEMEX_UPDATER_TOKEN_FILE
          ? { MEMEX_UPDATER_TOKEN_FILE: externalEnv.MEMEX_UPDATER_TOKEN_FILE }
          : {}),
        ...credentials.instanceSecrets,
        ...(externalEnv.POSTGRES_DB
          ? { POSTGRES_DB: externalEnv.POSTGRES_DB }
          : {}),
        ...(externalEnv.POSTGRES_USER
          ? { POSTGRES_USER: externalEnv.POSTGRES_USER }
          : {}),
        MEMEX_AUTH_MODE: "serve",
        BETTER_AUTH_SECRET: credentials.serviceSecrets.BETTER_AUTH_SECRET,
        MEMEX_AUTH_DATABASE_PASSWORD:
          credentials.serviceSecrets.MEMEX_AUTH_DATABASE_PASSWORD,
        MEMEX_AUTH_GATEWAY_SECRET:
          credentials.serviceSecrets.MEMEX_AUTH_GATEWAY_SECRET,
        MEMEX_WEB_ROOT: currentEnvironment.MEMEX_WEB_ROOT || webRoot,
        MEMEX_INSTANCE_ID: credentials.instanceId,
        MEMEX_INSTANCE_NAME:
          currentEnvironment.MEMEX_INSTANCE_NAME?.trim() ||
          DEFAULT_INSTANCE_NAME,
        MEMEX_ADMIN_EMAILS: kept("MEMEX_ADMIN_EMAILS", ""),
        ...(options.detectUrl
          ? setupAccess(currentEnvironment, publicOrigin)
          : {}),
        MEMEX_HOST_UID: String(uid),
        MEMEX_HOST_GID: String(gid),
        MEMEX_BUNDLE_DIR: installRoot,
        MEMEX_STATE_ROOT: stateRoot,
        MEMEX_SERVER_VERSION: release.serverVersion,
        MEMEX_MIN_EXTENSION_VERSION: release.minExtensionVersion,
        MEMEX_RECOMMENDED_EXTENSION_VERSION:
          release.recommendedExtensionVersion,
        MEMEX_SCHEMA_VERSION: release.schemaVersion,
        MEMEX_COMPATIBILITY_RECORD_ID: `${release.serverVersion}:protocol-1`,
        MEMEX_RELEASE_CHANNEL:
          externalEnv.MEMEX_RELEASE_CHANNEL ||
          kept("MEMEX_RELEASE_CHANNEL", "stable"),
        MEMEX_RELEASE_MANIFEST_URL: release.releaseManifestUrl,
        MEMEX_RELEASE_PUBLIC_KEY_FILE:
          currentEnvironment.MEMEX_RELEASE_PUBLIC_KEY_FILE ||
          path.join(installRoot, "secrets", "memex-release-public-key.pem"),
        MEMEX_RELEASE_KEY_ID: release.releaseKeyId,
        MEMEX_EMAIL_AUTH_ENABLED: "true",
        ...keptAll({
          SMTP_ADMIN_EMAIL: "",
          SMTP_HOST: "",
          SMTP_PORT: "",
          SMTP_USER: "",
          SMTP_PASS: "",
          SMTP_SENDER_NAME: "Memex",
          MEMEX_AUTH_REDIRECT_URLS: "",
        }),
        PROVIDER_RUNTIME_CHATGPT_LOGIN_CLIENT_ID: "memex-chatgpt-self-hosted",
        PROVIDER_RUNTIME_CHATGPT_LOGIN_CLIENT_SECRET:
          credentials.serviceSecrets
            .PROVIDER_RUNTIME_CHATGPT_LOGIN_CLIENT_SECRET,
        PROVIDER_RUNTIME_CLAUDE_LOGIN_CLIENT_ID: "memex-claude-self-hosted",
        PROVIDER_RUNTIME_CLAUDE_LOGIN_CLIENT_SECRET:
          credentials.serviceSecrets
            .PROVIDER_RUNTIME_CLAUDE_LOGIN_CLIENT_SECRET,
        PROVIDER_RUNTIME_GROK_LOGIN_CLIENT_ID: "memex-grok-self-hosted",
        PROVIDER_RUNTIME_GROK_LOGIN_CLIENT_SECRET:
          credentials.serviceSecrets.PROVIDER_RUNTIME_GROK_LOGIN_CLIENT_SECRET,
        // Social posts and videos come from memex.garden, paid by the account
        // that the admin connects; a save before that offers the connection.
        ...keptAll(buildFeatureEnvironment({ socialProviderMode: "memex" })),
        OPENROUTER_KEY_ENCRYPTION_KEY:
          credentials.serviceSecrets.OPENROUTER_KEY_ENCRYPTION_KEY,
        AGENT_RUNTIME_INTERNAL_TOKEN:
          credentials.serviceSecrets.AGENT_RUNTIME_INTERNAL_TOKEN,
        PROVIDER_RUNTIME_INTERNAL_TOKEN:
          credentials.serviceSecrets.PROVIDER_RUNTIME_INTERNAL_TOKEN,
        PROVIDER_RUNTIME_ENCRYPTION_KEY:
          credentials.serviceSecrets.PROVIDER_RUNTIME_ENCRYPTION_KEY,
        MEDIA_TRANSCRIPTION_SERVICE_TOKEN:
          credentials.serviceSecrets.MEDIA_TRANSCRIPTION_SERVICE_TOKEN,
        BACKGROUND_WORKER_SERVICE_TOKEN:
          credentials.serviceSecrets.BACKGROUND_WORKER_SERVICE_TOKEN,
        ...buildQdrantEnvironment({
          ...currentEnvironment,
          ...(externalEnv.QDRANT_URL
            ? { QDRANT_URL: externalEnv.QDRANT_URL }
            : {}),
          ...(externalEnv.QDRANT_PRIVATE_HTTP_HOST
            ? {
                QDRANT_PRIVATE_HTTP_HOST: externalEnv.QDRANT_PRIVATE_HTTP_HOST,
              }
            : {}),
          ...(externalEnv.QDRANT_API_KEY
            ? { QDRANT_API_KEY: externalEnv.QDRANT_API_KEY }
            : {}),
          JWT_SECRET: credentials.all.JWT_SECRET,
        }),
        AI_ACTION_SIGNING_KEY: credentials.serviceSecrets.AI_ACTION_SIGNING_KEY,
        ...keptAll({
          XAI_API_KEY: "",
          MEMEX_MEDIA_TRANSCRIPTION_ENABLED: "false",
          MEMEX_BACKUP_INTERVAL_HOURS: "24",
          MEMEX_BACKUP_RETENTION_COUNT: "7",
        }),
        MEMEX_BACKUP_PASSPHRASE_FILE: recoveryKeyPath,
        MEMEX_STORAGE_MODE: storageMode,
        // An S3 setup saved in Settings stays as it is.
        ...(storageMode === "s3"
          ? {}
          : buildObjectStorageEnvironment(
              {
                storageMode: "local",
                s3Endpoint: "",
                s3Bucket: "",
                s3Region: "",
                s3AccessKeyId: "",
                s3SecretAccessKey: "",
              },
              {
                ...currentEnvironment,
                MEMEX_OBJECT_STORAGE_ACCESS_KEY_ID:
                  credentials.objectStorage.accessKeyId,
                MEMEX_OBJECT_STORAGE_SECRET_ACCESS_KEY:
                  credentials.objectStorage.secretAccessKey,
              },
            )),
      };
      return updateEnvironment(current, values);
    }),
  );
  const performanceFilename = isNewInstance
    ? yield* writeDefaultPerformance(stateRoot, defaultPerformance)
    : null;
  yield* io(() =>
    writeFile(recoveryKeyPath, `${recoveryKey}\n`, { mode: 0o600 }),
  );
  yield* io(() => chmod(envPath, 0o600));
  yield* Effect.all(
    [
      ...stateDirectories,
      envPath,
      recoveryKeyPath,
      ...(performanceFilename ? [performanceFilename] : []),
    ].map((filePath) => io(() => chown(filePath, uid, gid))),
    { concurrency: "unbounded" },
  );
  return { envPath, publicOrigin };
});

export function writeConfig(options) {
  return Effect.runPromise(writeConfigEffect(options));
}

function recoveryCommand(envPath, operator) {
  const argument = (value) =>
    /^[a-z0-9_./-]+$/i.test(value) ? value : shellQuote(value);
  const config = path.resolve(envPath);
  const override =
    config === "/etc/memex/memex.env"
      ? ""
      : `env MEMEX_ENV_FILE=${argument(config)} `;
  return `sudo ${override}${argument(path.resolve(operator))} setup`;
}

// A reused env file may predate the private setup link. Only update setup
// access and any explicitly requested address, preserving admin settings.
const updateNativeSetup = Effect.fnUntraced(function* (envPath, domain) {
  const values = domain ? buildOriginEnvironment(domainOrigin(domain)) : {};
  const updated = yield* io(() =>
    changeEnvFile(
      { envPath, log: (line) => process.stderr.write(`${line}\n`) },
      (source) => {
        const current = parseEnvFile(source);
        if (
          domain &&
          (!current.JWT_SECRET || current.MEMEX_LAUNCHER_MODE !== "self-hosted")
        ) {
          throw new Error(
            "No self-hosted Memex installation found at " + envPath,
          );
        }
        const origin =
          values.MEMEX_PUBLIC_ORIGIN || current.MEMEX_PUBLIC_ORIGIN;
        if (!origin)
          throw new Error(`MEMEX_PUBLIC_ORIGIN is missing from ${envPath}`);
        const access = setupAccess(current, origin);
        if (!domain && !access.MEMEX_SETUP_TOKEN) return source;
        return updateEnvironment(source, { ...values, ...access });
      },
    ),
  );
  const settings = parseEnvFile(updated);
  return {
    origin: values.MEMEX_PUBLIC_ORIGIN,
    setupCommand: settings.MEMEX_SETUP_TOKEN
      ? recoveryCommand(
          envPath,
          path.join(
            settings.MEMEX_REPO_ROOT || "/opt/memex/current",
            "bin/memex",
          ),
        )
      : undefined,
  };
});

// True through a symlinked install root too (/opt/memex/current).
const isMainModule = import.meta.main;

if (isMainModule) {
  const { values: flags } = parseArgs({
    options: {
      // Not --env-file: Node itself rejects that flag when the file
      // does not exist yet, even after the script name.
      "env-path": { type: "string" },
      home: { type: "string" },
      "install-root": { type: "string" },
      "state-root": { type: "string" },
      url: { type: "string" },
      "detect-url": { type: "boolean" },
      "set-domain": { type: "string" },
      "ensure-setup": { type: "boolean" },
      "setup-command": { type: "string" },
    },
  });
  if (
    !flags["env-path"] ||
    (!flags["set-domain"] &&
      !flags["ensure-setup"] &&
      !flags["setup-command"] &&
      (!flags.home || !flags["install-root"]))
  ) {
    process.stderr.write(
      "Usage: configure.mjs --env-path <path> --home <path> --install-root <path> [--url <origin>]\n",
    );
    process.exit(64);
  }
  try {
    if (flags["setup-command"]) {
      process.stdout.write(
        recoveryCommand(flags["env-path"], flags["setup-command"]),
      );
    } else if (flags["ensure-setup"]) {
      await Effect.runPromise(updateNativeSetup(flags["env-path"]));
    } else if (flags["set-domain"]) {
      const { origin, setupCommand } = await Effect.runPromise(
        updateNativeSetup(flags["env-path"], flags["set-domain"]),
      );
      const next = setupCommand
        ? `Then run ${setupCommand} in a private terminal for the administrator link.`
        : `Then open ${origin} and reconnect your clients.`;
      process.stdout.write(
        `Saved ${origin}. Point its DNS records to this server and allow inbound ports 80 and 443.\nRun sudo systemctl restart memex.target. ${next}\n`,
      );
    } else {
      const result = await Effect.runPromise(
        writeConfigEffect({
          envPath: flags["env-path"],
          launcherHome: flags.home,
          installRoot: flags["install-root"],
          stateRoot: flags["state-root"],
          webRoot: process.env.MEMEX_WEB_ROOT,
          publicOrigin: flags.url,
          detectUrl: flags["detect-url"],
        }),
      );
      process.stdout.write(
        `Wrote Memex configuration for ${result.publicOrigin} to ${result.envPath}\n`,
      );
    }
  } catch (error) {
    process.stderr.write(
      `Memex configuration failed: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exit(1);
  }
}
