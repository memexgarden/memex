import { execFileSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";

export const programCachePath = ".cache/native-backend/programs";

/** The checkout that all worktrees of this repository belong to. */
export function primaryCheckout(repoRoot) {
  return execFileSync("git", ["worktree", "list", "--porcelain", "-z"], {
    cwd: repoRoot,
    encoding: "utf8",
  })
    .split("\0")[0]
    .slice("worktree ".length);
}

export function primaryCheckoutBuildCache(repoRoot) {
  try {
    const primary = primaryCheckout(repoRoot);
    if (realpathSync(primary) === realpathSync(repoRoot)) return null;
    return path.join(primary, ".cache/e2e/_build");
  } catch {
    // A checkout without worktree metadata can still build locally.
    return null;
  }
}

export function primaryCheckoutExtensionCache(repoRoot) {
  const root = primaryCheckoutBuildCache(repoRoot);
  return root && path.join(root, "ext");
}

async function cacheRecord(file) {
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch {
    // An unreadable record does not rule out another finished part.
    return null;
  }
}

export async function* matchingPartDirectories(root, name, hash) {
  const state = await cacheRecord(path.join(root, "state.json"));
  const current = state?.parts?.[name];
  const finished = (dir) =>
    typeof dir === "string" &&
    dir.startsWith(`${name}-`) &&
    !dir.includes(".building-") &&
    path.basename(dir) === dir;
  if (current?.hash === hash && finished(current.dir)) yield current.dir;

  const parts = path.join(root, "parts");
  const entries = await readdir(parts, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    const dir = entry.name;
    if (!entry.isDirectory() || !finished(dir) || dir === current?.dir)
      continue;
    const record = await cacheRecord(path.join(parts, `${dir}.meta.json`));
    if (record?.name === name && record.hash === hash) yield dir;
  }
}

/**
 * The primary checkout's launcher programs (1.2 GB), for a worktree that has
 * none. Each version has its own folder, so checkouts can share them.
 */
export function primaryCheckoutProgramCache(repoRoot) {
  if (existsSync(path.join(repoRoot, programCachePath))) return null;
  try {
    const candidate = path.join(primaryCheckout(repoRoot), programCachePath);
    return existsSync(candidate) ? candidate : null;
  } catch {
    // Ignore worktree lookup errors.
    return null;
  }
}
