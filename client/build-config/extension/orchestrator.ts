import { mkdir, rm } from "fs/promises";
import process from "node:process";
import { resolve } from "path";
import { build, type InlineConfig } from "vite";
import { clientDir, repoRoot } from "../paths";
import { getTargetPluginCapabilities } from "../preset";
import {
  getExtensionDevTargetOutDir,
  resetExtensionDevTargetOutDir,
} from "../../touchpoints/extension/scripts/extension-dev-build-output.mjs";
import {
  getExtensionOutDir,
  syncExtensionStaticFiles,
} from "../../touchpoints/extension/scripts/extension-static.mjs";
import {
  createExtensionViteConfig,
  EXTENSION_ENTRIES,
  TARGET_ENTRYPOINTS,
} from "../../touchpoints/extension/vite.config";

// Non-UI targets first (heaviest first) so they finish quickly in parallel,
// followed by UI targets (heaviest first) so the first UI build warms the
// shared in-memory React Compiler cache for subsequent UI targets.
const PRODUCTION_BUILD_TARGET_ORDER = [
  "background",
  "offscreen-latex",
  "content-script",
  "twitter-main-world",
  "content-script-ui",
  "options",
] as const;

const DEFAULT_PRODUCTION_CONCURRENCY = 3;
const DEFAULT_WATCH_INITIAL_CONCURRENCY = 2;

interface BuildExtensionOptions {
  mode?: string;
  targets?: readonly string[];
  outDir?: string;
  cleanOutDir?: boolean;
  concurrency?: number;
  verbose?: boolean;
  loadLocalBackendEnvironment?: () => Promise<Record<string, string>>;
}

interface WatchExtensionOptions {
  mode?: string;
  targets: readonly string[];
  initialConcurrency?: number;
  verbose?: boolean;
  outDirRoot?: string;
  envDir?: string;
  skipPublish?: boolean;
  loadLocalBackendEnvironment?: () => Promise<Record<string, string>>;
}

interface ExtensionWatchHandle {
  targets: readonly string[];
  close: () => Promise<void>;
}

interface WatcherEvent {
  code: string;
  duration?: number;
  error?: unknown;
  result?: { close?: () => Promise<void> | void };
}

interface ExtensionWatcher {
  on(event: "event", listener: (event: WatcherEvent) => void): void;
  close(): Promise<void>;
}

function isExtensionWatcher(value: unknown): value is ExtensionWatcher {
  return (
    value != null &&
    typeof value === "object" &&
    "on" in value &&
    typeof value.on === "function" &&
    "close" in value &&
    typeof value.close === "function"
  );
}

export function parsePositiveInt(
  raw: string | undefined,
  fallback: number,
): number {
  if (raw == null || raw.trim() === "") {
    return fallback;
  }
  const parsed = Number.parseInt(raw, 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

export function orderExtensionTargets(targets: readonly string[]): string[] {
  const rank = new Map<string, number>(
    PRODUCTION_BUILD_TARGET_ORDER.map((name, index) => [name, index]),
  );
  return [...targets].sort((left, right) => {
    const leftRank = rank.get(left) ?? Number.MAX_SAFE_INTEGER;
    const rightRank = rank.get(right) ?? Number.MAX_SAFE_INTEGER;
    return leftRank - rightRank;
  });
}

function assertKnownTargets(targets: readonly string[]): void {
  for (const target of targets) {
    if (!(target in TARGET_ENTRYPOINTS)) {
      throw new Error(
        `Unknown extension build target "${target}". Known targets: ${Object.keys(TARGET_ENTRYPOINTS).join(", ")}.`,
      );
    }
  }
}

export async function runWithConcurrency<T>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  if (items.length === 0) {
    return;
  }
  const limit = Math.max(1, Math.min(concurrency, items.length));
  let nextIndex = 0;
  let firstError: unknown = null;

  async function runWorker(): Promise<void> {
    while (firstError === null) {
      const index = nextIndex;
      if (index >= items.length) {
        return;
      }
      nextIndex += 1;
      try {
        await worker(items[index]!);
      } catch (error) {
        firstError ??= error;
        return;
      }
    }
  }

  await Promise.all(Array.from({ length: limit }, () => runWorker()));
  if (firstError !== null) {
    throw firstError;
  }
}

function resolveProductionOutDir(explicitOutDir?: string): string {
  if (explicitOutDir) {
    return resolve(clientDir, explicitOutDir);
  }
  if (process.env.MEMEX_EXTENSION_OUT_DIR) {
    return resolve(clientDir, process.env.MEMEX_EXTENSION_OUT_DIR);
  }
  return getExtensionOutDir(clientDir);
}

/**
 * Builds all requested extension targets inside a single Node/Vite process:
 * - Cleans and syncs static assets once upfront (writing the fresh sync token
 *   before `background` bundles it).
 * - Uses `configFile: false` so Vite does not re-bundle `vite.config.ts` per
 *   target.
 * - Shares one in-memory React Compiler cache across UI targets.
 * - Runs fast non-UI targets first with bounded concurrency, then builds UI
 *   targets sequentially so the first warms the shared React Compiler cache
 *   without spawning 7 separate Node processes.
 */
export async function buildExtensionTargets(
  options: BuildExtensionOptions = {},
): Promise<{ outDir: string; targets: string[]; durationMs: number }> {
  const startedAt = Date.now();
  const mode = options.mode ?? process.env.MODE ?? "production";
  const targets = orderExtensionTargets(options.targets ?? EXTENSION_ENTRIES);
  assertKnownTargets(targets);

  const outDir = resolveProductionOutDir(options.outDir);
  const shouldClean =
    (options.cleanOutDir ?? true) && process.env.NO_CLEAN !== "true";
  const concurrency =
    options.concurrency ??
    parsePositiveInt(
      process.env.MEMEX_EXT_BUILD_CONCURRENCY,
      DEFAULT_PRODUCTION_CONCURRENCY,
    );
  const verbose =
    options.verbose ?? process.env.MEMEX_EXT_BUILD_VERBOSE === "true";

  if (shouldClean) {
    await rm(outDir, { recursive: true, force: true });
  }
  await mkdir(outDir, { recursive: true });

  const isProduction = mode === "production";
  // Match Vite CLI behavior: `vite build --mode production` sets NODE_ENV
  // before plugins (React/Babel) resolve their mode and cache fingerprint.
  if (isProduction && !process.env.NODE_ENV) {
    process.env.NODE_ENV = "production";
  }

  await syncExtensionStaticFiles({
    appDir: clientDir,
    mode,
    outDir,
    includeDevHotUiResources: !isProduction,
    writeStaticSyncToken: true,
    useDevManifest: !isProduction,
  });

  const buildOneTarget = async (target: string): Promise<void> => {
    const targetStartedAt = Date.now();
    const config = await createExtensionViteConfig({
      mode,
      command: "build",
      target,
      outDir,
      emptyOutDir: false,
      isLocalDevRuntime: false,
      isExtensionDevWatch: false,
      skipStaticSync: true,
      inMemoryReactCache: true,
      loadLocalBackendEnvironment: options.loadLocalBackendEnvironment,
    });
    const inlineConfig: InlineConfig = {
      ...config,
      configFile: false,
      mode,
      logLevel: verbose ? "info" : "warn",
    };
    await build(inlineConfig);
    const elapsedSeconds = ((Date.now() - targetStartedAt) / 1000).toFixed(2);
    process.stderr.write(`[ext:build] ${target} built in ${elapsedSeconds}s\n`);
  };

  // Run the pure/non-React targets in parallel first: they finish in under a
  // second total and never get starved behind synchronous Babel transforms.
  // Then run UI targets one at a time so the first warms the shared in-memory
  // React Compiler cache and subsequent UI targets reuse it without contending
  // on the single Node JS thread.
  const nonUiTargets = targets.filter(
    (target) =>
      !getTargetPluginCapabilities({ target, command: "build" }).needsReact,
  );
  const uiTargets = targets.filter(
    (target) =>
      getTargetPluginCapabilities({ target, command: "build" }).needsReact,
  );

  await runWithConcurrency(nonUiTargets, concurrency, buildOneTarget);
  await runWithConcurrency(uiTargets, 1, buildOneTarget);

  const durationMs = Date.now() - startedAt;
  process.stderr.write(
    `[ext:build] Built ${targets.length} extension targets in ${(durationMs / 1000).toFixed(2)}s\n`,
  );
  return { outDir, targets, durationMs };
}

function formatLogTime(): string {
  return new Date().toLocaleTimeString("en-GB", { hour12: false });
}

/**
 * Watches all requested extension dev targets inside a single Node/Vite
 * process. Initial builds are staggered with bounded concurrency to avoid a
 * 7-way startup CPU/RAM spike; once ready, each Rolldown watcher stays live
 * and incrementally rebuilds only when a file in its own module graph changes,
 * sharing one in-memory React Compiler cache across UI targets.
 */
export async function watchExtensionTargets(
  options: WatchExtensionOptions,
): Promise<ExtensionWatchHandle> {
  // Default an unset NODE_ENV to "development" before Vite runs so
  // `build({ mode: "production" })` (used by `dev:ext:prod`) does not promote
  // an unset NODE_ENV to "production".
  if (!process.env.NODE_ENV) {
    process.env.NODE_ENV = "development";
  }
  const mode = options.mode ?? process.env.MODE ?? "development";
  const targets = [...options.targets];
  assertKnownTargets(targets);

  const initialConcurrency =
    options.initialConcurrency ??
    parsePositiveInt(
      process.env.MEMEX_EXT_WATCH_INITIAL_CONCURRENCY,
      DEFAULT_WATCH_INITIAL_CONCURRENCY,
    );
  const verbose =
    options.verbose ?? process.env.MEMEX_EXT_BUILD_VERBOSE === "true";

  const watchers: ExtensionWatcher[] = [];
  let isClosed = false;

  const startTargetWatcher = async (target: string): Promise<void> => {
    if (isClosed) {
      return;
    }
    const targetOutDir = options.outDirRoot
      ? resolve(options.outDirRoot, target)
      : getExtensionDevTargetOutDir({
          rootDir: repoRoot,
          target,
        });
    await resetExtensionDevTargetOutDir(targetOutDir);

    const config = await createExtensionViteConfig({
      mode,
      command: "build",
      target,
      outDir: targetOutDir,
      envDir: options.envDir,
      emptyOutDir: false,
      isLocalDevRuntime: true,
      isExtensionDevWatch: true,
      skipStaticSync: false,
      skipPublish: options.skipPublish,
      inMemoryReactCache: true,
      minify: false,
      loadLocalBackendEnvironment: options.loadLocalBackendEnvironment,
    });
    const inlineConfig: InlineConfig = {
      ...config,
      configFile: false,
      mode,
      logLevel: verbose ? "info" : "warn",
      build: {
        ...config.build,
        watch: {},
      },
    };

    const result = await build(inlineConfig);
    if (!isExtensionWatcher(result)) {
      throw new Error(
        `Expected Vite watch build for "${target}" to return a watcher.`,
      );
    }

    if (isClosed) {
      await result.close();
      return;
    }

    watchers.push(result);

    await new Promise<void>((resolveInitial) => {
      let settledInitial = false;
      const finishInitial = () => {
        if (!settledInitial) {
          settledInitial = true;
          resolveInitial();
        }
      };

      result.on("event", (event) => {
        if (event.code === "BUNDLE_END") {
          const durationLabel =
            typeof event.duration === "number"
              ? ` in ${(event.duration / 1000).toFixed(2)}s`
              : "";
          process.stderr.write(
            `[${formatLogTime()}] [ext:watch:${target}] built${durationLabel}\n`,
          );
          if (event.result?.close) {
            void Promise.resolve(event.result.close()).catch(() => {});
          }
          return;
        }
        if (event.code === "END") {
          finishInitial();
          return;
        }
        if (event.code === "ERROR") {
          console.error(
            `[${formatLogTime()}] [ext:watch:${target}] build failed:`,
            event.error,
          );
          finishInitial();
        }
      });
    });
  };

  const nonUiTargets = targets.filter(
    (target) =>
      !getTargetPluginCapabilities({ target, command: "build" }).needsReact,
  );
  const uiTargets = targets.filter(
    (target) =>
      getTargetPluginCapabilities({ target, command: "build" }).needsReact,
  );

  // Start fast non-UI watchers first, then initialize UI watchers one at a
  // time so the first warms the shared React Compiler cache and initial boot
  // avoids overlapping peak V8/Babel memory across multiple large UI graphs.
  await runWithConcurrency(
    nonUiTargets,
    initialConcurrency,
    startTargetWatcher,
  );
  await runWithConcurrency(uiTargets, 1, startTargetWatcher);

  return {
    targets,
    close: async () => {
      if (isClosed) {
        return;
      }
      isClosed = true;
      await Promise.allSettled(watchers.map((watcher) => watcher.close()));
    },
  };
}
