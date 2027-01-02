import { generateKeyPairSync, sign } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { Effect } from "effect";
import { expect, it, onTestFinished } from "vitest";
import { UpdatePreferencesStorage } from "../storage/update-preferences-storage";
import type { SelfHostedServerConfig } from "./config";
import { createReleaseRuntime } from "./release-runtime";

const DIGEST = "a".repeat(64);

async function startManifestServer(document: Record<string, unknown>) {
  const server = createServer((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(document));
  });
  onTestFinished(
    () => new Promise<void>((resolve) => server.close(() => resolve())),
  );
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/manifest.json`;
}

function signManifest(payload: Record<string, unknown>) {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString(
    "base64url",
  );
  const signature = sign(
    null,
    Buffer.from(encoded, "base64url"),
    privateKey,
  ).toString("base64url");
  return {
    publicKeyPem: publicKey.export({ type: "spki", format: "pem" }).toString(),
    document: {
      algorithm: "Ed25519",
      keyId: "test-key",
      payload: encoded,
      signature,
    },
  };
}

it("offers signed releases with docker images when the Docker updater is configured", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "memex-docker-rel-"));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));

  const { publicKeyPem, document } = signManifest({
    schemaVersion: 1,
    channel: "stable",
    generatedAt: "2027-01-02T00:00:00.000Z",
    releases: [
      {
        version: "1.2.0",
        runtime: "native",
        publishedAt: "2027-01-02T00:00:00.000Z",
        protocolVersion: 1,
        schemaVersion: 1,
        minExtensionVersion: "1.0.0",
        maxExtensionVersion: null,
        recommendedExtensionVersion: "1.0.0",
        artifacts: [],
        releaseNotesUrl: "https://github.com/memexgarden/memex/releases",
        requiresBackup: true,
      },
      {
        version: "1.1.0",
        runtime: "native",
        publishedAt: "2027-01-01T00:00:00.000Z",
        protocolVersion: 1,
        schemaVersion: 1,
        minExtensionVersion: "1.0.0",
        maxExtensionVersion: null,
        recommendedExtensionVersion: "1.0.0",
        artifacts: [],
        docker: {
          images: {
            memex: `ghcr.io/memexgarden/memex@sha256:${DIGEST}`,
            postgres: `ghcr.io/memexgarden/memex-postgres@sha256:${DIGEST}`,
            qdrant: `qdrant/qdrant@sha256:${DIGEST}`,
            updater: `ghcr.io/memexgarden/memex-updater@sha256:${DIGEST}`,
          },
        },
        releaseNotesUrl: "https://github.com/memexgarden/memex/releases",
        requiresBackup: true,
      },
    ],
  });
  const manifestUrl = await startManifestServer(document);

  const runtime = createReleaseRuntime({
    config: {
      dockerIngress: "proxy",
      dockerUpdaterUrl: "http://updater:8090",
      releaseManifestUrl: manifestUrl,
      releasePublicKey: publicKeyPem,
      releaseKeyId: "test-key",
      releaseChannel: "stable",
      operationsDirectory: path.join(dir, "operations"),
      discovery: {
        instanceId: "inst-1",
        serverVersion: "1.0.0",
      },
    } as unknown as SelfHostedServerConfig,
    updatePreferencesStorage: new UpdatePreferencesStorage({
      filePath: path.join(dir, "update-preferences.json"),
    }),
  });

  const checked = await Effect.runPromise(runtime.check());
  // Skips 1.2.0 (native-only) and offers 1.1.0 (has signed docker images).
  expect(checked.state.managedBy).toBeUndefined();
  expect(checked.state.updateAvailable).toBe(true);
  expect(checked.state.latestVersion).toBe("1.1.0");
  expect(checked.release?.docker?.images.memex).toContain(DIGEST);
});

it("falls back to manual docker compose guidance when no updater URL is configured", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "memex-docker-manual-"));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));

  const runtime = createReleaseRuntime({
    config: {
      dockerIngress: "proxy",
      releaseChannel: "stable",
      operationsDirectory: path.join(dir, "operations"),
      discovery: {
        instanceId: "inst-1",
        serverVersion: "1.0.0",
      },
    } as unknown as SelfHostedServerConfig,
    updatePreferencesStorage: new UpdatePreferencesStorage({
      filePath: path.join(dir, "update-preferences.json"),
    }),
  });

  const checked = await Effect.runPromise(runtime.check());
  expect(checked.state).toMatchObject({
    managedBy: "docker",
    updateAvailable: false,
    error: null,
  });
});
