import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it, onTestFinished } from "vitest";
import {
  DIGEST_B,
  DIGEST_PG,
  DIGEST_QD,
  DIGEST_UP_NEW,
  DIGEST_UP_OLD,
  createFakeDocker,
  createTrustFixture,
  makeRelease,
} from "./test-docker-updater";

const DOCKER_CLIENT_URL = new URL(
  "../../../../../client/touchpoints/self-hosting/docker/updater/docker-client.mjs",
  import.meta.url,
).href;
const MANIFEST_URL = new URL(
  "../../../../../client/touchpoints/self-hosting/docker/updater/manifest.mjs",
  import.meta.url,
).href;
const SECRETS_URL = new URL(
  "../../../../../client/touchpoints/self-hosting/docker/updater/secrets.mjs",
  import.meta.url,
).href;
const SELF_UPGRADE_URL = new URL(
  "../../../../../client/touchpoints/self-hosting/docker/updater/self-upgrade.mjs",
  import.meta.url,
).href;
const SERVER_URL = new URL(
  "../../../../../client/touchpoints/self-hosting/docker/updater/server.mjs",
  import.meta.url,
).href;
const OPS_CLIENT_URL = new URL(
  "../../../../../client/touchpoints/self-hosting/ops/docker-updater-client.mjs",
  import.meta.url,
).href;

async function loadModules() {
  const [dockerClient, manifest, secrets, selfUpgrade, server, opsClient] =
    await Promise.all([
      import(/* @vite-ignore */ DOCKER_CLIENT_URL) as Promise<{
        buildReplacementContainerSpec: (
          inspected: Record<string, unknown>,
          targetImage: string,
        ) => Record<string, unknown>;
      }>,
      import(/* @vite-ignore */ MANIFEST_URL) as Promise<{
        readUpdaterTrust: (
          dir: string,
          env: Record<string, string>,
        ) => Record<string, unknown>;
        selectSignedDockerRelease: (input: Record<string, unknown>) => unknown;
        validateUpdateRequestBody: (
          body: Record<string, unknown>,
          instanceId: string,
        ) => unknown;
      }>,
      import(/* @vite-ignore */ SECRETS_URL) as Promise<{
        ensureContainerSecrets: (input: {
          secretsDir: string;
          env: Record<string, string>;
        }) => Promise<{ qdrantApiKey: string; postgresPassword: string }>;
      }>,
      import(/* @vite-ignore */ SELF_UPGRADE_URL) as Promise<{
        runSelfUpgrade: (input: Record<string, unknown>) => Promise<void>;
      }>,
      import(/* @vite-ignore */ SERVER_URL) as Promise<{
        createUpdaterServer: (input: Record<string, unknown>) => Server;
        resolveProjectIdentity: (
          docker: Record<string, unknown>,
          options?: { env?: Record<string, string>; hostname?: string },
        ) => Promise<{ selfContainerId: string | null; projectName: string }>;
      }>,
      import(/* @vite-ignore */ OPS_CLIENT_URL) as Promise<{
        syncDockerUpdateRequest: (
          input: Record<string, unknown>,
        ) => Promise<{ done: boolean; failed: boolean }>;
      }>,
    ]);
  return {
    ...dockerClient,
    ...manifest,
    ...secrets,
    ...selfUpgrade,
    ...server,
    ...opsClient,
  };
}

it("rejects untrusted signatures, arbitrary request fields, and unpinned image tags", async () => {
  const {
    readUpdaterTrust,
    selectSignedDockerRelease,
    validateUpdateRequestBody,
  } = await loadModules();
  const dir = await mkdtemp(path.join(tmpdir(), "memex-updater-trust-"));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  const { publicKeyPem, signManifest } = createTrustFixture();
  await writeFile(path.join(dir, "release-public-key.pem"), publicKeyPem);
  const trust = readUpdaterTrust(dir, {
    MEMEX_RELEASE_KEY_ID: "test-key",
    MEMEX_SCHEMA_VERSION: "1",
    MEMEX_RELEASE_MANIFEST_URL: "https://memex.garden/self-hosted-stable.json",
  });

  expect(() =>
    validateUpdateRequestBody(
      { operation: "update", image: "evil/image:latest" },
      "inst-1",
    ),
  ).toThrow(/Unsupported field/);

  const badSig = signManifest({
    schemaVersion: 1,
    channel: "stable",
    generatedAt: "2027-01-02T00:00:00.000Z",
    releases: [makeRelease({ version: "1.1.0" })],
  });
  badSig.signature = Buffer.from("forged").toString("base64url");
  expect(() =>
    selectSignedDockerRelease({
      document: badSig,
      trust,
      currentVersion: "1.0.0",
    }),
  ).toThrow(/Invalid release manifest signature/);

  const untrustedRepo = signManifest({
    schemaVersion: 1,
    channel: "stable",
    generatedAt: "2027-01-02T00:00:00.000Z",
    releases: [
      {
        ...makeRelease({ version: "1.1.0" }),
        docker: {
          images: {
            memex: `evil.example/memex@sha256:${DIGEST_B}`,
            postgres: `ghcr.io/memexgarden/memex-postgres@sha256:${DIGEST_PG}`,
            qdrant: `qdrant/qdrant@sha256:${DIGEST_QD}`,
            updater: `ghcr.io/memexgarden/memex-updater@sha256:${DIGEST_UP_OLD}`,
          },
        },
      },
    ],
  });
  expect(() =>
    selectSignedDockerRelease({
      document: untrustedRepo,
      trust,
      currentVersion: "1.0.0",
    }),
  ).toThrow(/not trusted/);
});

it("generates shared first-run container secrets once and preserves them across restarts", async () => {
  const { ensureContainerSecrets } = await loadModules();
  const dir = await mkdtemp(path.join(tmpdir(), "memex-updater-secrets-"));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));

  const first = await ensureContainerSecrets({ secretsDir: dir, env: {} });
  const second = await ensureContainerSecrets({ secretsDir: dir, env: {} });

  expect(second).toEqual(first);
  const qdrantYaml = await readFile(
    path.join(dir, "qdrant-config.yaml"),
    "utf8",
  );
  expect(qdrantYaml).toContain(first.qdrantApiKey);
});

it("authenticates HTTP status and update requests and replaces the updater via self-upgrade", async () => {
  const { createUpdaterServer, runSelfUpgrade } = await loadModules();
  const docker = createFakeDocker();
  const targetUpdater = `ghcr.io/memexgarden/memex-updater@sha256:${DIGEST_UP_NEW}`;
  await runSelfUpgrade({
    docker,
    targetContainerId: docker.updaterId,
    targetImage: targetUpdater,
    delayMs: 0,
  });
  expect(
    docker.actions.some((entry) =>
      entry.includes(`create:memex-updater-1:${targetUpdater}`),
    ),
  ).toBe(true);

  const server = createUpdaterServer({
    token: "secret-token",
    expectedInstanceId: "inst-1",
    engine: {
      isRunning: () => false,
      getStatus: async () => ({ state: "idle" }),
      startUpdate: () => ({ started: true, promise: Promise.resolve() }),
    },
  });
  onTestFinished(
    () => new Promise<void>((resolve) => server.close(() => resolve())),
  );
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  expect((await fetch(`${baseUrl}/healthz`)).status).toBe(200);
  expect((await fetch(`${baseUrl}/status`)).status).toBe(401);
  const okStatus = await fetch(`${baseUrl}/status`, {
    headers: { authorization: "Bearer secret-token" },
  });
  expect(okStatus.status).toBe(200);
  const rejected = await fetch(`${baseUrl}/update`, {
    method: "POST",
    headers: {
      authorization: "Bearer secret-token",
      "content-type": "application/json",
    },
    body: JSON.stringify({
      operation: "update",
      instanceId: "inst-1",
      image: "evil/image:latest",
    }),
  });
  expect(rejected.status).toBe(400);
});

it("preserves Qdrant Cmd during replacement, requires verified project identity, and retries failed updates on a new request", async () => {
  const {
    buildReplacementContainerSpec,
    createUpdaterServer,
    resolveProjectIdentity,
    syncDockerUpdateRequest,
  } = await loadModules();
  const docker = createFakeDocker();
  const qdrant = [...docker.containers.values()].find(
    (entry) => entry.Config.Labels["com.docker.compose.service"] === "qdrant",
  )!;
  const qdrantSpec = buildReplacementContainerSpec(
    qdrant as unknown as Record<string, unknown>,
    `qdrant/qdrant@sha256:${DIGEST_QD}`,
  );
  expect(qdrantSpec.Cmd).toEqual([
    "./entrypoint.sh",
    "--config-path",
    "/run/memex-secrets/qdrant-config.yaml",
  ]);
  expect(qdrantSpec.Hostname).toBeUndefined();

  await expect(
    resolveProjectIdentity(docker, { env: {}, hostname: "missing-container" }),
  ).rejects.toThrow(/Compose project identity/);
  await expect(
    resolveProjectIdentity(docker, {
      env: { MEMEX_COMPOSE_PROJECT: "other-project" },
      hostname: docker.updaterId,
    }),
  ).rejects.toThrow(/does not match/);

  let startedWithRequestId: string | null = null;
  const server = createUpdaterServer({
    token: "secret-token",
    expectedInstanceId: "inst-1",
    engine: {
      isRunning: () => false,
      getStatus: async () => ({
        state: "failed",
        toVersion: "1.1.0",
        requestId: "2027-01-02T00:00:00.000Z",
        error: "Pre-migration backup failed (exit 1)",
      }),
      startUpdate: ({ requestId }: { requestId: string | null }) => {
        startedWithRequestId = requestId;
        return { started: true, promise: Promise.resolve() };
      },
    },
  });
  onTestFinished(
    () => new Promise<void>((resolve) => server.close(() => resolve())),
  );
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const retryResult = await syncDockerUpdateRequest({
    operationsEnv: {
      MEMEX_UPDATER_URL: baseUrl,
      MEMEX_UPDATER_TOKEN: "secret-token",
      MEMEX_INSTANCE_ID: "inst-1",
    },
    request: {
      instanceId: "inst-1",
      requestedAt: "2027-01-02T01:00:00.000Z",
      release: { version: "1.1.0" },
    },
    stateRoot: "/tmp/unused",
    atomicJson: async () => undefined,
    log: () => undefined,
  });
  expect(retryResult).toEqual({ done: false, failed: false });
  expect(startedWithRequestId).toBe("2027-01-02T01:00:00.000Z");
});
