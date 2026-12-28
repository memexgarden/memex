import { access, mkdir, mkdtemp, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join, resolve } from "path";
import process from "node:process";
import { build, runnerImport, type Plugin, type PluginOption } from "vite";
import { describe, expect, it } from "vitest";
import { clientDir } from "../paths";
import { createLucideDirectImportsPlugin } from "../plugins/lucide-direct-imports";
import { getTargetPluginCapabilities } from "../preset";
import { stopStaleExtensionDevWatchers } from "../../touchpoints/extension/scripts/extension-dev-build-output.mjs";
import { createExtensionViteConfig } from "../../touchpoints/extension/vite.config";
import {
  orderExtensionTargets,
  parsePositiveInt,
  runWithConcurrency,
  watchExtensionTargets,
} from "./orchestrator";

async function collectPlugins(
  plugins: PluginOption[] | undefined,
): Promise<Plugin[]> {
  const collected: Plugin[] = [];
  const visit = async (option: PluginOption) => {
    const resolved = await option;
    if (!resolved || typeof resolved === "boolean") {
      return;
    }
    if (Array.isArray(resolved)) {
      for (const nested of resolved) {
        await visit(nested);
      }
      return;
    }
    if (typeof resolved === "object" && "name" in resolved && resolved.name) {
      collected.push(resolved);
    }
  };
  for (const plugin of plugins ?? []) {
    await visit(plugin);
  }
  return collected;
}

describe("extension build plugin gating", () => {
  it.each(["twitter-main-world", "background", "offscreen-latex"])(
    "skips Tailwind, CSS, and React/Babel plugins for pure non-UI target %s",
    async (target) => {
      expect(getTargetPluginCapabilities({ target, command: "build" })).toEqual(
        {
          chunkUtilitiesMode: "none",
          needsTailwind: false,
          needsReact: false,
        },
      );

      const config = await createExtensionViteConfig({
        mode: "production",
        command: "build",
        target,
        skipStaticSync: true,
      });
      const names = (await collectPlugins(config.plugins)).map((p) => p.name);

      expect(names.some((name) => name.includes("tailwindcss"))).toBe(false);
      expect(names.some((name) => name.includes("react"))).toBe(false);
      expect(names.some((name) => name.includes("babel"))).toBe(false);
      expect(names).not.toContain("memex-chunk-utilities");
      expect(names).toContain("escape-extension-non-ascii-js");
      expect(names).toContain("background-logic-bundles");
    },
  );

  it("keeps Tailwind/theme-tokens CSS support without React/Babel for content-script", async () => {
    expect(
      getTargetPluginCapabilities({
        target: "content-script",
        command: "build",
      }),
    ).toEqual({
      chunkUtilitiesMode: "none",
      needsTailwind: true,
      needsReact: false,
    });

    const config = await createExtensionViteConfig({
      mode: "production",
      command: "build",
      target: "content-script",
      skipStaticSync: true,
    });
    const names = (await collectPlugins(config.plugins)).map((p) => p.name);

    expect(names.some((name) => name.includes("tailwindcss"))).toBe(true);
    expect(names).toContain("memex-theme-tokens");
    expect(names.some((name) => name.includes("react"))).toBe(false);
    expect(names.some((name) => name.includes("babel"))).toBe(false);
    expect(names).toContain("forbid-database-sdk-in-thin-runtime");
  });

  it.each([
    "content-script-ui",
    "options",
    "content-script-dev-shell",
    "content-script-ui-dev",
  ])(
    "keeps Tailwind, React/Babel, and build-active Lucide direct imports for UI target %s",
    async (target) => {
      const capabilities = getTargetPluginCapabilities({
        target,
        command: "build",
      });
      expect(capabilities.needsTailwind).toBe(true);
      expect(capabilities.needsReact).toBe(true);

      const config = await createExtensionViteConfig({
        mode: "production",
        command: "build",
        target,
        skipStaticSync: true,
      });
      const lucidePlugin = (await collectPlugins(config.plugins)).find(
        (plugin) => plugin.name === "memex-lucide-direct-imports",
      );
      expect(lucidePlugin).toBeDefined();
      expect(lucidePlugin?.apply).not.toBe("serve");
    },
  );

  it("rewrites named lucide-react barrel imports to direct icon modules during vite build", async () => {
    const virtualEntryId = join(clientDir, "__lucide-build-test-entry__.ts");
    const loadedModuleIds: string[] = [];
    await build({
      configFile: false,
      root: clientDir,
      logLevel: "silent",
      plugins: [
        {
          name: "virtual-lucide-test-entry",
          enforce: "pre",
          resolveId(id) {
            return id === virtualEntryId ? virtualEntryId : null;
          },
          load(id) {
            if (id === virtualEntryId) {
              return 'import { Search, Loader2Icon } from "lucide-react";\nexport const icons = [Search, Loader2Icon];\n';
            }
            return null;
          },
        },
        createLucideDirectImportsPlugin(),
        {
          name: "record-loaded-lucide-modules",
          moduleParsed(info) {
            loadedModuleIds.push(info.id.replace(/\\/g, "/"));
          },
        },
      ],
      build: {
        write: false,
        minify: false,
        rollupOptions: {
          input: virtualEntryId,
          preserveEntrySignatures: "exports-only",
          external: ["react", "react/jsx-runtime"],
        },
      },
    });

    expect(
      loadedModuleIds.some((id) =>
        id.endsWith("/lucide-react/dist/esm/icons/search.mjs"),
      ),
    ).toBe(true);
    expect(
      loadedModuleIds.some((id) =>
        id.endsWith("/lucide-react/dist/esm/icons/loader-circle.mjs"),
      ),
    ).toBe(true);
    expect(
      loadedModuleIds.some((id) =>
        id.endsWith("/lucide-react/dist/esm/lucide-react.mjs"),
      ),
    ).toBe(false);
  });
});

describe("extension build orchestrator helpers", () => {
  it("orders non-UI targets before UI targets in production execution order", () => {
    const ordered = orderExtensionTargets([
      "twitter-main-world",
      "options",
      "background",
      "content-script-ui",
    ]);
    expect(ordered).toEqual([
      "background",
      "twitter-main-world",
      "content-script-ui",
      "options",
    ]);
  });

  it("parses positive integers and falls back on invalid values", () => {
    expect(parsePositiveInt("4", 3)).toBe(4);
    expect(parsePositiveInt("0", 3)).toBe(3);
    expect(parsePositiveInt("-2", 3)).toBe(3);
    expect(parsePositiveInt("abc", 3)).toBe(3);
    expect(parsePositiveInt(undefined, 3)).toBe(3);
  });

  it("enforces bounded concurrency and stops starting new work on failure", async () => {
    let active = 0;
    let peak = 0;
    await runWithConcurrency([1, 2, 3, 4, 5], 2, async () => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolveWait) => setTimeout(resolveWait, 10));
      active -= 1;
    });
    expect(peak).toBe(2);

    const started: number[] = [];
    await expect(
      runWithConcurrency([1, 2, 3, 4], 1, async (item) => {
        started.push(item);
        if (item === 2) {
          throw new Error("boom");
        }
      }),
    ).rejects.toThrow("boom");
    expect(started).toEqual([1, 2]);
  });

  it("keeps NODE_ENV in development when watchExtensionTargets runs with mode=production", async () => {
    const previousNodeEnv = process.env.NODE_ENV;
    const tempOutDir = await mkdtemp(join(tmpdir(), "memex-ext-watch-test-"));
    let handle: Awaited<ReturnType<typeof watchExtensionTargets>> | null = null;
    try {
      delete process.env.NODE_ENV;
      handle = await watchExtensionTargets({
        mode: "production",
        targets: ["twitter-main-world"],
        outDirRoot: tempOutDir,
        skipPublish: true,
      });
      expect(process.env.NODE_ENV).toBe("development");
      await expect(
        access(join(tempOutDir, "twitter-main-world", "twitter-main-world.js")),
      ).resolves.toBeUndefined();
    } finally {
      if (previousNodeEnv !== undefined) {
        process.env.NODE_ENV = previousNodeEnv;
      } else {
        delete process.env.NODE_ENV;
      }
      try {
        await handle?.close();
      } finally {
        await rm(tempOutDir, { recursive: true, force: true });
      }
    }
  });

  it("resolves local backend publishable key via callback into build config after runnerImport closes its runner", async () => {
    const previousPublishableKey = process.env.VITE_MEMEX_PUBLISHABLE_KEY;
    const tempDir = await mkdtemp(join(tmpdir(), "memex-ext-key-test-"));
    const emptyEnvDir = join(tempDir, "env");
    const tempOutDir = join(tempDir, "out");
    const sentinelKey = "test-callback-publishable-key-sentinel";
    let callbackCalls = 0;
    const loadLocalBackendEnvironment = async () => {
      callbackCalls += 1;
      return {
        VITE_MEMEX_PUBLISHABLE_KEY: sentinelKey,
      };
    };

    try {
      await mkdir(emptyEnvDir, { recursive: true });
      delete process.env.VITE_MEMEX_PUBLISHABLE_KEY;

      const { module: viteConfigModule } = await runnerImport<{
        createExtensionViteConfig: typeof createExtensionViteConfig;
      }>(resolve(clientDir, "touchpoints/extension/vite.config.ts"), {
        configFile: false,
        root: clientDir,
        mode: "development",
        logLevel: "error",
      });

      const resolvedConfig = await viteConfigModule.createExtensionViteConfig({
        mode: "development",
        command: "build",
        target: "twitter-main-world",
        outDir: join(tempOutDir, "config-check"),
        envDir: emptyEnvDir,
        skipStaticSync: true,
        skipPublish: true,
        loadLocalBackendEnvironment,
      });

      expect(callbackCalls).toBe(1);
      expect(
        resolvedConfig.define?.["import.meta.env.VITE_MEMEX_PUBLISHABLE_KEY"],
      ).toBe(JSON.stringify(sentinelKey));

      const { module: orchestrator } = await runnerImport<{
        watchExtensionTargets: typeof watchExtensionTargets;
      }>(resolve(clientDir, "build-config/extension/orchestrator.ts"), {
        configFile: false,
        root: clientDir,
        mode: "development",
        logLevel: "error",
      });

      const handle = await orchestrator.watchExtensionTargets({
        mode: "development",
        targets: ["twitter-main-world"],
        outDirRoot: tempOutDir,
        envDir: emptyEnvDir,
        skipPublish: true,
        loadLocalBackendEnvironment,
      });
      await handle.close();
      expect(callbackCalls).toBe(2);
      await expect(
        access(join(tempOutDir, "twitter-main-world", "twitter-main-world.js")),
      ).resolves.toBeUndefined();
    } finally {
      if (previousPublishableKey !== undefined) {
        process.env.VITE_MEMEX_PUBLISHABLE_KEY = previousPublishableKey;
      } else {
        delete process.env.VITE_MEMEX_PUBLISHABLE_KEY;
      }
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("removes stale options assets when options is omitted from dev targets and preserves them when included", async () => {
    const tempRoot = await mkdtemp(join(tmpdir(), "memex-ext-stale-options-"));
    const appDir = join(tempRoot, "client");
    const devOutDir = join(tempRoot, "dist/client/extension-dev");
    const optionsJs = join(devOutDir, "options.js");
    const optionsCss = join(devOutDir, "options.css");
    const backgroundJs = join(devOutDir, "background.js");

    try {
      await mkdir(appDir, { recursive: true });
      await mkdir(devOutDir, { recursive: true });
      await writeFile(optionsJs, "// stale options js");
      await writeFile(optionsCss, "/* stale options css */");
      await writeFile(backgroundJs, "// background js");

      await stopStaleExtensionDevWatchers({
        appDir,
        rootDir: tempRoot,
        lockScope: "test-omit-options",
        logPrefix: "test",
        targets: ["background"],
      });

      await expect(access(optionsJs)).rejects.toThrow();
      await expect(access(optionsCss)).rejects.toThrow();
      await expect(access(backgroundJs)).resolves.toBeUndefined();

      await writeFile(optionsJs, "// active options js");
      await writeFile(optionsCss, "/* active options css */");

      await stopStaleExtensionDevWatchers({
        appDir,
        rootDir: tempRoot,
        lockScope: "test-include-options",
        logPrefix: "test",
        targets: ["background", "options"],
      });

      await expect(access(optionsJs)).resolves.toBeUndefined();
      await expect(access(optionsCss)).resolves.toBeUndefined();
      await expect(access(backgroundJs)).resolves.toBeUndefined();
    } finally {
      await rm(tempRoot, { recursive: true, force: true });
    }
  });
});
