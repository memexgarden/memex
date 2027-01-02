import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import type { AddressInfo } from "node:net";
import { endianness, tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { Effect } from "effect";
import { buildActivatorServiceSpec } from "../server/launcher/activator.mjs";
import { loadLauncherConfig } from "../server/launcher/config.mjs";
import { prepareServiceExecPlan } from "../server/launcher/exec.mjs";
import {
  detectPlatform,
  loadManifest,
  programInstallDir,
  resolveProgramEntry,
} from "../server/launcher/manifest.mjs";
import { applyRuntimeModeOverrides } from "../server/launcher/service-overrides.mjs";
import { buildServiceRegistry } from "../server/launcher/services.mjs";
import { buildChildEnv } from "../server/launcher/supervisor.mjs";
import { renderSystemdUnits } from "../server/launcher/systemd.mjs";
import { startServer as startTranscriptionServer } from "../server/src/features/media-transcription/workers/server.mjs";
import { getFreePort } from "../testing/e2e/pglite/free-port.ts";

const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));
const CLI_PATH = path.join(REPO_ROOT, "server/launcher/cli.mjs");

function runEffect<A>(effect: Effect.Effect<A, unknown, unknown>): Promise<A> {
  return Effect.runPromise(effect as Effect.Effect<A, unknown, never>);
}

function decodeProcIpv4(hex: string): string {
  const bytes = hex.match(/../g) ?? [];
  const ordered = endianness() === "LE" ? bytes.toReversed() : bytes;
  return ordered.map((byte) => Number.parseInt(byte, 16)).join(".");
}

function decodeProcIpv6(hex: string): string {
  const words = hex.match(/.{8}/g) ?? [];
  const groups: string[] = [];
  for (const word of words) {
    const bytes = word.match(/../g) ?? [];
    const ordered = endianness() === "LE" ? bytes.toReversed() : bytes;
    groups.push(`${ordered[0]}${ordered[1]}`, `${ordered[2]}${ordered[3]}`);
  }
  const normalized = groups.map((group) =>
    Number.parseInt(group, 16).toString(16),
  );
  if (normalized.every((group) => group === "0")) return "::";
  if (
    normalized.slice(0, 7).every((group) => group === "0") &&
    normalized[7] === "1"
  ) {
    return "::1";
  }
  return normalized.join(":");
}

/** Reads the TCP listen addresses bound by `pid` directly from the OS. */
function readListeningAddresses(pid: number): string[] {
  if (process.platform === "darwin") {
    const output = execFileSync(
      "/usr/sbin/lsof",
      ["-nP", "-a", "-p", String(pid), "-iTCP", "-sTCP:LISTEN", "-Fn"],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    );
    return output
      .split("\n")
      .filter((line) => line.startsWith("n"))
      .map((line) => line.slice(1));
  }
  if (process.platform === "linux") {
    const inodes = new Set<string>();
    for (const fd of readdirSync(`/proc/${pid}/fd`)) {
      let target: string;
      try {
        target = readlinkSync(`/proc/${pid}/fd/${fd}`);
      } catch {
        continue;
      }
      const match = /^socket:\[(\d+)\]$/.exec(target);
      if (match) inodes.add(match[1]);
    }
    const addresses: string[] = [];
    for (const [tablePath, isV6] of [
      ["/proc/net/tcp", false],
      ["/proc/net/tcp6", true],
    ] as const) {
      let content: string;
      try {
        content = readFileSync(tablePath, "utf8");
      } catch {
        continue;
      }
      for (const line of content.split("\n").slice(1)) {
        const columns = line.trim().split(/\s+/);
        if (columns.length < 10) continue;
        // 0A is TCP_LISTEN in /proc/net/tcp{,6}.
        if (columns[3] !== "0A" || !inodes.has(columns[9])) continue;
        const [addrHex, portHex] = columns[1].split(":");
        const port = Number.parseInt(portHex, 16);
        const host = isV6
          ? `[${decodeProcIpv6(addrHex)}]`
          : decodeProcIpv4(addrHex);
        addresses.push(`${host}:${port}`);
      }
    }
    return addresses;
  }
  throw new Error(
    `Unsupported platform for OS socket inspection: ${process.platform}`,
  );
}

async function loadTestRegistry({
  home,
  mode,
  repoRoot = REPO_ROOT,
  serviceEnvOnly = false,
  extraEnv = {},
}: {
  home: string;
  mode: "local" | "self-hosted" | "railway";
  repoRoot?: string;
  serviceEnvOnly?: boolean;
  extraEnv?: Record<string, string>;
}) {
  const envFile = path.join(
    home,
    `${mode}-${serviceEnvOnly ? "only" : "full"}.env`,
  );
  const workersPort = await getFreePort();
  const providerPort = await getFreePort();
  const entries = {
    JWT_SECRET: randomUUID() + randomUUID(),
    SERVICE_ROLE_KEY: randomUUID(),
    POSTGRES_PASSWORD: randomUUID(),
    MEMEX_WORKERS_PORT: String(workersPort),
    MEMEX_PROVIDER_RUNTIME_PORT: String(providerPort),
    ...extraEnv,
  };
  writeFileSync(
    envFile,
    Object.entries(entries)
      .map(([key, value]) => `${key}=${value}\n`)
      .join(""),
  );
  const config = await loadLauncherConfig({
    repoRoot,
    mode,
    serviceEnvOnly,
    homeDir: home,
    envFile: mode === "railway" ? null : envFile,
  });
  const registry = await runEffect(
    applyRuntimeModeOverrides(
      await runEffect(buildServiceRegistry(config)),
      config,
    ),
  );
  return { config, registry, envFile };
}

test("workers and provider-runtime bind 127.0.0.1 in self-hosted and local modes, while Railway keeps wildcard binding", async (t) => {
  const home = mkdtempSync(path.join(tmpdir(), "memex-launcher-host-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));

  const previousHost = process.env.HOST;
  delete process.env.HOST;
  t.after(() => {
    if (previousHost === undefined) delete process.env.HOST;
    else process.env.HOST = previousHost;
  });

  for (const mode of ["self-hosted", "local"] as const) {
    const { config, registry } = await loadTestRegistry({
      home,
      mode,
      extraEnv: { MEMEX_IDLE_SLEEP_MINUTES: "5" },
    });
    for (const serviceName of ["workers", "provider-runtime"] as const) {
      const service = registry.get(serviceName);
      assert.ok(service, `${mode} registry must include ${serviceName}`);
      assert.equal(
        service.env.HOST,
        "127.0.0.1",
        `${mode} ${serviceName} must set HOST=127.0.0.1`,
      );

      const activatorSpec = buildActivatorServiceSpec(config, service);
      assert.equal(
        activatorSpec.env.HOST,
        "127.0.0.1",
        `${mode} activator spec for ${serviceName} must keep HOST=127.0.0.1`,
      );

      const execPlan = await runEffect(
        prepareServiceExecPlan({
          config,
          service,
          rawTarget: serviceName,
          cliPath: CLI_PATH,
          log: () => {},
        }),
      );
      assert.match(
        execPlan,
        /^export HOST='127\.0\.0\.1'$/m,
        `${mode} exec plan for ${serviceName} must export HOST='127.0.0.1'`,
      );
    }
  }

  // Systemd socket activation units must bind loopback for both services.
  const sleepStack = await loadTestRegistry({
    home,
    mode: "self-hosted",
    extraEnv: { MEMEX_IDLE_SLEEP_MINUTES: "5" },
  });
  const units = renderSystemdUnits({
    config: sleepStack.config,
    registry: sleepStack.registry,
    envFile: sleepStack.envFile,
  });
  assert.match(
    units.get("memex-workers.socket") ?? "",
    new RegExp(
      `^ListenStream=127\\.0\\.0\\.1:${sleepStack.config.ports.workers}$`,
      "m",
    ),
  );
  assert.match(
    units.get("memex-provider-runtime.socket") ?? "",
    new RegExp(
      `^ListenStream=127\\.0\\.0\\.1:${sleepStack.config.ports.providerRuntime}$`,
      "m",
    ),
  );

  // Railway keeps its wildcard default in both --service-env-only and full modes.
  for (const serviceEnvOnly of [false, true]) {
    const { registry } = await loadTestRegistry({
      home,
      mode: "railway",
      serviceEnvOnly,
    });
    for (const serviceName of ["workers", "provider-runtime"] as const) {
      const service = registry.get(serviceName);
      assert.ok(service);
      assert.equal(
        service.env.HOST,
        undefined,
        `railway (serviceEnvOnly=${serviceEnvOnly}) ${serviceName} must not force HOST`,
      );
    }
  }
});

test("media transcription worker binds HOST when set and keeps wildcard default when unset", async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "memex-transcription-host-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const fakeFfmpeg = path.join(dir, "ffmpeg");
  writeFileSync(fakeFfmpeg, "#!/bin/sh\nexit 0\n", { mode: 0o755 });

  const previousFfmpeg = process.env.FFMPEG_BIN;
  const previousHost = process.env.HOST;
  process.env.FFMPEG_BIN = fakeFfmpeg;
  t.after(() => {
    if (previousFfmpeg === undefined) delete process.env.FFMPEG_BIN;
    else process.env.FFMPEG_BIN = previousFfmpeg;
    if (previousHost === undefined) delete process.env.HOST;
    else process.env.HOST = previousHost;
  });

  process.env.HOST = "127.0.0.1";
  const loopbackServer = await startTranscriptionServer(0);
  t.after(
    () => new Promise<void>((resolve) => loopbackServer.close(() => resolve())),
  );
  assert.equal((loopbackServer.address() as AddressInfo).address, "127.0.0.1");

  delete process.env.HOST;
  const wildcardServer = await startTranscriptionServer(0);
  t.after(
    () => new Promise<void>((resolve) => wildcardServer.close(() => resolve())),
  );
  assert.notEqual(
    (wildcardServer.address() as AddressInfo).address,
    "127.0.0.1",
  );
});

test("provider-runtime listens only on 127.0.0.1 when HOST=127.0.0.1 is set", async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "memex-provider-host-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const fakeCli = path.join(dir, "fake-cli");
  writeFileSync(fakeCli, "#!/bin/sh\nexit 0\n", { mode: 0o755 });

  const child = spawn(
    process.execPath,
    [
      "--import",
      "tsx",
      path.join(
        REPO_ROOT,
        "server/services/railway/provider-runtime/src/server.ts",
      ),
    ],
    {
      cwd: path.join(REPO_ROOT, "server/services/railway/provider-runtime"),
      env: {
        PATH: process.env.PATH,
        TSX_TSCONFIG_PATH: path.join(
          REPO_ROOT,
          "server/services/railway/provider-runtime/tsconfig.json",
        ),
        HOST: "127.0.0.1",
        PORT: "0",
        MEMEX_API_URL: "http://127.0.0.1:1",
        MEMEX_ANON_KEY: "anon",
        MEMEX_SERVICE_ROLE_KEY: "service-role",
        MEMEX_AUTH_KEY: "auth-key",
        MEMEX_STORAGE_KEY: "storage-key",
        PROVIDER_RUNTIME_INTERNAL_TOKEN: "service-token",
        PROVIDER_RUNTIME_ENCRYPTION_KEY: "host-binding-test-key",
        PROVIDER_RUNTIME_AUTH_ROOT: path.join(dir, "auth"),
        PROVIDER_RUNTIME_STATE_ROOT: path.join(dir, "state"),
        PROVIDER_RUNTIME_WORKSPACE_ROOT: path.join(dir, "workspaces"),
        PROVIDER_RUNTIME_CODEX_COMMAND: fakeCli,
      },
      stdio: ["ignore", "ignore", "pipe"],
    },
  );
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGKILL");
      await once(child, "exit");
    }
  });

  let stderr = "";
  child.stderr.on("data", (chunk) => {
    stderr += chunk.toString("utf8");
  });

  const deadline = Date.now() + 15_000;
  let match: RegExpExecArray | null = null;
  while (Date.now() < deadline) {
    match = /provider-runtime listening on ([^\n]+)\n/.exec(stderr);
    if (match) break;
    if (child.exitCode !== null) {
      assert.fail(
        `provider-runtime exited early (${child.exitCode}):\n${stderr}`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.ok(match, `provider-runtime did not log listen target:\n${stderr}`);
  const listenMatch = /^127\.0\.0\.1:(\d+)$/.exec(match[1]);
  assert.ok(
    listenMatch,
    `expected provider-runtime to listen on 127.0.0.1:<port>, got "${match[1]}"`,
  );

  const port = listenMatch[1];
  const health = await fetch(`http://127.0.0.1:${port}/health`, {
    signal: AbortSignal.timeout(3_000),
  });
  assert.equal(health.status, 200);

  // Confirm from the OS socket table that the bound address is 127.0.0.1 only
  // (not 0.0.0.0 or ::).
  assert.ok(child.pid, "provider-runtime child must have a PID");
  assert.deepEqual(readListeningAddresses(child.pid), [`127.0.0.1:${port}`]);
});

test("provider-runtime PATH includes release node_modules/.bin ahead of inherited PATH across modes and activation paths", async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "memex-provider-path-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const installRoot = path.join(root, "custom-install");
  const releaseBinDir = path.join(installRoot, "node_modules/.bin");
  const systemBinDir = path.join(root, "system-bin");
  const home = path.join(root, "home");
  mkdirSync(releaseBinDir, { recursive: true });
  mkdirSync(systemBinDir, { recursive: true });
  mkdirSync(home, { recursive: true });
  mkdirSync(path.join(installRoot, "server/database"), { recursive: true });
  writeFileSync(
    path.join(installRoot, "server/database/local.config.json"),
    "{}\n",
  );
  writeFileSync(
    path.join(releaseBinDir, "claude"),
    "#!/bin/sh\necho release-claude\n",
    { mode: 0o755 },
  );
  writeFileSync(
    path.join(systemBinDir, "claude"),
    "#!/bin/sh\necho system-claude\n",
    { mode: 0o755 },
  );

  const previousPath = process.env.PATH;
  const previousListenFds = process.env.LISTEN_FDS;
  const previousListenPid = process.env.LISTEN_PID;
  process.env.PATH = `${systemBinDir}${path.delimiter}/usr/bin${path.delimiter}/bin`;
  t.after(() => {
    if (previousPath === undefined) delete process.env.PATH;
    else process.env.PATH = previousPath;
    if (previousListenFds === undefined) delete process.env.LISTEN_FDS;
    else process.env.LISTEN_FDS = previousListenFds;
    if (previousListenPid === undefined) delete process.env.LISTEN_PID;
    else process.env.LISTEN_PID = previousListenPid;
  });

  for (const scenario of [
    { mode: "self-hosted" as const, serviceEnvOnly: false },
    { mode: "local" as const, serviceEnvOnly: false },
    { mode: "railway" as const, serviceEnvOnly: false },
    { mode: "railway" as const, serviceEnvOnly: true },
  ]) {
    const { config, registry } = await loadTestRegistry({
      home,
      mode: scenario.mode,
      repoRoot: installRoot,
      serviceEnvOnly: scenario.serviceEnvOnly,
    });
    const service = registry.get("provider-runtime");
    assert.ok(service);

    const pathEntries = (service.env.PATH ?? "").split(path.delimiter);
    assert.equal(
      pathEntries[0],
      releaseBinDir,
      `${scenario.mode} (serviceEnvOnly=${scenario.serviceEnvOnly}) must put ${releaseBinDir} before inherited PATH (got ${service.env.PATH})`,
    );
    assert.ok(
      pathEntries.includes(systemBinDir),
      `${scenario.mode} must keep inherited PATH entries`,
    );
    assert.equal(
      pathEntries.filter((entry: string) => entry === releaseBinDir).length,
      1,
      `${scenario.mode} must not duplicate ${releaseBinDir}`,
    );

    if (scenario.mode === "self-hosted") {
      // Launcher without systemd
      const childEnv = buildChildEnv(service.env);
      assert.equal(
        execFileSync("claude", [], { env: childEnv, encoding: "utf8" }).trim(),
        "release-claude",
      );

      // Launcher idle-sleep activator
      const activatorSpec = buildActivatorServiceSpec(config, service);
      assert.equal(
        (activatorSpec.env.PATH ?? "").split(path.delimiter)[0],
        releaseBinDir,
      );

      // Systemd exec path without socket activation
      delete process.env.LISTEN_FDS;
      delete process.env.LISTEN_PID;
      const directPlan = await runEffect(
        prepareServiceExecPlan({
          config,
          service,
          rawTarget: "provider-runtime",
          cliPath: CLI_PATH,
          log: () => {},
        }),
      );
      assert.match(
        directPlan,
        new RegExp(
          `^export PATH='${releaseBinDir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}:`,
          "m",
        ),
      );

      // Systemd exec path with socket activation
      process.env.LISTEN_FDS = "1";
      process.env.LISTEN_PID = String(process.pid);
      const socketPlan = await runEffect(
        prepareServiceExecPlan({
          config,
          service,
          rawTarget: "provider-runtime",
          cliPath: CLI_PATH,
          log: () => {},
        }),
      );
      assert.match(
        socketPlan,
        new RegExp(
          `^export PATH='${releaseBinDir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}:`,
          "m",
        ),
      );
      assert.match(socketPlan, /^export LISTEN_PID="\$\$"$/m);
    }
  }

  // With muse installed in the launcher cache, both muse and release node_modules/.bin precede inherited PATH.
  const manifest = await runEffect(loadManifest());
  const museEntry = resolveProgramEntry(manifest, "muse", detectPlatform());
  const museCommand = Object.keys(museEntry.binaries)[0];
  const museDir = programInstallDir(path.join(home, "programs"), museEntry);
  mkdirSync(museDir, { recursive: true });
  writeFileSync(
    path.join(museDir, ".installed.json"),
    JSON.stringify({ sha256: museEntry.sha256 }),
  );
  writeFileSync(
    path.join(museDir, museCommand),
    "#!/bin/sh\necho release-muse\n",
    {
      mode: 0o755,
    },
  );

  const withMuse = await loadTestRegistry({
    home,
    mode: "self-hosted",
    repoRoot: installRoot,
  });
  const providerWithMuse = withMuse.registry.get("provider-runtime");
  assert.ok(providerWithMuse);
  const withMuseEntries = (providerWithMuse.env.PATH ?? "").split(
    path.delimiter,
  );
  assert.deepEqual(withMuseEntries.slice(0, 2), [museDir, releaseBinDir]);
  const envWithMuse = buildChildEnv(providerWithMuse.env);
  assert.equal(
    execFileSync(museCommand, [], {
      env: envWithMuse,
      encoding: "utf8",
    }).trim(),
    "release-muse",
  );
  assert.equal(
    execFileSync("claude", [], { env: envWithMuse, encoding: "utf8" }).trim(),
    "release-claude",
  );
});
