import { execFileSync, spawn, spawnSync } from "node:child_process";
import { randomInt } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:net";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";
import { loadLauncherConfig } from "../../server/launcher/config.mjs";
import { PROXIED_BACKEND_PORT_SPECS } from "../../server/launcher/socket-sleep.mjs";
import { createDevProcessLifecycle } from "./dev-process-lifecycle.mjs";
import { parsePreviewParts } from "./preview-parts.mjs";
import {
  PREVIEW_IDLE_EXIT_CODE,
  waitForPreviewVisit,
} from "./preview-sleep.mjs";
import { readPreviewState, writePreviewState } from "./preview-state.mjs";

const START_TIMEOUT_MS = 5 * 60_000;
const STOP_GRACE_MS = 3_000;
const repoRoot = process.cwd();
const requested = parsePreviewParts(process.argv.slice(2));

function available(port) {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", (error) => {
      if (error.code === "EADDRINUSE") resolve(false);
      else reject(error);
    });
    server.listen(port, "127.0.0.1", () => server.close(() => resolve(true)));
  });
}

function isRunning(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error.code !== "ESRCH") throw error;
    return false;
  }
}

const previewUrl = (offset) => `http://localhost:${3002 + offset}/`;

async function isReady(offset) {
  const url = previewUrl(offset);
  const gateway = `http://127.0.0.1:${8787 + offset}/api/__health`;
  try {
    // A page request also wakes a sleeping preview.
    const page = await globalThis.fetch(url, {
      headers: { accept: "text/html" },
      signal: globalThis.AbortSignal.timeout(START_TIMEOUT_MS),
    });
    const health = await globalThis.fetch(gateway, {
      signal: globalThis.AbortSignal.timeout(5_000),
    });
    const status = await health.json();
    return (
      page.ok && health.ok && status.ok && status.mode === "public-gateway"
    );
  } catch {
    // The preview still starts.
    return false;
  }
}

const previous = readPreviewState(repoRoot);
if (previous && isRunning(previous.pid)) {
  const added = requested.filter((part) => !previous.parts.includes(part));
  if (added.length > 0) {
    writePreviewState(repoRoot, {
      ...previous,
      parts: [...previous.parts, ...added],
    });
    process.stdout.write(`[dev] Adding to the preview: ${added.join(", ")}\n`);
  }
  const deadline = Date.now() + START_TIMEOUT_MS;
  while (!(await isReady(previous.offset))) {
    if (Date.now() > deadline || !isRunning(previous.pid)) {
      throw new Error(
        "The preview process is running but not ready. Check its startup output.",
      );
    }
    await delay(1_000);
  }
  process.stdout.write(
    `[dev] Web app ready at ${previewUrl(previous.offset)}\n`,
  );
  process.exit(0);
}

process.env.MEMEX_LAUNCHER_ISOLATED_ENV = "true";
process.env.MEMEX_LAUNCHER_MODE = "local";
execFileSync("pnpm", ["install", "--frozen-lockfile"], { stdio: "inherit" });

// Keep the same ports across restarts. The launcher can still be serving
// this worktree's database after the web watchers exit.
async function chooseOffset() {
  if (previous) return previous.offset;
  for (let attempt = 0; attempt < 32; attempt++) {
    const offset = randomInt(4000, 10000);
    // Browsers block port 10080.
    if (3002 + offset === 10080) continue;
    const { ports } = await loadLauncherConfig({ portOffset: offset });
    const proxiedBackendPorts = Object.values(PROXIED_BACKEND_PORT_SPECS).map(
      (spec) => spec.base + offset,
    );
    const checks = [
      3002 + offset,
      5369 + offset,
      ...Object.values(ports),
      ...proxiedBackendPorts,
    ];
    if ((await Promise.all(checks.map(available))).every(Boolean))
      return offset;
  }
  throw new Error("No free set of development ports found.");
}

const offset = await chooseOffset();
const webPort = 3002 + offset;
const gatewayPort = 8787 + offset;
if (
  previous &&
  (!(await available(webPort)) || !(await available(gatewayPort)))
) {
  throw new Error(
    "The saved preview ports are occupied. Check this worktree’s running processes.",
  );
}
Object.assign(process.env, {
  MEMEX_WEB_PORT: String(webPort),
  MEMEX_PUBLIC_GATEWAY_PORT: String(gatewayPort),
  MEMEX_LAUNCHER_PORT_OFFSET: String(offset),
  APP_ORIGIN: `http://localhost:${webPort}`,
  ALLOWED_PARENT_ORIGINS: `http://localhost:${webPort},http://127.0.0.1:${webPort}`,
});
writePreviewState(repoRoot, { offset, pid: process.pid, parts: requested });
// Auth and storage have independent lockfiles outside the pnpm workspace.
execFileSync(
  process.execPath,
  ["server/launcher/cli.mjs", "install", "node-deps"],
  { stdio: "inherit" },
);
execFileSync(process.execPath, ["server/launcher/cli.mjs", "up"], {
  stdio: "inherit",
});

let processes = null;
let isStopping = false;
const lifecycle = createDevProcessLifecycle({
  label: "preview",
  onCleanup: stop,
});

async function stop() {
  if (isStopping) return;
  isStopping = true;
  if (processes) {
    const exited = once(processes, "exit");
    processes.kill("SIGTERM");
    await Promise.race([exited, delay(STOP_GRACE_MS)]);
    lifecycle.terminateAll("SIGKILL");
  }
  // Nothing else uses this worktree's backend. A sleeping one is off already.
  spawnSync(process.execPath, ["server/launcher/cli.mjs", "stop", "all"], {
    stdio: "inherit",
  });
  lifecycle.disarm();
  process.exit(0);
}
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, stop);

function runProcesses() {
  return new Promise((resolve, reject) => {
    processes = spawn(
      process.execPath,
      ["scripts/dev/run-local-dev-processes.mjs", "--preview"],
      { stdio: ["ignore", "inherit", "inherit"], detached: true },
    );
    lifecycle.trackChild(processes);
    processes.once("error", reject);
    processes.once("exit", (code) => {
      processes = null;
      resolve(code ?? 1);
    });
  });
}

async function sendVisitor(openWebApp) {
  while (!(await isReady(offset))) await delay(500);
  openWebApp();
}

for (;;) {
  const code = await runProcesses();
  // `stop` still stops the backend and then ends this process.
  if (isStopping) break;
  if (code !== PREVIEW_IDLE_EXIT_CODE) {
    lifecycle.disarm();
    process.exit(code);
  }
  const openWebApp = await waitForPreviewVisit(webPort, {
    onListening: () =>
      process.stdout.write(
        `[dev] The preview sleeps. Open ${previewUrl(offset)} to start it again.\n`,
      ),
  });
  process.stdout.write("[dev] Somebody opened the preview. It starts.\n");
  void sendVisitor(openWebApp);
}
