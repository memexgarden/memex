import { createHash } from "node:crypto";
import {
  constants,
  cpSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

const keep = 3;
const finished = /^[a-f0-9]{64}-[a-f0-9]{24}$/;

function entries(root) {
  if (!statSync(root, { throwIfNoEntry: false })) return [];
  return readdirSync(root)
    .filter((name) => finished.test(name))
    .map((name) => ({
      name,
      time:
        statSync(path.join(root, name), { throwIfNoEntry: false })?.mtimeMs ??
        0,
    }))
    .sort((a, b) => b.time - a.time || b.name.localeCompare(a.name));
}

function digest(app) {
  const hash = createHash("sha256");
  function add(file) {
    const stat = lstatSync(file);
    if (stat.isDirectory()) {
      for (const name of readdirSync(file).sort()) add(path.join(file, name));
    } else {
      if (!stat.isFile()) throw new Error("Unexpected file in test app.");
      hash
        .update(
          JSON.stringify([path.relative(app, file), stat.size, stat.mode]),
        )
        .update(readFileSync(file));
    }
  }
  add(app);
  return hash.digest("hex");
}

function clone(from, to) {
  cpSync(from, to, { recursive: true, mode: constants.COPYFILE_FICLONE });
}

export function restoreBuild({ root, nativeKey, buildKey, appPath }) {
  const exact = nativeKey + "-" + buildKey;
  const candidates = entries(root).filter((e) =>
    e.name.startsWith(nativeKey + "-"),
  );
  const chosen = candidates.find((e) => e.name === exact) ?? candidates[0];
  if (!chosen) return "full";
  const dir = path.join(root, chosen.name);
  rmSync(appPath, { recursive: true, force: true });
  try {
    const expected = readFileSync(path.join(dir, "sha256"), "utf8");
    clone(path.join(dir, path.basename(appPath)), appPath);
    // Pruning can race a directory copy. Check the private copy before use.
    if (digest(appPath) === expected)
      return chosen.name === exact ? "reuse" : "swap";
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  rmSync(appPath, { recursive: true, force: true });
  return "full";
}

export function cacheBuild({ root, nativeKey, buildKey, appPath }) {
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const staging = mkdtempSync(path.join(root, ".writing-"));
  try {
    const copy = path.join(staging, path.basename(appPath));
    clone(appPath, copy);
    writeFileSync(path.join(staging, "sha256"), digest(copy));
    try {
      renameSync(staging, path.join(root, nativeKey + "-" + buildKey));
    } catch (error) {
      if (!["EEXIST", "ENOTEMPTY"].includes(error.code)) throw error;
    }
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
  for (const { name } of entries(root).slice(keep)) {
    rmSync(path.join(root, name), { recursive: true, force: true });
  }
}
