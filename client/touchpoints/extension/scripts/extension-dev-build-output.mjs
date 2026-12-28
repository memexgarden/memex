import { execFileSync } from "child_process";
import { copyFile, mkdir, readdir, rm, stat } from "fs/promises";
import process from "node:process";
import { dirname, resolve } from "path";
import { getViteConfigPath } from "../../../build-config/targets.mjs";
import {
  acquireExtensionStaticSyncLock,
  EXTENSION_ASSET_DIRS,
  EXTENSION_BUNDLED_FONTS_DIR,
  getExtensionDevOutDir,
} from "./extension-static.mjs";

const EXTENSION_DEV_BUILD_TARGETS = new Set([
  "background",
  "content-script",
  "content-script-ui",
  "content-script-dev-shell",
  "content-script-ui-dev",
  "twitter-main-world",
  "offscreen-latex",
  "options",
]);

// Hard V8 old-space heap limit (MB) for the single orchestrated extension watch
// process (exceeding it crashes the watcher). Measured live V8 heap is ~163 MB
// for the 6 default targets (~245 MB heapTotal, ~1.67 GB RSS) and ~463 MB with
// `options` (~502 MB heapTotal, ~1.99 GB RSS); Rolldown's native allocator
// holds the remaining RSS outside V8, so 2048 MB leaves >4x V8 heap headroom.
const EXTENSION_ORCHESTRATED_WATCH_MAX_OLD_SPACE_MB = "2048";

function sanitizeTargetName(target) {
  return target.replaceAll(/[^a-zA-Z0-9_.-]/g, "-");
}

function parseProcessList() {
  let output = "";
  try {
    output = execFileSync("ps", ["-axo", "pid,ppid,pgid,command"], {
      encoding: "utf8",
    });
  } catch {
    return [];
  }

  return output
    .split("\n")
    .slice(1)
    .map((line) => {
      const match = line.trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s+(.+)$/);
      if (!match) {
        return null;
      }

      return {
        command: match[4],
        pgid: Number(match[3]),
        pid: Number(match[1]),
        ppid: Number(match[2]),
      };
    })
    .filter(Boolean);
}

function getWatchTarget(command, watchScriptPath) {
  const scriptIndex = command.indexOf(watchScriptPath);
  if (scriptIndex === -1) {
    return null;
  }

  const rest = command.slice(scriptIndex + watchScriptPath.length).trim();
  return rest.split(/\s+/)[0] || null;
}

function isProcessRunning(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === "EPERM";
  }
}

function signalProcess(processInfo, signal) {
  try {
    if (processInfo.pgid === processInfo.pid) {
      process.kill(-processInfo.pgid, signal);
      return;
    }
  } catch {
    // Fall back to signalling only the process below.
  }

  try {
    process.kill(processInfo.pid, signal);
  } catch {
    // The process may already have exited.
  }
}

async function wait(ms) {
  await new Promise((resolveWait) => {
    setTimeout(resolveWait, ms);
  });
}

async function copyDirectoryContents(sourceDir, destinationDir, excludedDirs) {
  await mkdir(destinationDir, { recursive: true });
  let entries;
  try {
    entries = await readdir(sourceDir, { withFileTypes: true });
  } catch (error) {
    if (error?.code === "ENOENT") {
      return;
    }
    throw error;
  }

  for (const entry of entries) {
    const sourcePath = resolve(sourceDir, entry.name);
    const destinationPath = resolve(destinationDir, entry.name);

    if (entry.isDirectory()) {
      if (excludedDirs.includes(sourcePath)) {
        continue;
      }
      await copyDirectoryContents(sourcePath, destinationPath, excludedDirs);
      continue;
    }

    if (entry.isFile()) {
      await mkdir(resolve(destinationPath, ".."), { recursive: true });
      try {
        await copyFile(sourcePath, destinationPath);
      } catch (error) {
        if (error?.code !== "ENOENT") {
          throw error;
        }
      }
    }
  }
}

export function isExtensionDevBuildTarget(target) {
  return EXTENSION_DEV_BUILD_TARGETS.has(target);
}

export function getExtensionDevTargetOutDir({ rootDir, target }) {
  return resolve(
    rootDir,
    "build/client/extension/dev-targets",
    sanitizeTargetName(target),
  );
}

// Single Node/Vite process hosting all extension target watchers together.
// Non-UI targets skip Tailwind/React/Babel plugins, UI targets share one
// in-memory React Compiler cache, and initial builds stagger with bounded
// concurrency before each Rolldown watcher tracks its own module graph.
export function getExtensionOrchestratedWatchCommand({
  mode,
  rootDir,
  targets,
}) {
  const maxOldSpaceMb =
    process.env.MEMEX_DEV_VITE_MAX_OLD_SPACE_MB ??
    EXTENSION_ORCHESTRATED_WATCH_MAX_OLD_SPACE_MB;
  const nodeOptions = process.env.NODE_OPTIONS ?? "";
  return {
    command: process.execPath,
    args: [
      resolve(
        rootDir,
        "client/touchpoints/extension/scripts/watch-extension.mjs",
      ),
      "--mode",
      mode,
      "--targets",
      targets.join(","),
    ],
    env:
      maxOldSpaceMb && !nodeOptions.includes("--max-old-space-size")
        ? {
            NODE_OPTIONS:
              `${nodeOptions} --max-old-space-size=${maxOldSpaceMb}`.trim(),
          }
        : {},
  };
}

function isExtensionWatchBuildCommand({ command, appDir, rootDir }) {
  const orchestratedWatchScript = resolve(
    appDir,
    "touchpoints/extension/scripts/watch-extension.mjs",
  );
  if (command.includes(orchestratedWatchScript)) {
    return true;
  }
  const configPath = getViteConfigPath("background");
  return (
    command.includes(" build --watch ") &&
    (`${command} `.includes(` --config ${resolve(appDir, configPath)} `) ||
      (`${command} `.includes(` --config ${configPath} `) &&
        command.includes(`${resolve(rootDir, "node_modules")}/`)))
  );
}

export async function resetExtensionDevTargetOutDir(outDir) {
  await rm(outDir, { recursive: true, force: true });
  await mkdir(outDir, { recursive: true });
}

async function pruneStaticAssetDirectory({
  sourceDir,
  destinationDir,
  keepDir,
}) {
  let sourceEntries;
  try {
    sourceEntries = await readdir(sourceDir, { withFileTypes: true });
  } catch (error) {
    if (error?.code === "ENOENT") {
      return;
    }
    throw error;
  }
  const sourceByName = new Map(
    sourceEntries.map((entry) => [entry.name, entry]),
  );
  const entries = await readdir(destinationDir, { withFileTypes: true });

  for (const entry of entries) {
    const destinationPath = resolve(destinationDir, entry.name);
    if (destinationPath === keepDir) {
      continue;
    }

    const source = sourceByName.get(entry.name);
    if (!source || source.isDirectory() !== entry.isDirectory()) {
      await rm(destinationPath, { recursive: true, force: true });
    } else if (entry.isDirectory()) {
      await pruneStaticAssetDirectory({
        sourceDir: resolve(sourceDir, entry.name),
        destinationDir: destinationPath,
        keepDir,
      });
    }
  }
}

export async function publishExtensionDevTargetOutput({
  appDir,
  targetOutDir,
}) {
  const releaseLock = await acquireExtensionStaticSyncLock(appDir);
  try {
    await stat(targetOutDir);
    const targetRootDir = dirname(targetOutDir);
    const stagedTargets = (
      await readdir(targetRootDir, { withFileTypes: true })
    )
      .filter((stagedTarget) => stagedTarget.isDirectory())
      .sort((left, right) => left.name.localeCompare(right.name));
    const extensionOutDir = getExtensionDevOutDir(appDir);

    await mkdir(extensionOutDir, { recursive: true });

    const staticTargetDir = resolve(targetRootDir, "extension-static");
    const hasStaticTarget = stagedTargets.some(
      (target) => target.name === "extension-static",
    );
    const bundledFontsDir = resolve(
      extensionOutDir,
      EXTENSION_BUNDLED_FONTS_DIR,
    );
    for (const assetDir of EXTENSION_ASSET_DIRS) {
      const assetPath = `public/files/${assetDir}`;
      const destinationDir = resolve(extensionOutDir, assetPath);
      await mkdir(destinationDir, { recursive: true });
      await pruneStaticAssetDirectory({
        sourceDir: resolve(staticTargetDir, assetPath),
        destinationDir,
        keepDir: bundledFontsDir,
      });
    }

    for (const stagedTarget of stagedTargets) {
      const sourceDir = resolve(targetRootDir, stagedTarget.name);
      const excludeStaticAssets =
        stagedTarget.name === "background" && hasStaticTarget;
      await copyDirectoryContents(
        sourceDir,
        extensionOutDir,
        excludeStaticAssets
          ? EXTENSION_ASSET_DIRS.map((dir) =>
              resolve(sourceDir, "public/files", dir),
            )
          : [],
      );
      if (excludeStaticAssets) {
        await copyDirectoryContents(
          resolve(sourceDir, EXTENSION_BUNDLED_FONTS_DIR),
          bundledFontsDir,
          [],
        );
      }
    }

    const rootEntries = await readdir(extensionOutDir, {
      withFileTypes: true,
    });
    await Promise.all(
      rootEntries
        .filter(
          (entry) =>
            entry.isFile() && /\.(?:woff2?|ttf|otf|eot)$/i.test(entry.name),
        )
        .map((entry) =>
          rm(resolve(extensionOutDir, entry.name), { force: true }),
        ),
    );
  } finally {
    await releaseLock();
  }
}

export async function stopStaleExtensionDevWatchers({
  appDir,
  lockScope,
  logPrefix,
  rootDir,
  targets,
}) {
  const targetSet = new Set(targets);
  const watchScriptPath = resolve(
    appDir,
    "build-config/dev/run-throttled-vite-build-watch.mjs",
  );
  const staticWatchScriptPath = resolve(
    appDir,
    "touchpoints/extension/scripts/watch-extension-static.mjs",
  );
  const staleProcesses = parseProcessList().filter((processInfo) => {
    if (processInfo.pid === process.pid) {
      return false;
    }

    if (
      processInfo.command.includes(staticWatchScriptPath) ||
      isExtensionWatchBuildCommand({
        command: processInfo.command,
        appDir,
        rootDir,
      })
    ) {
      return true;
    }

    const watchTarget = getWatchTarget(processInfo.command, watchScriptPath);
    return watchTarget ? targetSet.has(watchTarget) : false;
  });

  if (staleProcesses.length > 0) {
    console.warn(
      `[${logPrefix}] stopping ${staleProcesses.length} stale extension dev watcher(s)`,
    );
    for (const processInfo of staleProcesses) {
      signalProcess(processInfo, "SIGTERM");
    }

    await wait(1000);

    for (const processInfo of staleProcesses) {
      if (isProcessRunning(processInfo.pid)) {
        signalProcess(processInfo, "SIGKILL");
      }
    }
  }

  await Promise.all(
    ["lock", "queue.lock", "state.json"].map((suffix) =>
      rm(
        resolve(
          rootDir,
          `build/client/vite-build-watch/${lockScope}.${suffix}`,
        ),
        {
          force: true,
          recursive: true,
        },
      ),
    ),
  );
  await rm(resolve(rootDir, "build/client/extension/dev-targets"), {
    force: true,
    recursive: true,
  });
  if (!targetSet.has("options")) {
    const extensionDevOutDir = getExtensionDevOutDir(appDir);
    await Promise.all(
      ["options.js", "options.css"].map((fileName) =>
        rm(resolve(extensionDevOutDir, fileName), { force: true }),
      ),
    );
  }
}
