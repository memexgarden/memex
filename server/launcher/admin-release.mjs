import { createPublicKey, verify } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { detectPlatform } from "./manifest.mjs";

export function readReleaseTrust(root) {
  const metadata = JSON.parse(
    readFileSync(path.join(root, "release.json"), "utf8"),
  );
  const key = readFileSync(
    path.join(root, "secrets/memex-release-public-key.pem"),
    "utf8",
  ).trim();
  const publicKey = createPublicKey(
    key.includes("BEGIN PUBLIC KEY")
      ? key
      : {
          key: Buffer.from(key, "base64"),
          format: "der",
          type: "spki",
        },
  );
  return { ...metadata, publicKey };
}

function versionNumber(version) {
  if (typeof version !== "string" || !/^\d+(\.\d+){2,3}$/.test(version))
    throw new Error("Invalid release version");
  const parts = version.split(".").map(Number);
  if (parts.some((value) => value > 65535))
    throw new Error("Invalid release version");
  if (parts.length === 3) parts.push(0);
  return parts.reduce((result, part) => result * 65536n + BigInt(part), 0n);
}

// Settings writes a release record into a service-owned directory. Only the
// signed bytes and the key of the installed bundle can authorize an update.
export function selectSignedRelease(document, trust) {
  if (
    document?.algorithm !== "Ed25519" ||
    trust.publicKey.asymmetricKeyType !== "ed25519" ||
    !trust.releaseKeyId ||
    document.keyId !== trust.releaseKeyId ||
    typeof document.payload !== "string" ||
    typeof document.signature !== "string"
  )
    throw new Error(
      "Expected a signed Memex release manifest with the installed key ID",
    );
  const bytes = Buffer.from(document.payload, "base64url");
  if (
    !verify(
      null,
      bytes,
      trust.publicKey,
      Buffer.from(document.signature, "base64url"),
    )
  ) {
    throw new Error("Invalid release signature");
  }
  const manifest = JSON.parse(bytes.toString("utf8"));
  if (
    manifest.schemaVersion !== 1 ||
    manifest.channel !== "stable" ||
    !Array.isArray(manifest.releases)
  ) {
    throw new Error("Expected a stable release manifest");
  }
  const platform = detectPlatform();
  let newest = versionNumber(trust.version);
  let release;
  for (const candidate of manifest.releases) {
    const version = versionNumber(candidate.version);
    if (
      candidate.runtime === "native" &&
      version > newest &&
      candidate.artifacts?.some((item) => item.platform === platform)
    ) {
      newest = version;
      release = candidate;
    }
  }
  if (!release) throw new Error(`No newer Memex release for ${platform}`);
  const artifact = release.artifacts.find((item) => item.platform === platform);
  const url = new URL(artifact.url);
  if (
    !(
      url.protocol === "https:" ||
      (url.protocol === "http:" && url.hostname === "127.0.0.1")
    ) ||
    !/^[a-f0-9]{64}$/.test(artifact.sha256) ||
    !Number.isSafeInteger(release.schemaVersion) ||
    release.schemaVersion < 0 ||
    !Number.isSafeInteger(release.protocolVersion) ||
    release.protocolVersion < 1 ||
    typeof release.requiresBackup !== "boolean"
  )
    throw new Error("Invalid signed release metadata");
  versionNumber(release.minExtensionVersion);
  versionNumber(release.recommendedExtensionVersion);
  return { release, artifact };
}
