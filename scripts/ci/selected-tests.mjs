/* oxlint-disable no-console */
// Reads the tests that `plan-tests.ts` chose for one job of a pull request.
import path from "node:path";
import { repoRoot } from "./stack.mjs";

export const selectedTests = process.env.MEMEX_SELECTED_TESTS
  ? JSON.parse(process.env.MEMEX_SELECTED_TESTS)
  : undefined;

/**
 * The selected tests, or undefined when all run. A name that the suite does not
 * have must fail, because Vitest leaves it out without a word.
 */
export function selectedIn(files) {
  if (!selectedTests) return undefined;
  if (!Array.isArray(selectedTests) || selectedTests.length === 0) {
    throw new Error("MEMEX_SELECTED_TESTS must be a list of test files.");
  }
  const known = new Set(files);
  const missing = selectedTests.filter((file) => !known.has(file));
  if (missing.length > 0) {
    throw new Error(`Not a test file of this job: ${missing.join(", ")}`);
  }
  console.log(`Runs ${selectedTests.length} of ${files.length} test files.`);
  return selectedTests;
}

// Vitest finds each file whose path contains a filter. A full path is exact.
export const filtersFor = (files) =>
  files.map((file) => path.join(repoRoot, file));

// A selection has at most as many shards as the full suite.
const SELECTED_SHARD =
  /^(?:client-[1-8]\/[1-8]|server-unit-[1-3]\/[1-3]|mobile-provider|backend-[1-5]\/[1-5])$/;

export function isSelectedShard(name) {
  const [index, total] = (name.match(/\d\/\d$/)?.[0] ?? "1/1").split("/");
  return SELECTED_SHARD.test(name) && Number(index) <= Number(total);
}
