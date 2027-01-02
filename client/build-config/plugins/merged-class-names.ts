import { resolve } from "path";
import type { Plugin } from "vite";
import { clientDir } from "../paths";
import type { KnownClassNames } from "../resting-class-names/known-class-merge";
import { readClassConflicts } from "../resting-class-names/read-class-conflicts";
import { scanRestingCode } from "../resting-class-names/scan-resting-code";

const CLASS_NAMES_MODULE = resolve(
  clientDir,
  "src/features/core/ui/coss/lib/utils.ts",
);
const KNOWN_MERGE_MODULE = resolve(
  clientDir,
  "build-config/resting-class-names/known-class-merge.ts",
);
const MERGE_CALL = "twMerge(clsx(inputs))";

/** `cn` that needs `tailwind-merge` only for a class name outside the list. */
export function addMergedClassNames(
  code: string,
  known: KnownClassNames,
): string {
  if (!code.includes(MERGE_CALL)) {
    throw new Error(`${CLASS_NAMES_MODULE} has no ${MERGE_CALL}`);
  }
  return `import { createKnownClassMerge } from ${JSON.stringify(KNOWN_MERGE_MODULE)};
${code.replace(MERGE_CALL, "mergeClassNames(clsx(inputs))")}
const mergeClassNames = createKnownClassMerge(${JSON.stringify(known)}, twMerge);
`;
}

/**
 * Puts what `tailwind-merge` knows about the class names of the parts at rest
 * into the build. The tables that it makes at its first call would add about
 * 0.4 MB to every tab with a Memex button.
 *
 * It keeps no cache on disk: a scan takes about half a second, and so it can
 * never use the class names of older code.
 */
export function createMergedClassNamesPlugin(): Plugin {
  let known: Promise<KnownClassNames> | null = null;
  const readKnown = async () =>
    readClassConflicts((await scanRestingCode()).classNames);
  return {
    name: "memex-merged-class-names",
    enforce: "pre",
    apply: "build",
    buildStart() {
      known = readKnown();
      // Observe early rejections until transform awaits the original promise.
      void known.catch(() => {});
    },
    async transform(code, id) {
      if (id !== CLASS_NAMES_MODULE) return null;
      known ??= readKnown();
      return { code: addMergedClassNames(code, await known), map: null };
    },
  };
}
