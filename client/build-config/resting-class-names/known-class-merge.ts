/** What `tailwind-merge` knows about the class names of the parts at rest. */
export interface KnownClassNames {
  /** Names that remove no other name, and that no other name removes. */
  free: string;
  /**
   * One group on each line. A name removes each earlier name of its own group.
   * One text takes less memory in the tab than a list.
   */
  groups: string;
  /** The other groups whose earlier names a group removes, by line. */
  removes: Record<number, number[]>;
}

const FREE = -1;

/**
 * Runs in the page. Does the same as `merge` without its tables, which take
 * about 0.4 MB. The first unknown name makes them, so from then on `merge`
 * does all the work.
 */
export function createKnownClassMerge(
  { free, groups, removes }: KnownClassNames,
  merge: (names: string) => string,
): (names: string) => string {
  let groupByName: Map<string, number> | null = null;
  let hasTables = false;
  const results = new Map<string, string>();

  function readGroups(): Map<string, number> {
    const read = new Map(free.split(" ").map((name) => [name, FREE]));
    groups.split("\n").forEach((names, group) => {
      for (const name of names.split(" ")) read.set(name, group);
    });
    return read;
  }

  function mergeKnown(names: string): string | undefined {
    groupByName ??= readGroups();
    const trimmed = names.trim();
    if (!trimmed) return "";
    const removed = new Set<number>();
    const kept: string[] = [];
    // The last name wins, and a removed name removes nothing itself.
    for (const name of trimmed.split(/\s+/).reverse()) {
      const group = groupByName.get(name);
      if (group === undefined) return undefined;
      if (removed.has(group)) continue;
      kept.push(name);
      if (group === FREE) continue;
      removed.add(group);
      for (const other of removes[group] ?? []) removed.add(other);
    }
    return kept.reverse().join(" ");
  }

  return (names) => {
    if (hasTables) return merge(names);
    const result = results.get(names) ?? mergeKnown(names);
    if (result === undefined) {
      hasTables = true;
      groupByName = null;
      results.clear();
      return merge(names);
    }
    results.set(names, result);
    return result;
  };
}
