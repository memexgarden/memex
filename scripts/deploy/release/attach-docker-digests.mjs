import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { readStable } from "./self-hosted.mjs";

const DIGEST_PATTERN =
  /^[a-z0-9]+(?:[._-][a-z0-9]+)*(?::[0-9]+)?(?:\/[a-z0-9]+(?:[._-][a-z0-9]+)*)+@sha256:[a-f0-9]{64}$/;

export function validateDockerImages(images) {
  const result = {};
  for (const service of ["memex", "postgres", "qdrant", "updater"]) {
    const value = images?.[service];
    if (typeof value !== "string" || !DIGEST_PATTERN.test(value)) {
      throw new Error(
        `Docker image for ${service} must be a pinned @sha256: digest`,
      );
    }
    result[service] = value;
  }
  return result;
}

export function attachDockerDigestsToDocument({
  document,
  keyId,
  publicKey,
  images,
}) {
  // Independently verify the existing signed manifest before adding Docker digests.
  readStable(document, keyId, publicKey);
  const payload = JSON.parse(
    Buffer.from(document.payload, "base64url").toString("utf8"),
  );
  const verifiedImages = validateDockerImages(images);
  payload.releases[0] = {
    ...payload.releases[0],
    docker: { images: verifiedImages },
  };
  return payload;
}

async function main() {
  const [signedManifestPath, outputPayloadPath] = process.argv.slice(2);
  if (!signedManifestPath || !outputPayloadPath) {
    throw new Error(
      "Usage: attach-docker-digests.mjs <signed-manifest.json> <output-payload.json>",
    );
  }
  const keyId = process.env.MEMEX_RELEASE_KEY_ID?.trim();
  const publicKey = process.env.MEMEX_RELEASE_PUBLIC_KEY?.trim();
  const rawImages = process.env.MEMEX_DOCKER_IMAGES_JSON?.trim();
  if (!keyId || !publicKey || !rawImages) {
    throw new Error(
      "MEMEX_RELEASE_KEY_ID, MEMEX_RELEASE_PUBLIC_KEY, and MEMEX_DOCKER_IMAGES_JSON are required",
    );
  }
  const document = JSON.parse(await readFile(signedManifestPath, "utf8"));
  const payload = attachDockerDigestsToDocument({
    document,
    keyId,
    publicKey,
    images: JSON.parse(rawImages),
  });
  await writeFile(outputPayloadPath, `${JSON.stringify(payload, null, 2)}\n`);
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  await main();
}
