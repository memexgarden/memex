import { addAdminUnits, checkAdminInstall } from "./admin-units.mjs";
import { Effect } from "effect";
import { io, pathExists, writeSharedFile } from "./io.mjs";
import { spawn } from "node:child_process";
import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import {
  resolveIdleSleepMinutes,
  resolveServiceIdleSleepMinutes,
} from "./performance.mjs";
import { resolveDependencyOrder } from "./supervisor.mjs";
import { systemdStopWindowMs } from "./stop-windows.mjs";

import {
  ALL_SOCKET_SLEEP_SERVICES,
  NATIVE_SOCKET_SLEEP_SERVICES,
  PROXIED_SOCKET_SLEEP_SERVICES,
  PROXIED_BACKEND_PORT_SPECS,
  resolveSocketListenPort,
  resolveProxiedBackendPort,
} from "./socket-sleep.mjs";

export const DEFAULT_SYSTEMD_UNIT_DIR = "/etc/systemd/system";
export const DEFAULT_SYSTEMD_ENV_FILE = "/etc/memex/memex.env";
const SYSTEMD_SOCKET_PROXYD_BIN = "/usr/lib/systemd/systemd-socket-proxyd";

function unitNameForService(serviceName) {
  return `memex-${serviceName}.service`;
}

function socketUnitNameForService(serviceName) {
  return `memex-${serviceName}.socket`;
}

function proxyUnitNameForService(serviceName) {
  return `memex-${serviceName}-proxy.service`;
}

function dependencyUnitForService(serviceName, idleSleepMinutesForService) {
  const minutes =
    typeof idleSleepMinutesForService === "function"
      ? idleSleepMinutesForService(serviceName)
      : Number(idleSleepMinutesForService ?? 0);
  if (minutes > 0 && ALL_SOCKET_SLEEP_SERVICES.has(serviceName)) {
    return socketUnitNameForService(serviceName);
  }
  return unitNameForService(serviceName);
}

function resolveSystemdServiceIdleSleepMinutes(serviceName, config) {
  if (config?.mode !== "self-hosted") return 0;
  return resolveServiceIdleSleepMinutes(serviceName, config);
}

function quoteSystemdArg(value) {
  const str = String(value);
  if (/^[A-Za-z0-9_./:@=+-]+$/.test(str)) return str;
  return `"${str.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

function formatExecStart(parts) {
  return parts.map(quoteSystemdArg).join(" ");
}

function renderTargetUnit(serviceNames, idleSleepMinutesForService = () => 0) {
  const serviceUnits = serviceNames.map((name) =>
    dependencyUnitForService(name, idleSleepMinutesForService),
  );
  return [
    "[Unit]",
    "Description=Memex Native Self-Hosted Stack",
    `After=network-online.target memex-prepare.service`,
    `Wants=network-online.target memex-pgbackrest.timer`,
    `Requires=memex-prepare.service ${serviceUnits.join(" ")}`,
    "",
    "[Install]",
    "WantedBy=multi-user.target",
    "",
  ].join("\n");
}

function renderPrepareUnit({
  nodeBin,
  cliPath,
  repoRoot,
  envFile,
  user,
  group,
}) {
  const execStart = formatExecStart([
    nodeBin,
    cliPath,
    "prepare",
    "--mode",
    "self-hosted",
    "--skip-seed",
    "--env-file",
    envFile,
  ]);
  return [
    "[Unit]",
    "Description=Memex Stack Prepare (Postgres init, Realtime schemas, SQL migrations)",
    "After=network-online.target",
    "Wants=network-online.target",
    "PartOf=memex.target",
    "",
    "[Service]",
    "Type=oneshot",
    "RemainAfterExit=yes",
    `User=${user}`,
    `Group=${group}`,
    `WorkingDirectory=${repoRoot}`,
    `EnvironmentFile=${envFile}`,
    `ExecStart=${execStart}`,
    "TimeoutStartSec=300s",
    "",
    "[Install]",
    "WantedBy=memex.target",
    "",
  ].join("\n");
}

function renderSocketUnit(
  serviceName,
  { listenPort, listenPorts = [listenPort], targetService },
) {
  return [
    "[Unit]",
    `Description=Memex ${serviceName} socket`,
    "PartOf=memex.target",
    "",
    "[Socket]",
    ...listenPorts.map((port) => `ListenStream=127.0.0.1:${port}`),
    `Service=${targetService}`,
    "",
    "[Install]",
    "WantedBy=sockets.target memex.target",
    "",
  ].join("\n");
}

function renderSocketProxyServiceUnit(
  serviceName,
  { user, group, backendPort, idleSleepMinutes },
) {
  const backendUnit = unitNameForService(serviceName);
  const socketUnit = socketUnitNameForService(serviceName);
  const execStart = formatExecStart([
    SYSTEMD_SOCKET_PROXYD_BIN,
    `--exit-idle-time=${idleSleepMinutes}m`,
    `127.0.0.1:${backendPort}`,
  ]);
  return [
    "[Unit]",
    `Description=Memex ${serviceName} idle socket proxy`,
    `Requires=${backendUnit} ${socketUnit}`,
    `BindsTo=${backendUnit}`,
    `After=${backendUnit} ${socketUnit}`,
    "PartOf=memex.target",
    "",
    "[Service]",
    "Type=simple",
    `User=${user}`,
    `Group=${group}`,
    `ExecStart=${execStart}`,
    "PrivateTmp=yes",
    "PrivateDevices=yes",
    "",
  ].join("\n");
}

function renderServiceUnit(
  service,
  {
    nodeBin,
    cliPath,
    execScriptPath,
    repoRoot,
    envFile,
    user,
    group,
    activeSet,
    getIdleSleepMinutes = null,
    idleSleepMinutes = 0,
    backendPort = null,
    // Core with idle sleep: memex-core.socket holds its listening sockets
    // and core restarts itself when idle after use.
    holdsListenSockets = false,
  },
) {
  const resolveMinutes =
    typeof getIdleSleepMinutes === "function"
      ? getIdleSleepMinutes
      : () => idleSleepMinutes;
  const serviceIdleSleepMinutes = resolveMinutes(service.name);
  const isNativeSocketSleep =
    serviceIdleSleepMinutes > 0 &&
    NATIVE_SOCKET_SLEEP_SERVICES.has(service.name);
  const isProxiedSocketSleep =
    serviceIdleSleepMinutes > 0 &&
    PROXIED_SOCKET_SLEEP_SERVICES.has(service.name);
  const depUnits = (service.dependsOn ?? [])
    .filter((dep) => activeSet.has(dep))
    .map((dep) => dependencyUnitForService(dep, resolveMinutes));
  const afterUnits = [
    "network-online.target",
    "memex-prepare.service",
    ...depUnits,
    ...(isNativeSocketSleep || holdsListenSockets
      ? [socketUnitNameForService(service.name)]
      : []),
  ];
  const requiresUnits = [
    "memex-prepare.service",
    ...depUnits,
    ...(isNativeSocketSleep || holdsListenSockets
      ? [socketUnitNameForService(service.name)]
      : []),
  ];
  const execStart = formatExecStart([
    "/bin/sh",
    execScriptPath,
    service.name,
    "--mode",
    "self-hosted",
    "--env-file",
    envFile,
    "--node-bin",
    nodeBin,
  ]);
  const execStartPost = isProxiedSocketSleep
    ? formatExecStart([
        nodeBin,
        cliPath,
        "wait-ready",
        service.name,
        "--mode",
        "self-hosted",
        "--env-file",
        envFile,
      ])
    : null;

  const isPostgres = service.name === "postgres";
  const isGateway = service.name === "gateway";
  const isCore = service.name === "core";
  const backendSpec = isProxiedSocketSleep
    ? PROXIED_BACKEND_PORT_SPECS[service.name]
    : null;

  const lines = [
    "[Unit]",
    `Description=Memex ${service.name} service`,
    `After=${afterUnits.join(" ")}`,
    `Requires=${requiresUnits.join(" ")}`,
    ...(isProxiedSocketSleep
      ? [
          `PartOf=${proxyUnitNameForService(service.name)} memex.target`,
          "StopWhenUnneeded=yes",
        ]
      : ["PartOf=memex.target"]),
    "",
    "[Service]",
    "Type=simple",
    `User=${user}`,
    `Group=${group}`,
    `WorkingDirectory=${repoRoot}`,
    `EnvironmentFile=${envFile}`,
    ...(isCore ? ["Environment=MEMEX_PERFORMANCE_PRESETS_ONLY=true"] : []),
    ...(backendSpec && backendPort !== null
      ? [`Environment=${backendSpec.servicePortEnv}=${backendPort}`]
      : []),
    `ExecStart=${execStart}`,
    ...(execStartPost ? [`ExecStartPost=${execStartPost}`] : []),
    // A clean idle exit of core must restart it too.
    `Restart=${holdsListenSockets ? "always" : "on-failure"}`,
    `RestartSec=${isCore ? "2s" : "5s"}`,
    `TimeoutStopSec=${isPostgres ? 120 : systemdStopWindowMs(service) / 1_000}s`,
    ...(isPostgres ? ["KillSignal=SIGINT"] : []),
    ...(isGateway
      ? [
          "AmbientCapabilities=CAP_NET_BIND_SERVICE",
          "CapabilityBoundingSet=CAP_NET_BIND_SERVICE",
        ]
      : []),
    "LimitNOFILE=65536",
    "",
    ...(!isNativeSocketSleep && !isProxiedSocketSleep
      ? ["[Install]", "WantedBy=memex.target", ""]
      : []),
  ];
  return lines.join("\n");
}

function renderPgBackRestServiceUnit({
  nodeBin,
  cliPath,
  repoRoot,
  envFile,
  user,
  group,
}) {
  const execStart = formatExecStart([
    nodeBin,
    cliPath,
    "backup",
    "run",
    "--mode",
    "self-hosted",
    "--env-file",
    envFile,
  ]);
  return [
    "[Unit]",
    "Description=Memex pgBackRest Backup Run (self-hosted cloud PITR)",
    "After=network-online.target memex-postgres.service",
    "Requires=memex-postgres.service",
    "",
    "[Service]",
    "Type=oneshot",
    `User=${user}`,
    `Group=${group}`,
    `WorkingDirectory=${repoRoot}`,
    `EnvironmentFile=${envFile}`,
    `ExecStart=${execStart}`,
    "TimeoutStartSec=3600s",
    "",
  ].join("\n");
}

function renderPgBackRestTimerUnit() {
  return [
    "[Unit]",
    "Description=Memex pgBackRest Scheduled Backup Check (every 15 minutes)",
    "PartOf=memex.target",
    "",
    "[Timer]",
    "OnBootSec=2min",
    "OnUnitActiveSec=15min",
    "Persistent=true",
    "Unit=memex-pgbackrest.service",
    "",
    "[Install]",
    "WantedBy=timers.target memex.target",
    "",
  ].join("\n");
}

export function renderSystemdUnits({
  config,
  registry,
  services = null,
  envFile = DEFAULT_SYSTEMD_ENV_FILE,
  user = "memex",
  group = user,
  nodeBin = config.nodeBin,
  repoRoot = config.repoRoot,
}) {
  const requested =
    Array.isArray(services) && services.length > 0
      ? services
      : [...registry.keys()];
  const ordered = resolveDependencyOrder(registry, requested);
  const activeNames = ordered.map((service) => service.name);
  const activeSet = new Set(activeNames);
  const getIdleSleepMinutes = (serviceName) =>
    resolveSystemdServiceIdleSleepMinutes(serviceName, config);
  const coreIdleSleepMinutes =
    config?.mode === "self-hosted" ? resolveIdleSleepMinutes(config) : 0;
  const cliPath = path.join(repoRoot, "server/launcher/cli.mjs");
  const execScriptPath = path.join(repoRoot, "server/launcher/exec.sh");
  const shared = {
    nodeBin,
    cliPath,
    execScriptPath,
    repoRoot,
    envFile,
    user,
    group,
  };

  const units = new Map();
  units.set("memex.target", renderTargetUnit(activeNames, getIdleSleepMinutes));
  units.set("memex-prepare.service", renderPrepareUnit(shared));
  for (const service of ordered) {
    if (service.name === "core" && coreIdleSleepMinutes > 0) {
      // Fd order must match core's module order (core.mjs checks it).
      units.set(
        socketUnitNameForService(service.name),
        renderSocketUnit(service.name, {
          listenPorts: [service.port, ...(service.extraPorts ?? [])],
          targetService: unitNameForService(service.name),
        }),
      );
      units.set(
        unitNameForService(service.name),
        renderServiceUnit(service, {
          ...shared,
          activeSet,
          getIdleSleepMinutes,
          holdsListenSockets: true,
        }),
      );
      continue;
    }
    const serviceIdleSleepMinutes = getIdleSleepMinutes(service.name);
    if (
      serviceIdleSleepMinutes > 0 &&
      NATIVE_SOCKET_SLEEP_SERVICES.has(service.name)
    ) {
      const listenPort = resolveSocketListenPort(service.name, config);
      units.set(
        socketUnitNameForService(service.name),
        renderSocketUnit(service.name, {
          listenPort,
          targetService: unitNameForService(service.name),
        }),
      );
      units.set(
        unitNameForService(service.name),
        renderServiceUnit(service, {
          ...shared,
          activeSet,
          getIdleSleepMinutes,
        }),
      );
      continue;
    }

    if (
      serviceIdleSleepMinutes > 0 &&
      PROXIED_SOCKET_SLEEP_SERVICES.has(service.name)
    ) {
      const listenPort = resolveSocketListenPort(service.name, config);
      const backendPort = resolveProxiedBackendPort(
        service.name,
        config,
        listenPort,
      );
      units.set(
        socketUnitNameForService(service.name),
        renderSocketUnit(service.name, {
          listenPort,
          targetService: proxyUnitNameForService(service.name),
        }),
      );
      units.set(
        proxyUnitNameForService(service.name),
        renderSocketProxyServiceUnit(service.name, {
          user,
          group,
          backendPort,
          idleSleepMinutes: serviceIdleSleepMinutes,
        }),
      );
      units.set(
        unitNameForService(service.name),
        renderServiceUnit(service, {
          ...shared,
          activeSet,
          getIdleSleepMinutes,
          backendPort,
        }),
      );
      continue;
    }

    units.set(
      unitNameForService(service.name),
      renderServiceUnit(service, {
        ...shared,
        activeSet,
        getIdleSleepMinutes,
      }),
    );
  }
  units.set("memex-pgbackrest.service", renderPgBackRestServiceUnit(shared));
  units.set("memex-pgbackrest.timer", renderPgBackRestTimerUnit());

  if (!services?.length)
    addAdminUnits(units, { ...shared, homeDir: config.homeDir });
  return units;
}

function runSystemctl(args) {
  return new Promise((resolve, reject) => {
    const child = spawn("systemctl", args, { stdio: "inherit" });
    child.once("error", reject);
    child.once("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`systemctl ${args.join(" ")} exited with ${code}`));
    });
  });
}

export const writeSystemdUnits = Effect.fnUntraced(function* ({
  units,
  outputDir,
  log = (line) => process.stdout.write(`[launcher:systemd] ${line}\n`),
}) {
  yield* io(() => mkdir(outputDir, { recursive: true }));
  const written = [];
  for (const [filename, content] of units.entries()) {
    const filePath = path.join(outputDir, filename);
    // The service reads units to detect systemd even when root uses umask 077.
    yield* writeSharedFile(filePath, content, { mode: 0o644, exactMode: true });
    written.push(filePath);
    log(`Wrote ${filePath}`);
  }
  return written;
});

export const installSystemdUnits = Effect.fnUntraced(function* ({
  config,
  registry,
  services = null,
  unitDir = DEFAULT_SYSTEMD_UNIT_DIR,
  envFile = DEFAULT_SYSTEMD_ENV_FILE,
  user = "memex",
  group = user,
  nodeBin = config.nodeBin,
  repoRoot = config.repoRoot,
  enable = true,
  start = false,
  log = (line) => process.stdout.write(`[launcher:systemd] ${line}\n`),
}) {
  const units = renderSystemdUnits({
    config,
    registry,
    services,
    envFile,
    user,
    group,
    nodeBin,
    repoRoot,
  });
  if (units.has("memex-admin.socket"))
    checkAdminInstall({ repoRoot, nodeBin, user });
  const written = yield* writeSystemdUnits({ units, outputDir: unitDir, log });

  // Older releases installed separate units for services that now run inside
  // gateway (public-proxy) or core (auth, storage-gateway, functions, server).
  // Also remove optional idle-sleep socket/proxy units when sleep is disabled.
  const targetedInstall = Array.isArray(services) && services.length > 0;
  const optionalIdleSleepUnits = ["core", ...ALL_SOCKET_SLEEP_SERVICES]
    .filter((name) => !targetedInstall || units.has(unitNameForService(name)))
    .flatMap((name) =>
      PROXIED_SOCKET_SLEEP_SERVICES.has(name)
        ? [socketUnitNameForService(name), proxyUnitNameForService(name)]
        : [socketUnitNameForService(name)],
    );
  const removableUnits = [
    "memex-public-proxy.service",
    "memex-auth.service",
    "memex-storage-gateway.service",
    "memex-functions-always-on.service",
    "memex-functions-serverless.service",
    "memex-server.service",
    ...optionalIdleSleepUnits,
  ];
  for (const obsoleteUnitName of removableUnits) {
    if (units.has(obsoleteUnitName)) continue;
    const obsoleteUnitPath = path.join(unitDir, obsoleteUnitName);
    if (yield* pathExists(obsoleteUnitPath)) {
      log(`Removing obsolete ${obsoleteUnitName}...`);
      yield* io(() =>
        runSystemctl(["disable", "--now", obsoleteUnitName]).catch(
          () => undefined,
        ),
      );
      yield* io(() => rm(obsoleteUnitPath, { force: true }));
    }
  }

  log("Reloading systemd daemon...");
  yield* io(() => runSystemctl(["daemon-reload"]));

  const socketUnitNames = [...units.keys()].filter(
    (name) => name.endsWith(".socket") && name !== "memex-admin.socket",
  );
  if (enable) {
    const enableUnits = [
      "memex.target",
      "memex-pgbackrest.timer",
      ...socketUnitNames,
      ...(units.has("memex-admin.socket")
        ? ["memex-admin.socket", "memex-operations.path"]
        : []),
    ];
    log(`Enabling ${enableUnits.join(", ")}...`);
    yield* io(() => runSystemctl(["enable", ...enableUnits]));
  }
  if (start) {
    if (socketUnitNames.length > 0) {
      for (const serviceName of ALL_SOCKET_SLEEP_SERVICES) {
        if (!units.has(socketUnitNameForService(serviceName))) continue;
        if (PROXIED_SOCKET_SLEEP_SERVICES.has(serviceName)) {
          yield* io(() =>
            runSystemctl(["stop", proxyUnitNameForService(serviceName)]).catch(
              () => undefined,
            ),
          );
        }
        yield* io(() =>
          runSystemctl(["stop", unitNameForService(serviceName)]).catch(
            () => undefined,
          ),
        );
      }
      // A running core may hold its ports itself; stop it so
      // memex-core.socket can bind them.
      if (units.has(socketUnitNameForService("core"))) {
        yield* io(() =>
          runSystemctl(["stop", unitNameForService("core")]).catch(
            () => undefined,
          ),
        );
      }
    }
    // `start` would leave the services of the previous release running. Each
    // unit is part of the target, so a restart reaches all of them.
    log("Restarting memex.target and memex-pgbackrest.timer...");
    yield* io(() =>
      runSystemctl(["restart", "memex.target", "memex-pgbackrest.timer"]),
    );
  }
  return { written, unitNames: [...units.keys()] };
});
