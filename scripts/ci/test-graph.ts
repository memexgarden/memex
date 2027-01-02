// Finds the tests that a changed file can reach. The edges come from the source
// text: imports, and each string that names a file or a folder. An edge too
// many only runs more tests, so each doubt here adds an edge.
import path from "node:path";
import { createReferenceReader } from "./input-references.ts";

type ReadFile = (file: string) => string;

export const TEST_FILE = /\.(?:test|e2e)\.tsx?$/;
const SCRIPT = /\.[cm]?[jt]sx?$/;
const TEXT_WITH_PATHS = /\.(?:css|html|sh)$/;
const DATABASE_POOL = "testing/e2e/pglite/test-server-pool.ts";
const SERVER_CONFIG = "server/vitest.config.ts";

// A module that lists a folder, or that loads a path which it computes.
const LISTS_FILES =
  /\b(?:readdir|readdirSync|opendir|opendirSync|globSync|cpSync)\b|\b(?:glob|cp)\(|import\.meta\.glob/;
const COMPUTED_IMPORT = /\b(?:import|require)\((?![\s"'`)])/;
const OWN_FOLDER = /import\.meta\.(?:dirname|url)|\b__dirname\b/;
// Git answers from all files, or from the history.
const READS_GIT = /\bls-files\b|["'`]git["'`]/;
const GIT_IS_NO_INPUT = new Set([
  // Hosted scenarios leave E2E_EVIDENCE unset. Only screenshot capture reads Git.
  "testing/e2e/evidence.ts",
  // It asks only for the migration order. `test-selection.ts` compares that.
  "server/scripts/database/migration-plan.mjs",
  // It asks only for the name of a checkout, to name a job in the local queue.
  "scripts/dev-slot-ripsaw.ts",
]);

const parentsOf = (file: string) => {
  const parents: string[] = [];
  let folder = path.posix.dirname(file);
  while (folder !== ".") {
    parents.push(folder);
    folder = path.posix.dirname(folder);
  }
  return parents;
};

export function createTestGraph(tracked: readonly string[], read: ReadFile) {
  const files = new Set(tracked);
  const folders = new Set(tracked.flatMap(parentsOf));
  const byName = new Map<string, string[]>();
  for (const file of tracked) {
    const name = path.posix.basename(file);
    byName.set(name, [...(byName.get(name) ?? []), file]);
  }
  const hasIndex = (folder: string) =>
    [".ts", ".tsx", ".js", ".mjs"].some((end) =>
      files.has(`${folder}/index${end}`),
    );
  const referencesOf = createReferenceReader(tracked, read);
  // `import "memex-edge-router/worker"` loads a package of this repository.
  const packages = new Map<string, string>();
  for (const file of byName.get("package.json") ?? []) {
    const { name } = JSON.parse(read(file)) as { name?: string };
    const folder = path.posix.dirname(file);
    if (name && folder !== ".") packages.set(name, folder);
  }

  const targetsOf = (from: string): Set<string> => {
    const found = new Set<string>();
    if (!SCRIPT.test(from) && !TEXT_WITH_PATHS.test(from)) return found;
    const source = read(from);
    const own = path.posix.dirname(from);
    const addPath = (name: string) => {
      for (const base of [own, ""]) {
        const target = path.posix.join(base, name).replace(/\/$/, "");
        if (files.has(target) || folders.has(target)) found.add(target);
      }
    };
    if (TEXT_WITH_PATHS.test(from)) {
      const expanded = source.replace(
        /([\w@./-]*)\{([^{}\s]*)\}([\w@./-]*)/g,
        (_, start: string, names: string, end: string) =>
          names
            .split(",")
            .map((name) => start + name + end)
            .join(" "),
      );
      for (const [text] of expanded.matchAll(/[\w@.-]*(?:\/[\w@.-]+)+/g)) {
        addPath(text);
        addPath(text.replace(/^\//, ""));
      }
      // Tailwind reads the class names of the whole client.
      if (/tailwind/.test(source)) found.add("client/src");
    }
    if (!SCRIPT.test(from)) {
      for (const target of referencesOf(from)) found.add(target);
      return found;
    }

    const computes =
      LISTS_FILES.test(source) ||
      /\breadFile(?:Sync)?\s*\(\s*(?:path\.)?(?:join|resolve)\s*\(/.test(
        source,
      ) ||
      COMPUTED_IMPORT.test(
        source.replace(/\((?:\s|\/\*[^*]*(?:\*(?!\/)[^*]*)*\*\/)+/g, "("),
      );
    for (const target of referencesOf(from)) {
      if (files.has(target)) {
        found.add(target);
        continue;
      }
      // "/" and "./" also name a folder. They matter only to a module that
      // lists one. An import of a folder loads its index, which has an edge.
      const isAbove = own === target || own.startsWith(`${target}/`);
      const isRoot = !target.includes("/");
      if (isRoot || (isAbove && !source.includes(target))) continue;
      if (computes || !hasIndex(target)) found.add(target);
    }
    for (const [, name] of source.matchAll(/["'`/]([\w.-]+\.\w{2,6})["'`]/g)) {
      for (const file of byName.get(name!) ?? []) {
        // A bare name of a module is mostly an import, which has its edge.
        if (!SCRIPT.test(file) || path.posix.dirname(file) === own) {
          found.add(file);
        }
      }
    }
    for (const [, text] of source.matchAll(/["'`]([^"'`\s*]*)\*[^"'`\s]*/g)) {
      const prefix = text!.slice(0, text!.lastIndexOf("/") + 1);
      if (prefix.length > 2 || (prefix && computes)) addPath(prefix);
    }
    // `"./fixtures/" + name` names a folder, and `"./part-" + name` its parent.
    for (const [, text] of source.matchAll(
      /["']([^"'\s]*\/)[^"'\s/]*["']\s*\+/g,
    )) {
      if (text !== "/" && !/^\w+:/.test(text!)) addPath(text!);
    }
    // `${here}/fixtures/${name}` names the folder before the last variable.
    for (const [, text] of source.matchAll(/([\w@./-]*[\w@.-])\/\$\{/g)) {
      addPath(text!.replace(/^\//, ""));
    }
    if (computes) {
      // The reader takes `join(root, "server", "src")` as one path.
      const single = source.replace(
        /["'][^"'\s]+["'](?:,\s*["'][^"'\s]+["'])+/g,
        "",
      );
      for (const [, text] of single.matchAll(
        /["'`]((?:\.\.\/?)+|[\w-]+)["'`]/g,
      )) {
        addPath(text!);
      }
      // Without the name of another folder, it can list only its own.
      const namesFolder = [...found].some(
        (name) => folders.has(name) && !`${own}/`.startsWith(`${name}/`),
      );
      if (!namesFolder && OWN_FOLDER.test(source)) found.add(own);
    }
    for (const [, name, scoped] of source.matchAll(
      /\b(?:from|import|require|mock|resolve)[\s(]*["']((@[^/"']+\/)?[^/"'.]+)/g,
    )) {
      const folder = packages.get(scoped ? name! : name!.split("/")[0]!);
      if (!folder) continue;
      for (const file of tracked) {
        if (file.startsWith(`${folder}/`) && !TEST_FILE.test(file)) {
          found.add(file);
        }
      }
    }
    // Every user of a test database gets it from the pool of the run.
    if (from.startsWith("testing/e2e/pglite/") && from !== DATABASE_POOL) {
      found.add(DATABASE_POOL);
    }
    found.delete(from);
    found.delete(".");
    return found;
  };

  const targets = new Map<string, Set<string>>();
  const users = new Map<string, Set<string>>();
  const usesGit = new Set<string>();
  for (const from of tracked) {
    if (from.endsWith("/vitest.config.ts")) continue;
    const own = targetsOf(from);
    targets.set(from, own);
    for (const target of own) {
      const known = users.get(target);
      if (known) known.add(from);
      else users.set(target, new Set([from]));
    }
    if (
      SCRIPT.test(from) &&
      !GIT_IS_NO_INPUT.has(from) &&
      READS_GIT.test(read(from))
    ) {
      usesGit.add(from);
    }
  }

  return {
    /** The files that read Git, so no edge can show what they depend on. */
    usesGit: usesGit as ReadonlySet<string>,
    hasUser: (file: string) =>
      [file, ...parentsOf(file)].some((name) => users.has(name)),

    /** Each file that can load one of `changed`, with those files. */
    usersOf(changed: Iterable<string>): Set<string> {
      const start = new Set(changed);
      const reached = new Set(start);
      const queue = [...start];
      for (let file = queue.pop(); file; file = queue.pop()) {
        // Who lists a folder reads its tests, but does not run them.
        const throughFolders = !TEST_FILE.test(file) || start.has(file);
        for (const name of [file, ...(throughFolders ? parentsOf(file) : [])]) {
          for (const user of users.get(name) ?? []) {
            if (reached.has(user)) continue;
            reached.add(user);
            queue.push(user);
          }
        }
      }
      return reached;
    },

    /** The files that `roots` import or name. A folder counts for its users. */
    loadedBy(roots: readonly string[]): Set<string> {
      const reached = new Set<string>();
      const queue = [...roots];
      for (let file = queue.pop(); file; file = queue.pop()) {
        if (reached.has(file)) continue;
        reached.add(file);
        for (const target of targets.get(file) ?? []) {
          if (files.has(target)) queue.push(target);
        }
      }
      return reached;
    },

    /** The files that a Vitest configuration loads for each test. */
    configFiles(config: string): string[] {
      return [
        config,
        ...referencesOf(config).filter(
          (file) =>
            files.has(file) &&
            !TEST_FILE.test(file) &&
            file !== DATABASE_POOL &&
            // `includeSource` lists helpers for tests inside them.
            !(config === SERVER_CONFIG && /\/test-[^/]+$/.test(file)),
        ),
      ];
    },
  };
}
