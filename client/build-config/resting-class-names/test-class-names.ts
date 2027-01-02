import { type ClassValue, clsx } from "clsx";
import { twMerge } from "tailwind-merge";
import { expect } from "vitest";
import { createKnownClassMerge } from "./known-class-merge";
import { readClassConflicts } from "./read-class-conflicts";
import { scanRestingCode } from "./scan-resting-code";

const known = readClassConflicts((await scanRestingCode()).classNames);
const merged = new Set<string>();
const unknown = new Set<string>();

/** Stands in for `cn` in a test, as the extension build makes it. */
export function cn(...inputs: ClassValue[]): string {
  const names = clsx(inputs);
  merged.add(names);
  return createKnownClassMerge(known, (each) => {
    unknown.add(each);
    return twMerge(each);
  })(names);
}

export const countMergedClassNames = () => merged.size;

export function forgetClassNames(): void {
  merged.clear();
  unknown.clear();
}

/**
 * Fails when the page used a class name that the scan did not find. The tab
 * would then make the tables of `tailwind-merge`.
 */
export function expectNoClassTables(): void {
  expect([...unknown]).toEqual([]);
  for (const names of merged) expect(cn(names)).toBe(twMerge(names));
}
