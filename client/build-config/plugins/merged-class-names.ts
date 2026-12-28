import { resolve } from "path";
import { type Plugin, runnerImport } from "vite";
import { createAliases } from "../aliases";
import { clientDir } from "../paths";

const CLASS_NAMES_MODULE = resolve(
  clientDir,
  "src/features/core/ui/coss/lib/utils.ts",
);
const TOOLBAR_DIR = resolve(clientDir, "build-config/selection-toolbar");
const MERGE_CALL = "twMerge(clsx(inputs))";

/** What `tailwind-merge` makes of the class names of the selection toolbar. */
export async function readToolbarClassNames(): Promise<Record<string, string>> {
  const { module } = await runnerImport<
    typeof import("../selection-toolbar/render-toolbars")
  >(resolve(TOOLBAR_DIR, "render-toolbars.tsx"), {
    configFile: false,
    root: clientDir,
    logLevel: "error",
    resolve: {
      alias: [
        {
          find: "@/features/core/ui/coss/lib/utils",
          replacement: resolve(TOOLBAR_DIR, "recording-class-names.ts"),
        },
        ...createAliases({ isExtensionBuild: true }),
      ],
    },
  });
  return module.readMergedClassNames();
}

/** `cn` that takes known class names from the list. */
export function addMergedClassNames(
  code: string,
  merged: Record<string, string>,
): string {
  if (!code.includes(MERGE_CALL)) {
    throw new Error(`${CLASS_NAMES_MODULE} has no ${MERGE_CALL}`);
  }
  return `${code.replace(MERGE_CALL, "mergeClassNames(clsx(inputs))")}
const MERGED_CLASS_NAMES: Record<string, string> = ${JSON.stringify(merged)};
const mergeClassNames = (names: string) => MERGED_CLASS_NAMES[names] ?? twMerge(names);
`;
}

/**
 * Puts the merged class names of the selection toolbar into the build. The
 * tables that `tailwind-merge` makes at its first call would add about 0.4 MB
 * to every tab where somebody presses on text.
 */
export function createMergedClassNamesPlugin(): Plugin {
  let names: Promise<Record<string, string>> | null = null;
  return {
    name: "memex-merged-class-names",
    enforce: "pre",
    apply: "build",
    buildStart() {
      names = null;
    },
    async transform(code, id) {
      if (id !== CLASS_NAMES_MODULE) return null;
      names ??= readToolbarClassNames();
      return { code: addMergedClassNames(code, await names), map: null };
    },
  };
}
