import { twMerge } from "tailwind-merge";
import type { KnownClassNames } from "./known-class-merge";

/** `tailwind-merge` drops a repeated name only when it knows its group. */
export const isTailwindName = (name: string) =>
  twMerge(`${name} ${name}`) === name;

/**
 * Names with other variants never remove each other. This comes before the
 * comparison of all pairs, which would add most of a second to each build.
 */
function readVariants(name: string): string {
  const variants: string[] = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < name.length; index += 1) {
    const character = name[index];
    if (character === "[" || character === "(") depth += 1;
    else if (character === "]" || character === ")") depth -= 1;
    else if (character === ":" && depth === 0) {
      variants.push(name.slice(start, index));
      start = index + 1;
    }
  }
  return variants.sort().join(":");
}

/**
 * Asks `tailwind-merge` which of the names remove which. It decides each pair
 * on its own, so the pairs give its result for every list of these names.
 */
export function readClassConflicts(names: Iterable<string>): KnownClassNames {
  const free: string[] = [];
  const byVariants = new Map<string, string[]>();
  for (const name of [...new Set(names)].sort()) {
    if (!isTailwindName(name)) {
      free.push(name);
      continue;
    }
    const variants = readVariants(name);
    const others = byVariants.get(variants);
    if (others) others.push(name);
    else byVariants.set(variants, [name]);
  }

  const groups: string[][] = [];
  const removes: Record<number, number[]> = {};
  for (const related of byVariants.values()) {
    const removesName = (later: string, earlier: string) =>
      twMerge(`${earlier} ${later}`) === later;
    const byConflicts = new Map<string, string[]>();
    for (const name of related) {
      const conflicts = JSON.stringify([
        related.filter((other) => removesName(name, other)),
        related.filter((other) => removesName(other, name)),
      ]);
      const same = byConflicts.get(conflicts);
      if (same) same.push(name);
      else byConflicts.set(conflicts, [name]);
    }
    const first = groups.length;
    groups.push(...byConflicts.values());
    for (let group = first; group < groups.length; group += 1) {
      const others: number[] = [];
      for (let other = first; other < groups.length; other += 1) {
        if (other === group) continue;
        if (removesName(groups[group][0], groups[other][0])) others.push(other);
      }
      if (others.length > 0) removes[group] = others;
    }
  }
  return {
    free: free.join(" "),
    groups: groups.map((group) => group.join(" ")).join("\n"),
    removes,
  };
}
