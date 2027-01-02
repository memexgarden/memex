// The pre-push hook runs this after check-ready-push.ts. A push to the Memex
// repository leads to a CI run, so its commit must have passed
// `ci:local:affected` first. This only reads the saved pass and never runs a check. A failed
// lookup lets the push go on: the hook is a guard against mistakes.
// The template has a guard in `check-affected-push.ts` for passes of its own
// `pr:ready check`. `pushGuard` in `scripts/ci-inputs.project.json` turns that
// one off, because Memex saves other passes. The hook still starts it, because
// older branches have the guard of Memex under that name.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseGitHubRemote, type Decision } from "./check-ready-push.ts";

/** A contributor pushes to a fork, which starts no CI here. */
const OWNER = "memexgarden";
/** `ci:local:affected` pushes these branches itself to run tests on GitHub. */
const CHECK_BRANCH = "refs/heads/affected-tests/";
const ZERO_SHA = /^0+$/;

function git(cwd: string, ...args: string[]) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (result.error) throw result.error;
  return result;
}

function isOnMain(cwd: string, sha: string): boolean {
  const { status, stderr } = git(
    cwd,
    "merge-base",
    "--is-ancestor",
    sha,
    "origin/main",
  );
  if (status !== 0 && status !== 1) throw new Error(stderr.trim());
  return status === 0;
}

/** The commit that passed all its checks, compared with a commit of main. */
function passedCommit(cwd: string): string | undefined {
  const { status, stdout, stderr } = git(
    cwd,
    "rev-parse",
    "--git-path",
    "affected-checks.json",
  );
  if (status !== 0) throw new Error(stderr.trim());
  const file = path.resolve(cwd, stdout.trim());
  if (!existsSync(file)) return undefined;
  const { head, base } = JSON.parse(readFileSync(file, "utf8")) as {
    head?: unknown;
    base?: unknown;
  };
  if (typeof head !== "string" || typeof base !== "string") {
    throw new Error("The saved pass has no commit.");
  }
  return isOnMain(cwd, base) ? head : undefined;
}

export function decideAffectedPush({
  env,
  stdin,
  remoteUrl,
  cwd,
}: {
  env: Record<string, string | undefined>;
  stdin: string;
  remoteUrl: string;
  cwd: string;
}): Decision {
  if (
    env.PR_READY_PUSH === "1" ||
    parseGitHubRemote(remoteUrl)?.owner.toLowerCase() !== OWNER
  ) {
    return { allow: true };
  }
  try {
    for (const line of stdin.split("\n")) {
      const [, sha, ref] = line.trim().split(/\s+/);
      if (
        !sha ||
        !ref?.startsWith("refs/heads/") ||
        ref.startsWith(CHECK_BRANCH) ||
        ZERO_SHA.test(sha) ||
        isOnMain(cwd, sha) ||
        passedCommit(cwd) === sha
      ) {
        continue;
      }
      return {
        allow: false,
        message: `Commit ${sha} has not passed the local checks. Run \`pnpm run ci:local:affected\` on it, then push again.`,
      };
    }
  } catch {
    // Git output and the saved pass stay out of the message.
    return {
      allow: true,
      warning:
        "Could not check if the pushed commit passed the local checks, so the push goes on.",
    };
  }
  return { allow: true };
}

if (
  process.argv[1] &&
  realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
) {
  const decision = decideAffectedPush({
    env: process.env,
    stdin: readFileSync(0, "utf8"),
    remoteUrl: process.argv[3] ?? "",
    cwd: process.cwd(),
  });
  if (!decision.allow) {
    console.error(decision.message);
    process.exitCode = 1;
  } else if (decision.warning) {
    console.error(decision.warning);
  }
}
