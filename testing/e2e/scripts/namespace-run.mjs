// The stack of one `e2e:ns run`: the current code before the tests, and no
// running services after them.

import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { processAlive, withFolderLock } from "./folder-lock.mjs";

const startedByRunFile = (home) => path.join(home, "started-by-run");

/** A stack that a person started with `up` runs on after a test run. */
export const keepStackAfterRuns = (home) =>
  rm(startedByRunFile(home), { force: true });

/** The options of `up` that also hold for each later start by a run. */
export const lastingFlags = (flags) => ({
  "no-optional": Boolean(flags["no-optional"]),
  "no-demo-search": Boolean(flags["no-demo-search"]),
});

/** A run changes no accounts, so it starts the stack without a seed. */
export const restartFlags = ({ cacheDir, parts, startFlags }) => ({
  ...startFlags,
  "cache-dir": cacheDir,
  "no-seed": true,
  "no-web": Boolean(parts) && !parts.web,
});

async function hasOlderParts(home, built) {
  const file = path.join(home, "namespace.json");
  const { parts } = JSON.parse(await readFile(file, "utf8"));
  return Object.keys(built).some((name) => parts?.[name] !== built[name]);
}

/**
 * `build` rebuilds the parts whose sources changed and resolves to the folder
 * of each part. Resolves to the function that ends this run. The last
 * run to end stops the stack if a run started it.
 */
export async function beginRun({
  home,
  pid = process.pid,
  isRunning,
  build,
  start,
  refresh,
  stop,
}) {
  const runs = path.join(home, "runs");
  const ownRun = path.join(runs, String(pid));
  const otherRuns = async () =>
    (await readdir(runs)).filter(
      (name) => name !== String(pid) && processAlive(Number(name)),
    );
  const endLocked = async () => {
    await rm(ownRun, { force: true });
    if (!existsSync(startedByRunFile(home))) return;
    if ((await otherRuns()).length > 0) return;
    await keepStackAfterRuns(home);
    await stop();
  };
  // Two runs must not start the stack at once, or stop it under a new run.
  const lock = path.join(home, "runs.lock");
  await withFolderLock(lock, async () => {
    await mkdir(runs, { recursive: true });
    await writeFile(ownRun, "");
    try {
      // Another run can have given the stack new parts during the wait.
      const isOutdated = await hasOlderParts(home, await build());
      if (!(await isRunning())) {
        await writeFile(startedByRunFile(home), "");
        await start();
      } else if (isOutdated) {
        // New code under the tests of another run would make them fail.
        if ((await otherRuns()).length > 0) {
          throw new Error(
            "Another run tests older code on this namespace. Wait for its end, or use another namespace.",
          );
        }
        await refresh();
      }
    } catch (error) {
      await endLocked();
      throw error;
    }
  });
  return () => withFolderLock(lock, endLocked);
}
