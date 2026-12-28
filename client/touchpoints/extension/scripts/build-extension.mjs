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
  let mode = process.env.MODE || "production";
  const targets = [];

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--mode") {
      mode = argv[index + 1] ?? mode;
      index += 1;
      continue;
    }
    if (arg === "--target" || arg === "--targets") {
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

  return {
    mode,
    targets: targets.length > 0 ? targets : undefined,
  };
}

const { mode, targets } = parseArgs(process.argv.slice(2));
// Match Vite CLI behavior before `runnerImport` creates its internal server
// (which otherwise defaults NODE_ENV to "development").
if (mode === "production" && !process.env.NODE_ENV) {
  process.env.NODE_ENV = "production";
}
const { module: orchestrator } = await runnerImport(
  resolve(clientDir, "build-config/extension/orchestrator.ts"),
  {
    configFile: false,
    root: clientDir,
    mode,
    logLevel: "error",
  },
);

await orchestrator.buildExtensionTargets({
  mode,
  targets,
  loadLocalBackendEnvironment,
});
