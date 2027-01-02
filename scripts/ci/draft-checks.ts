import { execFileSync } from "node:child_process";
import { changedSources as templateSources } from "../draft-checks.ts";
import { findBase, git } from "../checks/publication-base.ts";

function changedSources(root: string, from: string, to: string) {
  const result = git(root, [
    "diff",
    "--no-renames",
    "--diff-filter=AMT",
    "--name-only",
    "-z",
    from,
    to,
    "--",
  ]);
  if (result.status !== 0) throw new Error("Cannot list draft changes.");
  return result.stdout
    .split("\0")
    .filter((file) => /\.(?:[jt]sx?|mjs)$/.test(file));
}

export function draftSources(
  root: string,
  base: string,
  previous?: string,
  head?: string,
) {
  const files = changedSources(root, base, "HEAD");
  // A force push can discard the previous comparison point. In that case
  // check every source file in the PR against the current merge candidate.
  const sha = /^[0-9a-f]{40}$/;
  if (
    !previous ||
    !head ||
    !sha.test(previous) ||
    !sha.test(head) ||
    git(root, ["merge-base", "--is-ancestor", previous, head]).status !== 0 ||
    git(root, ["merge-base", "--is-ancestor", head, "HEAD"]).status !== 0
  ) {
    return files;
  }
  const pushed = new Set(changedSources(root, previous, head));
  return files.filter((file) => pushed.has(file));
}

export function projectChecks(files: string[], linted: Set<string>) {
  return {
    "lint:files": files.filter((file) => !linted.has(file)),
    "check:react-compiler": files.filter((file) => /\.tsx?$/.test(file)),
  };
}

if (import.meta.main) {
  const root = process.cwd();
  const { commit } = findBase(root, process.env);
  const files = draftSources(
    root,
    commit,
    process.env.DRAFT_PREVIOUS_HEAD,
    process.env.DRAFT_HEAD,
  );
  const linted = new Set(templateSources(root));
  for (const [command, paths] of Object.entries(projectChecks(files, linted))) {
    if (paths.length) {
      execFileSync(
        "pnpm",
        ["run", command, ...paths.map((file) => "./" + file)],
        {
          stdio: "inherit",
        },
      );
    }
  }
}
