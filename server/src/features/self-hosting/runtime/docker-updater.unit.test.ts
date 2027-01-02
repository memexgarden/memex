import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it, onTestFinished } from "vitest";
import {
  DIGEST_A,
  DIGEST_B,
  DIGEST_UP_NEW,
  createFakeDocker,
  createTrustFixture,
  makeRelease,
} from "./test-docker-updater";

const ENGINE_URL = new URL(
  "../../../../../client/touchpoints/self-hosting/docker/updater/engine.mjs",
  import.meta.url,
).href;
const MANIFEST_URL = new URL(
  "../../../../../client/touchpoints/self-hosting/docker/updater/manifest.mjs",
  import.meta.url,
).href;
const SELF_UPGRADE_URL = new URL(
  "../../../../../client/touchpoints/self-hosting/docker/updater/self-upgrade.mjs",
  import.meta.url,
).href;

interface UpdateStatus {
  state: string;
  phase?: string;
  toVersion?: string;
  backupId?: string | null;
  changedServices?: string[];
  error?: string;
  migrationsStarted?: boolean;
  recovery?: string;
  pendingUpdaterImage?: string | null;
}

interface UpdaterEngine {
  executeUpdate: (input: {
    requestedVersion?: string;
  }) => Promise<UpdateStatus>;
  reconcileOnStartup: () => Promise<UpdateStatus>;
}

async function loadUpdaterModules() {
  const [{ createUpdaterEngine }, { readUpdaterTrust }, { runSelfUpgrade }] =
    await Promise.all([
      import(/* @vite-ignore */ ENGINE_URL) as Promise<{
        createUpdaterEngine: (
          options: Record<string, unknown>,
        ) => UpdaterEngine;
      }>,
      import(/* @vite-ignore */ MANIFEST_URL) as Promise<{
        readUpdaterTrust: (
          dir: string,
          env: Record<string, string>,
        ) => Record<string, unknown>;
      }>,
      import(/* @vite-ignore */ SELF_UPGRADE_URL) as Promise<{
        runSelfUpgrade: (input: Record<string, unknown>) => Promise<void>;
      }>,
    ]);
  return { createUpdaterEngine, readUpdaterTrust, runSelfUpgrade };
}

it("replaces only changed memex container while keeping postgres and qdrant running", async () => {
  const { createUpdaterEngine, readUpdaterTrust } = await loadUpdaterModules();
  const dir = await mkdtemp(path.join(tmpdir(), "memex-updater-app-only-"));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  const { publicKeyPem, signManifest } = createTrustFixture();
  await writeFile(path.join(dir, "release-public-key.pem"), publicKeyPem);

  const manifestDoc = signManifest({
    schemaVersion: 1,
    channel: "stable",
    generatedAt: "2027-01-02T00:00:00.000Z",
    releases: [makeRelease({ version: "1.1.0", schemaVersion: 1 })],
  });

  let liveVersion = "1.0.0";
  const docker = createFakeDocker();
  const originalStart = docker.startContainer.bind(docker);
  docker.startContainer = async (id: string) => {
    await originalStart(id);
    if (docker.containers.get(id)?.Config.Image.includes(DIGEST_B)) {
      liveVersion = "1.1.0";
    }
  };

  const trust = readUpdaterTrust(dir, {
    MEMEX_RELEASE_KEY_ID: "test-key",
    MEMEX_SCHEMA_VERSION: "1",
    MEMEX_RELEASE_MANIFEST_URL: "https://memex.garden/self-hosted-stable.json",
  });
  const engine = createUpdaterEngine({
    docker,
    trust,
    stateDir: path.join(dir, "state"),
    projectName: "memex",
    selfContainerId: docker.updaterId,
    readinessTimeoutMs: 5_000,
    fetchFn: async (input: string | URL) => {
      const url = String(input);
      if (url.includes("self-hosted-stable.json")) {
        return new Response(JSON.stringify(manifestDoc), { status: 200 });
      }
      if (url.includes("/readyz")) {
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      return new Response(
        // Real /.well-known/mem?schemaVersion=2 returns discovery schemaVersion 2
        // even when the installed release schemaVersion is 1.
        JSON.stringify({ serverVersion: liveVersion, schemaVersion: 2 }),
        { status: 200 },
      );
    },
    log: () => undefined,
  });

  const status = await engine.executeUpdate({ requestedVersion: "1.1.0" });
  expect(status.state).toBe("complete");
  expect(status.toVersion).toBe("1.1.0");
  expect(status.backupId).toBe("2027-01-02_12-00-00-000Z");
  expect(status.changedServices).toEqual(["memex"]);
  expect(docker.actions).toContain("exec:backup");
  expect(docker.actions).toContain("stop:memex-memex-1");
  expect(docker.actions).not.toContain("stop:memex-postgres-1");
  expect(docker.actions).not.toContain("stop:memex-qdrant-1");
});

it("stops before replacing containers when the pre-migration backup fails", async () => {
  const { createUpdaterEngine, readUpdaterTrust } = await loadUpdaterModules();
  const dir = await mkdtemp(path.join(tmpdir(), "memex-updater-backup-fail-"));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  const { publicKeyPem, signManifest } = createTrustFixture();
  await writeFile(path.join(dir, "release-public-key.pem"), publicKeyPem);

  const manifestDoc = signManifest({
    schemaVersion: 1,
    channel: "stable",
    generatedAt: "2027-01-02T00:00:00.000Z",
    releases: [makeRelease({ version: "1.1.0", schemaVersion: 2 })],
  });
  const docker = createFakeDocker({ backupExitCode: 1 });
  const trust = readUpdaterTrust(dir, {
    MEMEX_RELEASE_KEY_ID: "test-key",
    MEMEX_SCHEMA_VERSION: "1",
    MEMEX_RELEASE_MANIFEST_URL: "https://memex.garden/self-hosted-stable.json",
  });
  const engine = createUpdaterEngine({
    docker,
    trust,
    stateDir: path.join(dir, "state"),
    projectName: "memex",
    selfContainerId: docker.updaterId,
    readinessTimeoutMs: 5_000,
    fetchFn: async (input: string | URL) =>
      String(input).includes("self-hosted-stable.json")
        ? new Response(JSON.stringify(manifestDoc), { status: 200 })
        : new Response(
            JSON.stringify({ serverVersion: "1.0.0", schemaVersion: 1 }),
            { status: 200 },
          ),
    log: () => undefined,
  });

  const status = await engine.executeUpdate({ requestedVersion: "1.1.0" });
  expect(status.state).toBe("failed");
  expect(status.error).toBe("Pre-migration backup failed (exit 1)");
  expect(status.error).not.toContain("disk full");
  expect(docker.actions).not.toContain("stop:memex-memex-1");
});

it("aborts before stopping any container when an image pull fails to verify locally", async () => {
  const { createUpdaterEngine, readUpdaterTrust } = await loadUpdaterModules();
  const dir = await mkdtemp(path.join(tmpdir(), "memex-updater-pull-fail-"));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  const { publicKeyPem, signManifest } = createTrustFixture();
  await writeFile(path.join(dir, "release-public-key.pem"), publicKeyPem);

  const manifestDoc = signManifest({
    schemaVersion: 1,
    channel: "stable",
    generatedAt: "2027-01-02T00:00:00.000Z",
    releases: [makeRelease({ version: "1.1.0", schemaVersion: 2 })],
  });
  const targetMemex = `ghcr.io/memexgarden/memex@sha256:${DIGEST_B}`;
  const docker = createFakeDocker({ failPullForImage: targetMemex });
  const trust = readUpdaterTrust(dir, {
    MEMEX_RELEASE_KEY_ID: "test-key",
    MEMEX_SCHEMA_VERSION: "1",
    MEMEX_RELEASE_MANIFEST_URL: "https://memex.garden/self-hosted-stable.json",
  });
  const engine = createUpdaterEngine({
    docker,
    trust,
    stateDir: path.join(dir, "state"),
    projectName: "memex",
    selfContainerId: docker.updaterId,
    readinessTimeoutMs: 5_000,
    fetchFn: async (input: string | URL) =>
      String(input).includes("self-hosted-stable.json")
        ? new Response(JSON.stringify(manifestDoc), { status: 200 })
        : new Response(
            JSON.stringify({ serverVersion: "1.0.0", schemaVersion: 1 }),
            { status: 200 },
          ),
    log: () => undefined,
  });

  const status = await engine.executeUpdate({ requestedVersion: "1.1.0" });
  expect(status.state).toBe("failed");
  expect(status.error).toMatch(/unavailable after pull/);
  expect(docker.actions).not.toContain("stop:memex-memex-1");
});

it("rolls back automatically when data remains compatible, and stops with recovery guidance after a schema bump", async () => {
  const { createUpdaterEngine, readUpdaterTrust } = await loadUpdaterModules();
  const dir = await mkdtemp(path.join(tmpdir(), "memex-updater-rollback-"));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  const { publicKeyPem, signManifest } = createTrustFixture();
  await writeFile(path.join(dir, "release-public-key.pem"), publicKeyPem);
  const trust = readUpdaterTrust(dir, {
    MEMEX_RELEASE_KEY_ID: "test-key",
    MEMEX_SCHEMA_VERSION: "1",
    MEMEX_RELEASE_MANIFEST_URL: "https://memex.garden/self-hosted-stable.json",
  });
  const targetMemex = `ghcr.io/memexgarden/memex@sha256:${DIGEST_B}`;

  // Compatible schema (1 -> 1): automatic rollback.
  const compatibleDoc = signManifest({
    schemaVersion: 1,
    channel: "stable",
    generatedAt: "2027-01-02T00:00:00.000Z",
    releases: [makeRelease({ version: "1.1.0", schemaVersion: 1 })],
  });
  const dockerA = createFakeDocker({ failStartForImage: targetMemex });
  const engineA = createUpdaterEngine({
    docker: dockerA,
    trust,
    stateDir: path.join(dir, "state-a"),
    projectName: "memex",
    readinessTimeoutMs: 2_000,
    fetchFn: async (input: string | URL) =>
      String(input).includes("self-hosted-stable.json")
        ? new Response(JSON.stringify(compatibleDoc), { status: 200 })
        : new Response(
            JSON.stringify({ serverVersion: "1.0.0", schemaVersion: 1 }),
            { status: 200 },
          ),
    log: () => undefined,
  });
  const rolledBack = await engineA.executeUpdate({ requestedVersion: "1.1.0" });
  expect(rolledBack.state).toBe("rolled_back");
  expect(
    dockerA.actions.some((entry) =>
      entry.startsWith(
        `start:memex-memex-1:ghcr.io/memexgarden/memex@sha256:${DIGEST_A}`,
      ),
    ),
  ).toBe(true);

  // Schema bump (1 -> 2): stop without auto-rollback and report recovery path.
  const migrationDoc = signManifest({
    schemaVersion: 1,
    channel: "stable",
    generatedAt: "2027-01-02T00:00:00.000Z",
    releases: [makeRelease({ version: "1.2.0", schemaVersion: 2 })],
  });
  const dockerB = createFakeDocker({ failStartForImage: targetMemex });
  const engineB = createUpdaterEngine({
    docker: dockerB,
    trust,
    stateDir: path.join(dir, "state-b"),
    projectName: "memex",
    readinessTimeoutMs: 2_000,
    fetchFn: async (input: string | URL) =>
      String(input).includes("self-hosted-stable.json")
        ? new Response(JSON.stringify(migrationDoc), { status: 200 })
        : new Response(
            JSON.stringify({ serverVersion: "1.0.0", schemaVersion: 1 }),
            { status: 200 },
          ),
    log: () => undefined,
  });
  const stopped = await engineB.executeUpdate({ requestedVersion: "1.2.0" });
  expect(stopped.state).toBe("failed");
  expect(stopped.migrationsStarted).toBe(true);
  expect(stopped.recovery).toMatch(/2027-01-02_12-00-00-000Z/);
  expect(
    dockerB.actions.some((entry) =>
      entry.startsWith(
        `start:memex-memex-1:ghcr.io/memexgarden/memex@sha256:${DIGEST_A}`,
      ),
    ),
  ).toBe(false);
});

it("spawns the self-upgrade helper and reconciles completion on startup without repeating the update", async () => {
  const { createUpdaterEngine, readUpdaterTrust, runSelfUpgrade } =
    await loadUpdaterModules();
  const dir = await mkdtemp(path.join(tmpdir(), "memex-updater-self-"));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  const { publicKeyPem, signManifest } = createTrustFixture();
  await writeFile(path.join(dir, "release-public-key.pem"), publicKeyPem);

  const manifestDoc = signManifest({
    schemaVersion: 1,
    channel: "stable",
    generatedAt: "2027-01-02T00:00:00.000Z",
    releases: [
      makeRelease({
        version: "1.1.0",
        schemaVersion: 1,
        updaterDigest: DIGEST_UP_NEW,
      }),
    ],
  });
  let liveVersion = "1.0.0";
  const docker = createFakeDocker({
    updaterHostSocket: "/run/podman/podman.sock",
    updaterSecurityOpt: ["label=disable"],
  });
  const origStart = docker.startContainer.bind(docker);
  docker.startContainer = async (id: string) => {
    await origStart(id);
    if (docker.containers.get(id)?.Config.Image.includes(DIGEST_B)) {
      liveVersion = "1.1.0";
    }
  };
  const trust = readUpdaterTrust(dir, {
    MEMEX_RELEASE_KEY_ID: "test-key",
    MEMEX_SCHEMA_VERSION: "1",
    MEMEX_RELEASE_MANIFEST_URL: "https://memex.garden/self-hosted-stable.json",
  });
  const stateDir = path.join(dir, "state");
  const fetchFn = async (input: string | URL) =>
    String(input).includes("self-hosted-stable.json")
      ? new Response(JSON.stringify(manifestDoc), { status: 200 })
      : String(input).includes("/readyz")
        ? new Response(JSON.stringify({ ok: true }), { status: 200 })
        : new Response(
            JSON.stringify({ serverVersion: liveVersion, schemaVersion: 1 }),
            { status: 200 },
          );
  const engine = createUpdaterEngine({
    docker,
    trust,
    stateDir,
    projectName: "memex",
    selfContainerId: docker.updaterId,
    readinessTimeoutMs: 5_000,
    fetchFn,
    log: () => undefined,
  });

  const beforeRestart = await engine.executeUpdate({
    requestedVersion: "1.1.0",
  });
  expect(beforeRestart.state).toBe("running");
  expect(beforeRestart.phase).toBe("replacing_updater");
  const helper = docker.createdSpecs.find((entry) =>
    entry.name.includes("self-upgrade"),
  );
  expect(helper).toBeDefined();
  expect(helper?.spec.HostConfig?.Binds).toEqual([
    "/run/podman/podman.sock:/var/run/docker.sock",
  ]);
  expect(helper?.spec.HostConfig?.SecurityOpt).toEqual(["label=disable"]);

  const [, targetContainerId, targetImage] = helper?.spec.Cmd ?? [];
  await runSelfUpgrade({
    docker,
    targetContainerId,
    targetImage,
    delayMs: 0,
  });
  const replacedUpdater = [...docker.containers.values()].find(
    (entry) =>
      entry.Config.Labels["com.docker.compose.service"] === "updater" &&
      entry.Id !== docker.updaterId,
  );
  expect(replacedUpdater?.Config.Image).toBe(targetImage);

  const restartedEngine = createUpdaterEngine({
    docker,
    trust,
    stateDir,
    projectName: "memex",
    selfContainerId: replacedUpdater!.Id,
    readinessTimeoutMs: 5_000,
    fetchFn,
    log: () => undefined,
  });
  const reconciled = await restartedEngine.reconcileOnStartup();
  expect(reconciled.state).toBe("complete");
  expect(reconciled.pendingUpdaterImage).toBeNull();
});
