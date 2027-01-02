import type { Plugin, Rollup } from "vite";

type ChunkingContext = Pick<Rollup.PluginContext, "getModuleInfo">;

/** The modules that lazy imports of the site buttons load. */
const SITES = "sites";

/** The modules that these load without a lazy import, themselves included. */
function readStaticGraph(
  roots: readonly string[],
  context: ChunkingContext,
): Set<string> {
  const files = new Set(roots);
  // A set also visits what the loop adds.
  for (const file of files) {
    const imports = context.getModuleInfo(file)?.importedIds ?? [];
    for (const next of imports) files.add(next);
  }
  return files;
}

/**
 * Splits what the entries at rest load by the entries that need it, so that
 * none loads code that only another one needs.
 *
 * A Rolldown group also takes the imports of its modules. Each import is
 * needed by at least the same entries, so the groups with more entries come
 * first, and nothing is left to take for a later one.
 */
export function createEntryChunks({
  entries,
  siteButtonsEntry,
}: {
  /** The files of the entries by their names. */
  entries: Readonly<Record<string, string>>;
  /** Each of its lazy imports is one site, and stays a chunk of its own. */
  siteButtonsEntry: string;
}) {
  let usersByFile: Map<string, Set<string>> | undefined;
  const readUsers = (context: ChunkingContext) => {
    const users = new Map<string, Set<string>>();
    const add = (name: string, roots: readonly string[]) => {
      for (const file of readStaticGraph(roots, context)) {
        const names = users.get(file) ?? new Set();
        users.set(file, names.add(name));
      }
    };
    for (const [name, file] of Object.entries(entries)) add(name, [file]);
    const sites = context.getModuleInfo(siteButtonsEntry);
    // A site loads with the entry, so it already has the code of the entry.
    add(SITES, [siteButtonsEntry, ...(sites?.dynamicallyImportedIds ?? [])]);
    return users;
  };
  const getChunkName = (names: Set<string>): string | null =>
    names.size === 1 && names.has(SITES)
      ? null
      : `content-script-${[...names].filter((name) => name !== SITES).join("-and-")}`;

  const groups = Array.from(
    { length: Object.keys(entries).length + 1 },
    (_, index) => ({
      priority: index + 1,
      name: (file: string, context: ChunkingContext): string | null => {
        const names = (usersByFile ??= readUsers(context)).get(file);
        return names?.size === index + 1 ? getChunkName(names) : null;
      },
    }),
  );
  const plugin: Plugin = {
    name: "memex-entry-chunks",
    // A watch build has another graph the next time.
    renderStart() {
      usersByFile = undefined;
    },
  };
  return { groups, plugin };
}
