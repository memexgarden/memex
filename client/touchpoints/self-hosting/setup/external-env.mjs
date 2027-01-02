export function readExternalServiceEnvironment(env = process.env) {
  const keys = [
    "POSTGRES_HOST",
    "POSTGRES_PORT",
    "POSTGRES_DB",
    "POSTGRES_USER",
    "POSTGRES_PASSWORD",
    "QDRANT_URL",
    "QDRANT_PRIVATE_HTTP_HOST",
    "QDRANT_API_KEY",
    "MEMEX_RELEASE_CHANNEL",
    "MEMEX_UPDATER_URL",
    "MEMEX_UPDATER_TOKEN_FILE",
  ];
  const result = {};
  for (const key of keys) {
    const value = env[key]?.trim();
    if (value) result[key] = value;
  }
  return result;
}

export function readReleaseMetadata(env = process.env) {
  const optional = (name, fallback = "") => env[name]?.trim() || fallback;
  const serverVersion = optional("MEMEX_SERVER_VERSION", "0.0.0");
  const minExtensionVersion = optional("MEMEX_MIN_EXTENSION_VERSION", "0.0.0");
  const recommendedExtensionVersion = optional(
    "MEMEX_RECOMMENDED_EXTENSION_VERSION",
    "0.0.0",
  );
  const schemaVersion = optional("MEMEX_SCHEMA_VERSION", "0");
  const releaseManifestUrl = optional(
    "MEMEX_RELEASE_MANIFEST_URL",
    "https://releases.memex.garden/self-hosted/manifest.json",
  );
  const releaseKeyId = optional("MEMEX_RELEASE_KEY_ID", "memex-release-v1");

  for (const [name, value] of [
    ["server", serverVersion],
    ["minimum extension", minExtensionVersion],
    ["recommended extension", recommendedExtensionVersion],
  ]) {
    const parts = value.split(".");
    if (
      parts.length < 3 ||
      parts.length > 4 ||
      parts.some((part) => !/^\d+$/.test(part) || Number(part) > 65_535)
    ) {
      throw new Error(`Installer ${name} version is invalid`);
    }
  }
  if (!Number.isInteger(Number(schemaVersion)) || Number(schemaVersion) < 0) {
    throw new Error("Installer schema version is invalid");
  }
  void new URL(releaseManifestUrl);

  return {
    serverVersion,
    minExtensionVersion,
    recommendedExtensionVersion,
    schemaVersion,
    releaseManifestUrl,
    releaseKeyId,
  };
}
