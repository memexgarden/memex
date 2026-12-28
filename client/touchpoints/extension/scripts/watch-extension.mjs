import { dirname, resolve } from "path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "url";
import { runnerImport } from "vite";

const clientDir = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const repoRoot = resolve(clientDir, "..");

async function loadLocalBackendEnvironment() {
  const { localDevelopmentEnvironment } = await import(
    pathToFileURL(resolve(repoRoot, "server/launcher/config.mjs")).href
  );
  return localDevelopmentEnvironment();
}

function parseArgs(argv) {
  let mode = process.env.MODE || "development";
  const targets = [];

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--mode") {
      mode = argv[index + 1] ?? mode;
      index += 1;
      continue;
    }
    if (arg === "--targets") {
      const value = argv[index + 1];
      if (value) {
        targets.push(...value.split(",").filter(Boolean));
      }
      index += 1;
      continue;
    }
    if (!arg.startsWith("-")) {
      targets.push(arg);
    }
  }

  if (targets.length === 0) {
    throw new Error(
      "Usage: watch-extension.mjs [--mode <mode>] --targets <t1,t2,...>",
    );
  }

  return { mode, targets };
}

const { mode, targets } = parseArgs(process.argv.slice(2));
// Default an unset NODE_ENV to "development" before calling runnerImport so a
// dev watch launched with --mode production (dev:ext:prod) does not promote an
// unset NODE_ENV to "production".
if (!process.env.NODE_ENV) {
  process.env.NODE_ENV = "development";
}
const { module: orchestrator } = await runnerImport(
  resolve(clientDir, "build-config/extension/orchestrator.ts"),
  {
    configFile: false,
    root: clientDir,
    mode: "development",
    logLevel: "error",
  },
);

let handle = null;
let isShuttingDown = false;

async function shutdown(exitCode = 0) {
  if (isShuttingDown) {
    return;
  }
  isShuttingDown = true;
  if (handle) {
    await handle.close();
  }
  process.exit(exitCode);
}

for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
  process.on(signal, () => {
    void shutdown(0);
  });
}

try {
  handle = await orchestrator.watchExtensionTargets({
    mode,
    targets,
    loadLocalBackendEnvironment,
  });
} catch (error) {
  console.error("[ext:watch] failed to start extension watchers:", error);
  await shutdown(1);
}
