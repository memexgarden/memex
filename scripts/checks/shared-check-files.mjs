import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { isAlive } from "../dev-slot-watch.ts";

export async function readJson(path) {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    if (error?.code === "ENOENT" || error instanceof SyntaxError) {
      return null;
    }
    throw error;
  }
}

export async function writeJsonAtomic(path, data) {
  const temporaryPath = `${path}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  await writeFile(temporaryPath, JSON.stringify(data, null, 4));
  await rename(temporaryPath, path);
}

// mkdir locks with stale recovery: a lock whose owner is dead, or that has
// no owner file after 30 s, is removed.
async function removeStaleLock(lockDir) {
  const owner = await readJson(join(lockDir, "owner.json")).catch(() => null);
  if (owner && Number.isInteger(owner.pid)) {
    if (isAlive(owner.pid)) return false;
    await rm(lockDir, { recursive: true, force: true });
    return true;
  }
  const lockAge = await stat(lockDir)
    .then((details) => Date.now() - details.mtimeMs)
    .catch(() => 0);
  if (lockAge > 30_000) {
    await rm(lockDir, { recursive: true, force: true });
    return true;
  }
  return false;
}

export async function tryLock(lockDir, owner) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await mkdir(lockDir);
    } catch (error) {
      if (error?.code !== "EEXIST") throw error;
      if (await removeStaleLock(lockDir)) continue;
      return false;
    }
    try {
      await writeJsonAtomic(join(lockDir, "owner.json"), owner);
    } catch (error) {
      await rm(lockDir, { recursive: true, force: true });
      throw error;
    }
    return true;
  }
  return false;
}
