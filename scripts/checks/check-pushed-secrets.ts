/* oxlint-disable no-console -- The result of a check goes to the terminal. */
// The push hook runs this with the refs that Git gives the hook on stdin. It
// runs `check-secrets.ts` for each pushed commit, as if that commit were HEAD.
//
// All worktrees share one hook. In an older worktree without this file, the
// hook runs `check-secrets.ts` for HEAD, so keep this check in its own file.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { git } from "./publication-base.ts";

const CHECK = fileURLToPath(new URL("./check-secrets.ts", import.meta.url));

function checkPushed(repo: string): number {
  const commits = new Set<string>();
  for (const line of readFileSync(0, "utf8").split("\n")) {
    const pushed = line.trim().split(/\s+/)[1];
    // A deleted ref has only zeros.
    if (!pushed || /^0+$/.test(pushed)) continue;
    const { status, stdout } = git(repo, [
      "rev-parse",
      "--verify",
      `${pushed}^{commit}`,
    ]);
    if (status !== 0) {
      console.error(`Secret check: cannot read the pushed ${pushed}.`);
      return 1;
    }
    commits.add(stdout.trim());
  }
  const common = git(repo, [
    "rev-parse",
    "--path-format=absolute",
    "--git-common-dir",
  ]).stdout.trim();
  for (const commit of commits) {
    // The Git folder of a worktree without files, which has only its own HEAD.
    const gitDir = mkdtempSync(path.join(tmpdir(), "check-secrets-"));
    try {
      writeFileSync(path.join(gitDir, "HEAD"), `${commit}\n`);
      writeFileSync(path.join(gitDir, "commondir"), `${common}\n`);
      const { status } = spawnSync(process.execPath, [CHECK], {
        cwd: repo,
        stdio: ["ignore", "inherit", "inherit"],
        env: { ...process.env, GIT_DIR: gitDir },
      });
      if (status !== 0) return status ?? 1;
    } finally {
      rmSync(gitDir, { recursive: true, force: true });
    }
  }
  return 0;
}

process.exitCode = checkPushed(process.cwd());
