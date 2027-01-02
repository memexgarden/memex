import { readFileSync } from "node:fs";
import process from "node:process";
import { changeEnvFile } from "../../../../server/launcher/env-file.mjs";
import {
  parseEnvFile,
  updateEnvironment,
} from "../../../../server/launcher/storage-environment.mjs";
import { randomBytes } from "node:crypto";

export function buildReleaseValues(release, previousValues) {
  const googleSecret =
    previousValues.GOOGLE_CLIENT_SECRET || previousValues.GOOGLE_SECRET || "";
  const githubSecret =
    previousValues.GITHUB_CLIENT_SECRET || previousValues.GITHUB_SECRET || "";
  const qdrantApiKey =
    previousValues.QDRANT_API_KEY?.trim() ||
    randomBytes(32).toString("base64url");
  let qdrantReadApiKey =
    previousValues.QDRANT_READ_API_KEY?.trim() ||
    randomBytes(32).toString("base64url");
  if (qdrantReadApiKey === qdrantApiKey) {
    qdrantReadApiKey = randomBytes(32).toString("base64url");
  }
  return {
    MEDIA_TRANSCRIPTION_SERVICE_TOKEN:
      previousValues.MEDIA_TRANSCRIPTION_SERVICE_TOKEN ||
      previousValues.MEDIA_TRANSCRIPTION_SHARED_TOKEN ||
      randomBytes(32).toString("base64url"),
    BACKGROUND_WORKER_SERVICE_TOKEN:
      previousValues.BACKGROUND_WORKER_SERVICE_TOKEN ||
      randomBytes(32).toString("base64url"),
    MEMEX_AUTH_MODE: previousValues.MEMEX_AUTH_MODE || "serve",
    MEMEX_AUTH_GATEWAY_SECRET:
      previousValues.MEMEX_AUTH_GATEWAY_SECRET ||
      randomBytes(32).toString("base64url"),
    QDRANT_URL: previousValues.QDRANT_URL?.trim() || "http://127.0.0.1:6333",
    QDRANT_PRIVATE_HTTP_HOST:
      previousValues.QDRANT_PRIVATE_HTTP_HOST?.trim() || "127.0.0.1",
    QDRANT_API_KEY: qdrantApiKey,
    QDRANT_READ_API_KEY: qdrantReadApiKey,
    QDRANT_COLLECTION:
      previousValues.QDRANT_COLLECTION?.trim() || "memex_search_v1",
    QDRANT_SYNC_ENABLED: previousValues.QDRANT_SYNC_ENABLED?.trim() || "true",
    PROVIDER_RUNTIME_CHATGPT_LOGIN_CLIENT_ID:
      previousValues.PROVIDER_RUNTIME_CHATGPT_LOGIN_CLIENT_ID ||
      "memex-chatgpt-self-hosted",
    PROVIDER_RUNTIME_CHATGPT_LOGIN_CLIENT_SECRET:
      previousValues.PROVIDER_RUNTIME_CHATGPT_LOGIN_CLIENT_SECRET ||
      randomBytes(32).toString("base64url"),
    PROVIDER_RUNTIME_CLAUDE_LOGIN_CLIENT_ID:
      previousValues.PROVIDER_RUNTIME_CLAUDE_LOGIN_CLIENT_ID ||
      "memex-claude-self-hosted",
    PROVIDER_RUNTIME_CLAUDE_LOGIN_CLIENT_SECRET:
      previousValues.PROVIDER_RUNTIME_CLAUDE_LOGIN_CLIENT_SECRET ||
      randomBytes(32).toString("base64url"),
    PROVIDER_RUNTIME_GROK_LOGIN_CLIENT_ID:
      previousValues.PROVIDER_RUNTIME_GROK_LOGIN_CLIENT_ID ||
      "memex-grok-self-hosted",
    PROVIDER_RUNTIME_GROK_LOGIN_CLIENT_SECRET:
      previousValues.PROVIDER_RUNTIME_GROK_LOGIN_CLIENT_SECRET ||
      randomBytes(32).toString("base64url"),
    ...(googleSecret
      ? {
          GOOGLE_CLIENT_SECRET: googleSecret,
          GOOGLE_SECRET: googleSecret,
        }
      : {}),
    ...(githubSecret
      ? {
          GITHUB_CLIENT_SECRET: githubSecret,
          GITHUB_SECRET: githubSecret,
        }
      : {}),
    MEMEX_SERVER_VERSION: release.version,
    MEMEX_MIN_EXTENSION_VERSION: release.minExtensionVersion,
    MEMEX_RECOMMENDED_EXTENSION_VERSION: release.recommendedExtensionVersion,
    MEMEX_SCHEMA_VERSION: String(release.schemaVersion),
    MEMEX_COMPATIBILITY_RECORD_ID: `${release.version}:protocol-${release.protocolVersion}`,
  };
}

// Only the service account follows the settings path or writes in its directory.
if (import.meta.main) {
  if (process.getuid() === 0)
    throw new Error("Refusing to edit service settings as root");
  const { release, values } = JSON.parse(readFileSync(0, "utf8"));
  const envPath = process.argv[2];
  await changeEnvFile(
    { envPath, log: (line) => process.stderr.write(line + "\n") },
    (text) =>
      updateEnvironment(
        text,
        release ? buildReleaseValues(release, parseEnvFile(text)) : values,
      ),
  );
}
