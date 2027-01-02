import { Scanner } from "@tailwindcss/oxide";
import { extname, posix } from "path";
import type { Plugin } from "vite";
import { UI_CHUNK_SHEETS_KEY } from "../../src/features/ui-theme/utils/chunk-sheets";
import { clientDir, repoRoot } from "../paths";
import {
  type BundleChunk,
  planDocumentCandidates,
  planShadowRootCandidates,
} from "./chunk-candidates";
import { ShadowRootRules } from "./shadow-root-rules";
import { TAILWIND_UTILITY_LAYER_DECLARATION } from "./tailwind-responsive-layers";
import { UtilitySheets } from "./utility-sheets";

/**
 * Ships Tailwind utilities per output chunk instead of in one stylesheet.
 *
 * The foundation sheet (`theme.css`: tokens, reset, fonts, `@property`) carries
 * no scanned utilities. Every chunk gets a sheet with the utilities of exactly
 * the source files in that chunk, so a screen or lazy chunk brings what it can
 * render and nothing else. The sheets compose because
 * `tailwind-responsive-layers.ts` splits utilities into cascade layers that
 * `theme.css` declares in order.
 *
 * - `document`: the sheet is a CSS asset registered in the chunk's
 *   `viteMetadata.importedCss`, so HTML entries link it, dynamic imports
 *   preload it and the manifest lists it in `css`.
 * - `shadow-root`: UI renders in shadow roots on a host page, where no
 *   stylesheet link reaches it. The chunk hands its rules, in the form for
 *   shadow roots, to `ui-theme/utils/ui-style-store.ts`. Each rule has its
 *   place in the one sheet of the build, so the page holds it once and in the
 *   order of Tailwind, whatever chunk loads first.
 * - `none`: the build renders no Tailwind UI.
 *
 * `vite serve` has no chunks: one sheet of every source file is appended to
 * each foundation stylesheet the dev server compiles.
 */
export type ChunkUtilitiesMode = "document" | "shadow-root" | "none";

const SHADOW_ROOT_STYLES_MODULE =
  "/src/features/ui-theme/utils/shadow-root-styles.ts";
/** Its styles are links, which only the `document` builds have. */
const DOCUMENT_STYLES_FUNCTION = "attachUiStylesToDocument";
const SCANNABLE_EXTENSIONS = new Set(["ts", "tsx", "js", "jsx", "mjs", "html"]);
const CSS_MODULE_ID = /\.css(?:\?|$)|&lang\.css/;
const SHADOW_ROOT_INLINE_CSS_ID =
  /\.css\?(?=.*\binline\b)(?=.*\bmemex-shadow-root\b)/;

const DEV_SCAN_SOURCES = [
  { base: clientDir, pattern: "src", negated: false },
  { base: clientDir, pattern: "touchpoints", negated: false },
  { base: repoRoot, pattern: "common/src", negated: false },
  // The Expo app and the agent plugins ship no web CSS.
  { base: clientDir, pattern: "touchpoints/mobile", negated: true },
  { base: clientDir, pattern: "touchpoints/agent-plugins", negated: true },
];

function getChunkSourceFiles(chunk: {
  moduleIds: string[];
  facadeModuleId?: string | null;
}) {
  const files = new Set<string>();
  for (const id of [...chunk.moduleIds, chunk.facadeModuleId]) {
    if (!id || id.startsWith("\0")) {
      continue;
    }
    const file = id.split("?")[0];
    if (
      file.includes("/node_modules/") ||
      !SCANNABLE_EXTENSIONS.has(extname(file).slice(1))
    ) {
      continue;
    }
    files.add(file);
  }
  return [...files];
}

/** Runs in the chunk: hands the sheet to `ui-theme/utils/ui-style-store.ts`. */
function createRegistrationCode(sheet: string) {
  return `;(function(s){var g=globalThis,k=Symbol.for(${JSON.stringify(UI_CHUNK_SHEETS_KEY)});(g[k]||(g[k]=[])).push(s)})(${sheet});`;
}

interface BuildPlan {
  candidates: Map<string, Set<string>>;
  /** Only for shadow roots. */
  rules?: ReturnType<ShadowRootRules["read"]>;
}

function createBuildPlugin({
  mode,
  minify,
}: {
  mode: Exclude<ChunkUtilitiesMode, "none">;
  minify: boolean;
}): Plugin {
  const sheets = new UtilitySheets();
  let hasShadowRootStyles = false;
  // Stylesheets that `ui-theme/utils/shadow-root-styles.ts` inlines into roots.
  const shadowRootInlinedCss = new Set<string>();
  // Document stylesheets of a shadow-root build, which no page links.
  const unlinkedDocumentCss = new Set<string>();
  let plan: Promise<BuildPlan> | null = null;
  const shadowRootRules = new ShadowRootRules();

  const createPlan = async (
    chunks: Record<string, BundleChunk>,
  ): Promise<BuildPlan> => {
    const getOwnCandidates = (chunk: BundleChunk) =>
      new Set(
        getChunkSourceFiles(chunk).flatMap((file) =>
          sheets.getFileCandidates(file),
        ),
      );
    if (mode === "document") {
      return { candidates: planDocumentCandidates(chunks, getOwnCandidates) };
    }
    const candidates = planShadowRootCandidates(chunks, getOwnCandidates);
    const wholeSheet = await sheets.buildSheet(
      new Set([...candidates.values()].flatMap((names) => [...names])),
      "raw",
    );
    return { candidates, rules: shadowRootRules.read(wholeSheet) };
  };

  return {
    name: "memex-chunk-utilities",
    apply: "build",
    // After `vite:css-post`, so the sheet follows the chunk's own CSS in
    // `importedCss`.
    enforce: "post",
    buildEnd() {
      const moduleIds = [...this.getModuleIds()];
      hasShadowRootStyles = moduleIds.some((id) =>
        id.endsWith(SHADOW_ROOT_STYLES_MODULE),
      );
      const documentStylesUser =
        mode === "shadow-root" &&
        moduleIds.find(
          (id) =>
            !id.endsWith(SHADOW_ROOT_STYLES_MODULE) &&
            this.getModuleInfo(id)?.code?.includes(DOCUMENT_STYLES_FUNCTION),
        );
      if (documentStylesUser) {
        this.error(
          `${documentStylesUser} uses ${DOCUMENT_STYLES_FUNCTION}, but a shadow-root build has its utilities only in the form for shadow roots.`,
        );
      }
      shadowRootInlinedCss.clear();
      for (const id of moduleIds) {
        if (SHADOW_ROOT_INLINE_CSS_ID.test(id)) {
          shadowRootInlinedCss.add(id.split("?")[0]);
        }
      }
    },
    renderStart() {
      plan = null;
      unlinkedDocumentCss.clear();
    },
    async renderChunk(code, chunk, outputOptions, meta) {
      // Nothing applies a registered sheet without this module.
      if (mode === "shadow-root" && !hasShadowRootStyles) {
        return null;
      }
      if (mode === "shadow-root") {
        // A plain `import './x.css'` styles the web app's document.
        // Here the UI renders in shadow roots on a host page, so the
        // stylesheet has to reach them through `?inline&memex-shadow-root`
        // in `ui-theme/utils/shadow-root-styles.ts`. Its document file is
        // dropped: preloading it would put an extension URL that is
        // not web-accessible into the host page, which fails the
        // dynamic import.
        for (const id of chunk.moduleIds) {
          const file = id.split("?")[0];
          if (
            id === file &&
            CSS_MODULE_ID.test(id) &&
            !shadowRootInlinedCss.has(file)
          ) {
            this.error(
              `${file} is imported as a document stylesheet in a shadow-root build; also import it with ?inline&memex-shadow-root in ui-theme/utils/shadow-root-styles.ts.`,
            );
          }
        }
        for (const fileName of chunk.viteMetadata!.importedCss) {
          unlinkedDocumentCss.add(fileName);
        }
        chunk.viteMetadata!.importedCss.clear();
      }
      // The sheet is made here, before the chunk hashes are final, so a
      // changed sheet name changes the hash of the chunk it belongs to
      // and of every chunk that imports that chunk. `meta.chunks` is the
      // whole rendered graph.
      plan ??= createPlan(
        meta.chunks as unknown as Record<string, BundleChunk>,
      );
      const { candidates: planned, rules } = await plan;
      const candidates = planned.get(chunk.fileName);
      if (!candidates) {
        this.error(
          `${chunk.fileName} is missing from the rendered chunk graph.`,
        );
      }

      if (rules) {
        const sheet = rules.pick(await sheets.buildSheet(candidates, "raw"));
        return sheet
          ? {
              code: `${code}\n${createRegistrationCode(JSON.stringify(sheet))}\n`,
              map: null,
            }
          : null;
      }

      const sheet = await sheets.buildSheet(
        candidates,
        minify ? "minified" : "optimized",
      );
      if (!sheet) {
        return null;
      }

      // Vite inlines the CSS of a script bundle into the script, because
      // its page has no link for a stylesheet file; so does this.
      if (outputOptions.format === "iife") {
        return {
          code: `${code}\n;(function(){var s=document.createElement('style');s.textContent=${JSON.stringify(sheet)};document.head.appendChild(s)})();\n`,
          map: null,
        };
      }

      const referenceId = this.emitFile({
        type: "asset",
        name: `${chunk.name}.utilities.css`,
        source: sheet,
      });
      const fileName = this.getFileName(referenceId);
      chunk.viteMetadata!.importedCss.add(fileName);
      // Documents that the bundle styles itself (an iframe, a shadow
      // root) link the sheet from the registry. A chunk finds its sheet
      // next to it, whatever the base URL is.
      if (hasShadowRootStyles && outputOptions.format === "es") {
        const href = posix.relative(posix.dirname(chunk.fileName), fileName);
        return {
          code: `${code}\n${createRegistrationCode(
            `{href:new URL(${JSON.stringify(href)},import.meta.url).href}`,
          )}\n`,
          map: null,
        };
      }
      return null;
    },
    generateBundle(_options, bundle) {
      for (const fileName of unlinkedDocumentCss) {
        delete bundle[fileName];
      }
    },
  };
}

/**
 * The dev server's one sheet: every source file of `client/src`,
 * `client/touchpoints` (not mobile) and `common/src`, appended to each
 * foundation stylesheet. Files that Vite watches for the foundation module
 * make the sheet update through the same CSS hot update Tailwind uses.
 */
function createDevPlugin(): Plugin {
  const sheets = new UtilitySheets();
  const candidates = new Set<string>();
  let scanner: Scanner | null = null;

  return {
    name: "memex-dev-utilities",
    apply: "serve",
    // Registered after Tailwind and the responsive layers, so this sees
    // the compiled foundation.
    enforce: "pre",
    async transform(code, id) {
      if (
        !CSS_MODULE_ID.test(id) ||
        !code.includes(TAILWIND_UTILITY_LAYER_DECLARATION)
      ) {
        return null;
      }
      scanner ??= new Scanner({ sources: DEV_SCAN_SOURCES });
      for (const candidate of scanner.scan()) {
        candidates.add(candidate);
      }
      for (const file of scanner.files) {
        this.addWatchFile(file);
      }
      for (const glob of scanner.globs) {
        if (glob.pattern[0] !== "!") {
          this.addWatchFile(
            posix.join(glob.base.replace(/\\/g, "/"), glob.pattern),
          );
        }
      }
      const sheet = await sheets.buildSheet(candidates, "raw");
      return { code: `${code}\n${sheet}`, map: null };
    },
  };
}

export function createChunkUtilitiesPlugins({
  mode,
  minify,
}: {
  mode: ChunkUtilitiesMode;
  minify: boolean;
}): Plugin[] {
  if (mode === "none") {
    return [];
  }
  return [createBuildPlugin({ mode, minify }), createDevPlugin()];
}
