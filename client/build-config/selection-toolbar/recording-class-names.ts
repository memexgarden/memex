import { type ClassValue, clsx } from "clsx";
import { twMerge } from "tailwind-merge";

/** What the real merge made of the class names of each element. */
export const mergedClassNames: Record<string, string> = {};

/** Stands in for `cn` of `coss/lib/utils.ts` while the toolbar renders. */
export function cn(...inputs: ClassValue[]): string {
  const names = clsx(inputs);
  return (mergedClassNames[names] = twMerge(names));
}
