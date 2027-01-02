// Runs the real dispatcher of the CI jobs, and records its commands.
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";

// These dispatchers record commands without running any suite. Their
// intervals would otherwise be attributed to the parent publication.
export function dispatcherEnv(parent = process.env) {
  const env = { ...parent };
  delete env.MEMEX_RELEASE_ROOT;
  delete env.MEMEX_RELEASE_RUN;
  delete env.MEMEX_TEST_QUEUED_AT;
  return env;
}

export const DEV_SLOT_FILES = [
  "dev-slot.ts",
  "dev-slot-load.ts",
  "dev-slot-ripsaw.ts",
  "dev-slot-watch.ts",
];

export function createRunTestsHarness(
  t: TestContext,
  parent = process.env,
  cwd = process.cwd(),
) {
  const dir = mkdtempSync(join(tmpdir(), "app-shards-harness-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const ci = join(dir, "scripts/ci");
  const e2eScripts = join(dir, "testing/e2e/scripts");
  mkdirSync(ci, { recursive: true });
  mkdirSync(join(dir, "scripts/dev"), { recursive: true });
  copyFileSync(
    new URL("./dev/release-timing.mjs", import.meta.url),
    join(dir, "scripts/dev/release-timing.mjs"),
  );
  mkdirSync(e2eScripts, { recursive: true });
  for (const file of [
    "run-tests.mjs",
    "browser-scenarios.mjs",
    "left-out-tests.mjs",
    "selected-tests.mjs",
    "tracked-files.mjs",
  ]) {
    copyFileSync(new URL(`./ci/${file}`, import.meta.url), join(ci, file));
  }
  for (const file of DEV_SLOT_FILES) {
    copyFileSync(
      new URL(`./${file}`, import.meta.url),
      join(dir, "scripts", file),
    );
  }
  writeFileSync(
    join(e2eScripts, "service-dependencies.mjs"),
    `export const installServiceDependencies = async () => { console.log('["install-service-dependencies"]'); };`,
  );
  writeFileSync(
    join(ci, "stack.mjs"),
    `
    export const repoRoot = process.cwd();
    export const namespaceTool = (...args) => console.log(JSON.stringify(["ns", ...args]));
    export const run = (_, args) => console.log(JSON.stringify(args));
    export const withStack = (use, options) => {
      console.log(JSON.stringify(["backend", options]));
      return use({ namespace: "test" });
    };
  `,
  );
  const entry = join(ci, "run-tests.mjs");
  const ciEnv = { ...dispatcherEnv(parent), CI: "true" };
  const dispatch = (job: string, ...args: string[]) =>
    execFileSync(process.execPath, [entry, job, ...args], {
      cwd,
      encoding: "utf8",
      env: ciEnv,
    })
      .split("\n")
      .filter((line) => line.startsWith("["))
      .map((line) => JSON.parse(line) as string[]);
  const dispatchWithEnv = (
    env: NodeJS.ProcessEnv,
    job: string,
    ...args: string[]
  ) =>
    execFileSync(process.execPath, [entry, job, ...args], {
      encoding: "utf8",
      env,
    })
      .split("\n")
      .filter((line) => line.startsWith("["))
      .map((line) => JSON.parse(line) as string[]);
  return { entry, dispatch, dispatchWithEnv };
}
