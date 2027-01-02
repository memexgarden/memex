// Finds what the code of a hosted job names: its runtime imports, and each
// string with the path of a file or a folder, such as a fixture or the program
// of a child process. `job-inputs.ts` uses it to put a file back into a key.
import path from "node:path";
import { extractRuntimeSpecifiers } from "../check-app-test-inputs.ts";

const CODE = /\.(?:[cm]?[jt]sx?|sh)$/;
const MOBILE = "client/touchpoints/mobile/";
// A suite runs in the folder of its workspace, or in the repository.
const WORKSPACES = [
  MOBILE,
  "server/services/railway/provider-runtime/",
  "client/",
  "server/",
  "common/",
];
const EXTENSIONS = [".ts", ".tsx", ".mts", ".mjs", ".js", ".jsx", ".json"];

/** Resolves the aliases that the Vitest configurations of the suites have. */
function expandAlias(specifier: string, from: string): string | undefined {
  if (specifier === "memex-sdk") return "client/touchpoints/sdk/index.ts";
  let home = "client/src/";
  if (from.startsWith(MOBILE)) home = `${MOBILE}src/`;
  else if (from.startsWith("server/")) home = "server/src/";
  for (const [prefix, target] of [
    ["@/functions/", "server/src/functions/"],
    ["@/", "client/src/"],
    ["@app/common/", "common/src/"],
    ["~common/", "server/src/common/"],
    ["~/", home],
  ] as const) {
    if (specifier.startsWith(prefix)) {
      return target + specifier.slice(prefix.length);
    }
  }
  return undefined;
}

/** The path in a string. `${root}/a/b` gives `a/b`, and `a/b/${name}` `a/b`. */
function pathIn(text: string): string {
  const start = text.replace(/^(?:\$\{[^}]*\}|\$\w+)\/?/, "");
  const variable = start.search(/\$[{\w]/);
  if (variable === -1) return start;
  return start.slice(0, Math.max(0, start.lastIndexOf("/", variable)));
}

export function createReferenceReader(
  tracked: readonly string[],
  read: (file: string) => string,
) {
  const known = new Set(tracked);
  for (const file of tracked) {
    let folder = path.posix.dirname(file);
    while (folder !== "." && !known.has(folder)) {
      known.add(folder);
      folder = path.posix.dirname(folder);
    }
  }
  const findModule = (base: string) => {
    const stem = base.replace(/\.(?:[cm]?js|jsx)$/, "");
    const names = EXTENSIONS.flatMap((end) => [
      stem + end,
      `${stem}/index${end}`,
    ]);
    return [base, ...names].find(
      (name) => known.has(name) && path.posix.extname(name) !== "",
    );
  };
  const results = new Map<string, string[]>();

  /** The tracked files and folders that one source file names. */
  return function referencesOf(from: string): string[] {
    const earlier = results.get(from);
    if (earlier) return earlier;
    const found = new Set<string>();
    if (CODE.test(from)) {
      const source = read(from);
      const directory = path.posix.dirname(from);
      const bases = [
        directory,
        "",
        ...WORKSPACES.filter((workspace) => from.startsWith(workspace)),
      ];
      const addModule = (specifier: string) => {
        const base = specifier.startsWith(".")
          ? path.posix.join(directory, specifier)
          : expandAlias(specifier, from);
        const module = base && findModule(base);
        if (module) found.add(module);
      };
      const names = new Set(extractRuntimeSpecifiers(source));
      // An import of only types loads nothing.
      const code = source.replace(
        /^\s*(?:import|export) type\b[^;]*?from\s*["'][^"']+["'];?/gm,
        "",
      );
      const texts = [
        ...[...code.matchAll(/(["'`])([^"'`\s]+)\1/g)].map(
          (match) => match[2]!,
        ),
        // `path.join(root, "client", "src")` names `client/src`.
        ...[...code.matchAll(/["'][^"'\s]+["'](?:,\s*["'][^"'\s]+["'])+/g)].map(
          ([list]) => list.slice(1, -1).replace(/["'],\s*["']/g, "/"),
        ),
      ];
      for (const text of texts) {
        const name = pathIn(text);
        if (!name.includes("/")) continue;
        names.add(name);
      }
      // Vite strips queries and fragments, but a literal path can contain either.
      for (const name of names) {
        names.add(name.replace(/[?#].*$/, ""));
      }
      for (const name of names) {
        addModule(name);
        if (!name.includes("/")) continue;
        for (const base of bases) {
          const target = path.posix.join(base, name).replace(/\/$/, "");
          if (known.has(target)) found.add(target);
        }
      }
    }
    const result = [...found];
    results.set(from, result);
    return result;
  };
}
