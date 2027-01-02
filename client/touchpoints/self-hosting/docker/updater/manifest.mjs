import { createPublicKey, verify } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

const MANAGED_SERVICES = ["postgres", "qdrant", "memex", "updater"];

const DIGEST_IMAGE_PATTERN =
  /^[a-z0-9]+(?:[._-][a-z0-9]+)*(?::[0-9]+)?(?:\/[a-z0-9]+(?:[._-][a-z0-9]+)*)+@sha256:[a-f0-9]{64}$/;

const DEFAULT_ALLOWED_IMAGE_PREFIXES = [
  "ghcr.io/memexgarden/memex",
  "qdrant/qdrant",
  "docker.io/qdrant/qdrant",
];

export class ManifestError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "ManifestError";
    this.code = code;
  }
}

function versionNumber(version) {
  if (typeof version !== "string" || !/^\d+(\.\d+){2,3}$/.test(version)) {
    throw new ManifestError("invalid_version", "Invalid release version");
  }
  const parts = version.split(".").map(Number);
  if (parts.some((value) => value > 65_535)) {
    throw new ManifestError("invalid_version", "Invalid release version");
  }
  if (parts.length === 3) parts.push(0);
  return parts.reduce((result, part) => result * 65_536n + BigInt(part), 0n);
}

export function readUpdaterTrust(configDir, env = process.env) {
  let metadata = {};
  try {
    metadata = JSON.parse(
      readFileSync(path.join(configDir, "release.json"), "utf8"),
    );
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
  const keyFile =
    env.MEMEX_RELEASE_PUBLIC_KEY_FILE?.trim() ||
    path.join(configDir, "release-public-key.pem");
  const rawKey = (
    env.MEMEX_RELEASE_PUBLIC_KEY?.trim() || readFileSync(keyFile, "utf8")
  ).trim();
  const publicKey = createPublicKey(
    rawKey.includes("BEGIN PUBLIC KEY")
      ? rawKey
      : {
          key: Buffer.from(rawKey, "base64"),
          format: "der",
          type: "spki",
        },
  );
  if (publicKey.asymmetricKeyType !== "ed25519") {
    throw new ManifestError(
      "invalid_trust_key",
      "Release verification key must be Ed25519",
    );
  }
  const releaseKeyId =
    env.MEMEX_RELEASE_KEY_ID?.trim() || metadata.releaseKeyId || "";
  if (!releaseKeyId) {
    throw new ManifestError(
      "missing_key_id",
      "MEMEX_RELEASE_KEY_ID is required",
    );
  }
  const channel = env.MEMEX_RELEASE_CHANNEL?.trim() || "stable";
  if (channel !== "stable" && channel !== "beta") {
    throw new ManifestError(
      "invalid_channel",
      `Unsupported release channel: ${channel}`,
    );
  }
  const allowedImagePrefixes = (
    env.MEMEX_UPDATER_ALLOWED_IMAGE_PREFIXES?.trim()
      ? env.MEMEX_UPDATER_ALLOWED_IMAGE_PREFIXES.split(",")
      : DEFAULT_ALLOWED_IMAGE_PREFIXES
  )
    .map((entry) => entry.trim())
    .filter(Boolean);

  return {
    version: env.MEMEX_SERVER_VERSION?.trim() || metadata.version || "0.0.0",
    schemaVersion: Number(
      env.MEMEX_SCHEMA_VERSION ?? metadata.schemaVersion ?? 0,
    ),
    releaseKeyId,
    releaseManifestUrl:
      env.MEMEX_RELEASE_MANIFEST_URL?.trim() ||
      metadata.releaseManifestUrl ||
      "",
    channel,
    publicKey,
    allowedImagePrefixes,
  };
}

function validatePinnedImage(imageRef, allowedPrefixes, serviceName) {
  if (typeof imageRef !== "string" || !DIGEST_IMAGE_PATTERN.test(imageRef)) {
    throw new ManifestError(
      "unpinned_image",
      `Signed release image for ${serviceName} must use a pinned sha256 digest`,
    );
  }
  const [repository] = imageRef.split("@");
  const allowed = allowedPrefixes.some(
    (prefix) =>
      repository === prefix ||
      repository.startsWith(`${prefix}-`) ||
      repository.startsWith(`${prefix}/`),
  );
  if (!allowed) {
    throw new ManifestError(
      "untrusted_image",
      `Signed release image repository for ${serviceName} is not trusted`,
    );
  }
  return imageRef;
}

export function selectSignedDockerRelease({
  document,
  trust,
  currentVersion,
  currentSchemaVersion = 0,
  requestedVersion = null,
}) {
  if (
    document?.algorithm !== "Ed25519" ||
    !trust.releaseKeyId ||
    document.keyId !== trust.releaseKeyId ||
    typeof document.payload !== "string" ||
    typeof document.signature !== "string"
  ) {
    throw new ManifestError(
      "invalid_manifest",
      "Expected a signed Memex release manifest with the trusted key ID",
    );
  }
  const bytes = Buffer.from(document.payload, "base64url");
  if (
    !verify(
      null,
      bytes,
      trust.publicKey,
      Buffer.from(document.signature, "base64url"),
    )
  ) {
    throw new ManifestError(
      "invalid_signature",
      "Invalid release manifest signature",
    );
  }
  const manifest = JSON.parse(bytes.toString("utf8"));
  if (
    manifest.schemaVersion !== 1 ||
    manifest.channel !== trust.channel ||
    !Array.isArray(manifest.releases)
  ) {
    throw new ManifestError(
      "invalid_manifest",
      `Expected a ${trust.channel} release manifest`,
    );
  }

  const installedNum = versionNumber(currentVersion);
  let newestNum = installedNum;
  let selected = null;
  for (const candidate of manifest.releases) {
    const candidateNum = versionNumber(candidate.version);
    const images = candidate.docker?.images;
    if (!images || typeof images !== "object") continue;
    if (requestedVersion && candidate.version !== requestedVersion) continue;
    if (candidateNum <= installedNum) continue;
    if (candidateNum > newestNum) {
      newestNum = candidateNum;
      selected = candidate;
    }
  }
  if (!selected) {
    return null;
  }

  if (
    !Number.isSafeInteger(selected.schemaVersion) ||
    selected.schemaVersion < currentSchemaVersion ||
    !Number.isSafeInteger(selected.protocolVersion) ||
    selected.protocolVersion < 1 ||
    typeof selected.requiresBackup !== "boolean"
  ) {
    throw new ManifestError(
      "incompatible_release",
      "Signed release metadata is incompatible",
    );
  }
  versionNumber(selected.minExtensionVersion);
  versionNumber(selected.recommendedExtensionVersion);

  const images = {};
  for (const service of MANAGED_SERVICES) {
    const entry = selected.docker.images[service];
    const imageRef = typeof entry === "string" ? entry : entry?.image;
    images[service] = validatePinnedImage(
      imageRef,
      trust.allowedImagePrefixes,
      service,
    );
  }

  return {
    release: selected,
    images,
  };
}

export function validateUpdateRequestBody(body, expectedInstanceId) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new ManifestError(
      "invalid_request",
      "Update request body must be a JSON object",
    );
  }
  const allowedKeys = new Set([
    "operation",
    "instanceId",
    "version",
    "requestId",
  ]);
  for (const key of Object.keys(body)) {
    if (!allowedKeys.has(key)) {
      throw new ManifestError(
        "unsupported_field",
        `Unsupported field in update request: ${key}`,
      );
    }
  }
  if (body.operation !== "update") {
    throw new ManifestError(
      "unsupported_operation",
      "Only update operations are accepted",
    );
  }
  if (
    expectedInstanceId &&
    (typeof body.instanceId !== "string" ||
      body.instanceId !== expectedInstanceId)
  ) {
    throw new ManifestError(
      "instance_mismatch",
      "Update request instance ID does not match this stack",
    );
  }
  if (body.version !== undefined) {
    versionNumber(body.version);
  }
  if (
    body.requestId !== undefined &&
    (typeof body.requestId !== "string" ||
      body.requestId.length === 0 ||
      body.requestId.length > 128)
  ) {
    throw new ManifestError(
      "invalid_request_id",
      "Update request ID must be a non-empty string up to 128 characters",
    );
  }
  return {
    operation: "update",
    instanceId: body.instanceId ?? expectedInstanceId ?? null,
    version: body.version ?? null,
    requestId: body.requestId ?? null,
  };
}
