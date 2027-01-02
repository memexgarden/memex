import path from "node:path";
import { build } from "esbuild";

export const CLIENT = path.resolve(import.meta.dirname, "../../../..");

/** What the modules of an entry import, as the bundler sees it. */
export async function readModuleGraph(entry: string) {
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
        name: "no-assets",
        setup({ onResolve }) {
          onResolve(
            { filter: /^virtual:|\?|\.(css|md|png|svg|woff2)$/ },
            ({ path: source }) => ({ external: true, path: source }),
          );
        },
      },
    ],
    splitting: true,
    write: false,
  });
  const readImports = (file: string, isLazy: boolean) =>
    metafile.inputs[file].imports.filter(
      ({ kind }) => kind === (isLazy ? "dynamic-import" : "import-statement"),
    );
  return {
    /** The files that a module loads later, by itself. */
    readLazyImports: (file: string): string[] =>
      readImports(path.relative(CLIENT, file), true).map((each) => each.path),
    /** The files and packages that load with a module. */
    readStaticImports(file: string): Set<string> {
      const files = new Set<string>();
      const waiting = [path.relative(CLIENT, path.resolve(CLIENT, file))];
      for (const next of waiting) {
        if (files.has(next)) continue;
        files.add(next);
        for (const each of readImports(next, false)) {
          if (each.external) files.add(each.path);
          else waiting.push(each.path);
        }
      }
      return files;
    },
  };
}
