import { resolve } from "path";
import { defineConfig, type UserConfig } from "vite";
import {
  CONTENT_SCRIPT_HOT_UI_BUNDLE_FILE,
  CONTENT_SCRIPT_UI_BUNDLE_FILE,
  CONTENT_SCRIPT_UI_CHUNKS_DIR,
} from "../../build-config/constants";
import { resolveBuildContext } from "../../build-config/context";
import {
  createEscapeNonAsciiJavaScriptPlugin,
  runExtensionPostBuild,
} from "../../build-config/extension/post-build";
import { clientDir, repoRoot } from "../../build-config/paths";
import { createBackgroundLogicBundlesPlugin } from "../../build-config/plugins/background-logic-bundles";
import { createForbiddenDatabaseSdkDependencyPlugin } from "../../build-config/plugins/forbid-database-sdk";
import { createMergedClassNamesPlugin } from "../../build-config/plugins/merged-class-names";
import { createClientConfig } from "../../build-config/preset";
import { createEntryChunks } from "./entry-chunks";

export const TARGET_ENTRYPOINTS: Record<string, string> = {
  "content-script": resolve(
    clientDir,
    "touchpoints/extension/content-script.tsx",
  ),
  "content-script-ui": resolve(
    clientDir,
    "touchpoints/extension/content-script-ui.tsx",
  ),
  "content-script-dev-shell": resolve(
    clientDir,
    "touchpoints/extension/content-script-dev.ts",
  ),
  "content-script-ui-dev": resolve(
    clientDir,
    "touchpoints/extension/content-script-ui-dev.tsx",
  ),
  "twitter-main-world": resolve(
    clientDir,
    "touchpoints/extension/twitter-main-world.ts",
  ),
  background: resolve(clientDir, "touchpoints/extension/background.ts"),
  prompt: resolve(clientDir, "touchpoints/extension/prompt.tsx"),
  "offscreen-latex": resolve(
    clientDir,
    "touchpoints/extension/offscreen-latex.ts",
  ),
};

/** The toolbar for selected text, which shares its code with the in-page UI. */
const SELECTION_TOOLBAR_ENTRY = "selection-toolbar";
/** The button that opens a PDF in Memex. Only a page with a PDF loads it. */
const PDF_OPEN_PROMPT_ENTRY = "pdf-open-prompt";
/** The slim React shell for sites with Memex buttons. Upgrades to full UI on use. */
const SITE_SHELL_ENTRY = "site-shell";
/** The buttons of the open site in plain DOM, for a tab that nobody uses yet. */
const SITE_BUTTONS_ENTRY = "site-buttons";

/** What content-script.js loads ahead of the full in-page UI. */
const RESTING_ENTRYPOINTS: Record<string, string> = {
  [SELECTION_TOOLBAR_ENTRY]: resolve(
    clientDir,
    "touchpoints/extension/content-script-toolbar.ts",
  ),
  [PDF_OPEN_PROMPT_ENTRY]: resolve(
    clientDir,
    "touchpoints/extension/content-script-pdf-prompt.tsx",
  ),
  [SITE_SHELL_ENTRY]: resolve(
    clientDir,
    "touchpoints/extension/content-script-site-shell.tsx",
  ),
  [SITE_BUTTONS_ENTRY]: resolve(
    clientDir,
    "touchpoints/extension/content-script-site-buttons.ts",
  ),
};

// All extension targets built in a full production build.
export const EXTENSION_ENTRIES = [
  "content-script",
  "content-script-ui",
  "twitter-main-world",
  "background",
  "prompt",
  "offscreen-latex",
];

export interface ExtensionViteConfigOptions {
  mode: string;
  command: "build" | "serve";
  target?: string;
  outDir?: string;
  envDir?: string;
  emptyOutDir?: boolean;
  isLocalDevRuntime?: boolean;
  isExtensionDevWatch?: boolean;
  skipStaticSync?: boolean;
  skipPublish?: boolean;
  inMemoryReactCache?: boolean;
  minify?: boolean;
  loadLocalBackendEnvironment?: () => Promise<Record<string, string>>;
}

export async function createExtensionViteConfig({
  mode,
  command,
  target: explicitTarget,
  outDir,
  envDir,
  emptyOutDir,
  isLocalDevRuntime,
  isExtensionDevWatch,
  skipStaticSync,
  skipPublish,
  inMemoryReactCache,
  minify,
  loadLocalBackendEnvironment,
}: ExtensionViteConfigOptions): Promise<UserConfig> {
  const ctx = await resolveBuildContext({
    mode,
    command,
    touchpoint: "extension",
    target: explicitTarget,
    outDir,
    envDir,
    isLocalDevRuntime,
    isExtensionDevWatch,
    loadLocalBackendEnvironment,
  });
  const { target, isHotUiDevTarget, isSingleTarget } = ctx;
  // content-script.js is a classic script that loads this ES module, so
  // the module's lazy imports become chunks instead of being inlined.
  const isContentScriptUiTarget = target === "content-script-ui";

  const input: Record<string, string> = {};
  if (target) {
    input[target] = TARGET_ENTRYPOINTS[target];
    if (isContentScriptUiTarget) Object.assign(input, RESTING_ENTRYPOINTS);
  } else {
    for (const entry of EXTENSION_ENTRIES) {
      input[entry] = TARGET_ENTRYPOINTS[entry];
    }
  }

  const entryChunks = createEntryChunks({
    entries: RESTING_ENTRYPOINTS,
    siteButtonsEntry: RESTING_ENTRYPOINTS[SITE_BUTTONS_ENTRY],
  });
  const config = createClientConfig({
    ctx,
    input,
    entryFileNames: {
      "content-script-dev-shell": "content-script.js",
      "content-script-ui-dev": CONTENT_SCRIPT_HOT_UI_BUNDLE_FILE,
      "content-script-ui": CONTENT_SCRIPT_UI_BUNDLE_FILE,
      ...Object.fromEntries(
        Object.keys(RESTING_ENTRYPOINTS).map((name) => [
          name,
          `${CONTENT_SCRIPT_UI_CHUNKS_DIR}/[name].js`,
        ]),
      ),
    },
    format:
      !isHotUiDevTarget && !isContentScriptUiTarget && isSingleTarget
        ? "iife"
        : "es",
    preserveEntrySignatures:
      isHotUiDevTarget || isContentScriptUiTarget ? "exports-only" : undefined,
    emptyOutDir,
    inMemoryReactCache,
    minify,
    pluginsAfterManifest: [
      createForbiddenDatabaseSdkDependencyPlugin({
        rootDir: repoRoot,
        // content-script.js only loads this module, so the module
        // keeps the content script's guard.
        target: isContentScriptUiTarget ? "content-script" : target,
      }),
      createBackgroundLogicBundlesPlugin({ rootDir: repoRoot, target }),
      isContentScriptUiTarget && createMergedClassNamesPlugin(),
      isContentScriptUiTarget && entryChunks.plugin,
    ],
    pluginsAfterSsl: [
      createEscapeNonAsciiJavaScriptPlugin(),
      {
        name: "copy-assets",
        closeBundle: () =>
          runExtensionPostBuild(ctx, { skipStaticSync, skipPublish }),
      },
    ],
  });

  if (isContentScriptUiTarget) {
    const output = config.build?.rollupOptions?.output;
    if (output == null || Array.isArray(output)) {
      throw new Error("Expected a single output for content-script-ui");
    }
    // Leaving the full UI outside the groups lets Rolldown keep helpers
    // shared with lazy site chunks out of `content-script-ui` so site-shell
    // tabs never pull it in.
    output.codeSplitting = { groups: entryChunks.groups };
    // Chunks import each other by relative path, so they resolve against
    // the extension origin, not the host page.
    output.chunkFileNames = `${CONTENT_SCRIPT_UI_CHUNKS_DIR}/[name]-[hash].js`;
    // Preload links would go into the host page's document and resolve
    // against its origin.
    config.build!.modulePreload = false;
  }

  return config;
}

export default defineConfig(({ mode, command }) =>
  createExtensionViteConfig({ mode, command }),
);
