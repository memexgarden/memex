import { existsSync } from "node:fs";
import path from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";

const CLIENT = path.resolve(import.meta.dirname, "../../../../..");
const BAR = path.join(import.meta.dirname, "index.tsx");

/** What the bar loads when the person uses it, or only on phones. */
const LATE_CODE = [
  "src/features/core/ui/components/responsive-menu/index.tsx",
  "src/features/core/ui/components/responsive-menu/surface.tsx",
  "src/features/core/ui/coss/drawer.tsx",
  "src/features/core/ui/coss/menu.tsx",
  "src/features/core/ui/coss/popover.tsx",
  "src/features/core/ui/coss/scroll-area.tsx",
  "src/features/core/ui/coss/slider.tsx",
  "src/features/in-page-ui/ui/video-range-selector/index.tsx",
  "src/features/in-page-ui/ui/video-range-selector/video-range-selector-logic.ts",
  "src/features/in-page-ui/ui/youtube-injections/youtube-playback-speed-slider.tsx",
  "src/features/in-page-ui/ui/youtube-injections/youtube-toolbar-menu-popup.tsx",
];

/** The tooltips and the closing timeline stay parts of the idle bar. */
const BASE_UI_PARTS = [
  "@base-ui/react/collapsible",
  "@base-ui/react/csp-provider",
  "@base-ui/react/merge-props",
  "@base-ui/react/toolbar",
  "@base-ui/react/tooltip",
  "@base-ui/react/use-render",
];

/** The files and packages that load with `entry`, without what it loads later. */
async function readStaticImports(entry: string): Promise<string[]> {
  const { metafile } = await build({
    absWorkingDir: CLIENT,
    bundle: true,
    entryPoints: [entry],
    format: "esm",
    jsx: "automatic",
    logLevel: "silent",
    metafile: true,
    outdir: "out",
    packages: "external",
    platform: "browser",
    plugins: [
      {
        name: "no-late-code-and-assets",
        setup({ onResolve }) {
          onResolve({ filter: /.*/ }, ({ kind, path: source }) =>
            kind === "dynamic-import" ||
            /^virtual:|\?|\.(css|md|png|svg|woff2)$/.test(source)
              ? { external: true, path: source }
              : undefined,
          );
        },
      },
    ],
    write: false,
  });
  const packages = Object.values(metafile.inputs).flatMap(({ imports }) =>
    imports.flatMap(({ external, kind, path: source }) =>
      external && kind === "import-statement" ? source : [],
    ),
  );
  return [...new Set([...Object.keys(metafile.inputs), ...packages])];
}

it("starts without the code of its menu, its timeline and its phone parts", async () => {
  const files = await readStaticImports(BAR);
  expect(files.length).toBeGreaterThan(100);
  expect(LATE_CODE.filter((file) => files.includes(file))).toEqual([]);
  expect(
    files.filter((file) => file.startsWith("@base-ui/")).toSorted(),
  ).toEqual(BASE_UI_PARTS);
}, 30_000);

it("names files that exist", () => {
  expect(
    LATE_CODE.filter((file) => !existsSync(path.join(CLIENT, file))),
  ).toEqual([]);
});
