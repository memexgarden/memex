import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

/** The files of the checkout that Git tracks, or with `untracked` also new ones. */
export const trackedFiles = (root, pattern, { untracked = false } = {}) =>
  execFileSync(
    "git",
    [
      "ls-files",
      ...(untracked ? ["--cached", "--others", "--exclude-standard"] : []),
      "--",
      pattern,
    ],
    { cwd: root, encoding: "utf8" },
  )
    .split("\n")
    .filter((file) => file && existsSync(path.join(root, file)));

/** The script tests. The affected ones include files that Git does not track yet. */
export const scriptTestFiles = (root, { affected = false } = {}) =>
  trackedFiles(root, "scripts/*.test.ts", { untracked: affected })
    .filter((file) => path.dirname(file) === "scripts")
    .sort();
