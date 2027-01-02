import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import test from "node:test";
import { attachDockerDigestsToDocument } from "./deploy/release/attach-docker-digests.mjs";

const DIGEST = "a".repeat(64);

test("attaches verified Docker image digests to a signed release manifest", () => {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const payload = Buffer.from(
    JSON.stringify({
      schemaVersion: 1,
      channel: "stable",
      generatedAt: "2027-01-02T00:00:00.000Z",
      releases: [
        {
          runtime: "native",
          version: "2027.1.2.1",
          artifacts: [],
        },
      ],
    }),
  );
  const document = {
    algorithm: "Ed25519",
    keyId: "stable",
    payload: payload.toString("base64url"),
    signature: sign(null, payload, privateKey).toString("base64url"),
  };
  const images = {
    memex: `ghcr.io/memexgarden/memex@sha256:${DIGEST}`,
    postgres: `ghcr.io/memexgarden/memex-postgres@sha256:${DIGEST}`,
    qdrant: `qdrant/qdrant@sha256:${DIGEST}`,
    updater: `ghcr.io/memexgarden/memex-updater@sha256:${DIGEST}`,
  };

  const next = attachDockerDigestsToDocument({
    document,
    keyId: "stable",
    publicKey,
    images,
  });
  assert.deepEqual(next.releases[0].docker, { images });

  assert.throws(
    () =>
      attachDockerDigestsToDocument({
        document,
        keyId: "stable",
        publicKey,
        images: { ...images, memex: "ghcr.io/memexgarden/memex:latest" },
      }),
    /pinned @sha256: digest/,
  );

  assert.throws(
    () =>
      attachDockerDigestsToDocument({
        document: { ...document, signature: "bad" },
        keyId: "stable",
        publicKey,
        images,
      }),
    /Untrusted self-hosted release/,
  );
});
