/* oxlint-disable no-console */
import { execFileSync } from "node:child_process";
import { appendFile, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { fetchJson, fetchRunJobs } from "./actions-api.mjs";
import {
  buildGitHubHeaders,
  extractNextLink,
  parseRepository,
} from "./ledger.mjs";

const DEFAULT_API_BASE_URL = "https://api.github.com";
const CI_WORKFLOW_FILE = "ci.yml";
const CI_PASSED_JOB_NAME = "CI passed";

function matchesCiPassedJob(jobName) {
  if (typeof jobName !== "string") return false;
  return (
    jobName === CI_PASSED_JOB_NAME ||
    jobName.endsWith(` / ${CI_PASSED_JOB_NAME}`)
  );
}

function hasCiPassedJob(jobs) {
  if (!Array.isArray(jobs)) return false;
  return jobs.some(
    (job) =>
      job?.status === "completed" &&
      job?.conclusion === "success" &&
      matchesCiPassedJob(job?.name),
  );
}

/**
 * Returns the newest index in `commits` (newest-first) that acts as the live
 * floor, so scheduled runs never step behind a commit that is already live.
 */
function findLiveFloorIndex(commits, ledger = {}, isAncestor = null) {
  if (!Array.isArray(commits) || commits.length === 0) return -1;
  const liveShas = new Set();
  for (const entry of Object.values(ledger ?? {})) {
    if (typeof entry?.sha === "string" && entry.sha.trim().length > 0) {
      liveShas.add(entry.sha.trim());
    }
  }
  if (liveShas.size === 0) return commits.length - 1;

  let floorIndex = commits.length - 1;
  for (let index = 0; index < commits.length; index += 1) {
    if (liveShas.has(commits[index])) {
      floorIndex = index;
      break;
    }
  }

  if (typeof isAncestor === "function") {
    for (const liveSha of liveShas) {
      if (commits.includes(liveSha)) continue;
      if (!isAncestor(liveSha, commits[0])) continue;
      if (isAncestor(liveSha, commits[commits.length - 1])) continue;
      for (let index = floorIndex; index >= 0; index -= 1) {
        if (isAncestor(liveSha, commits[index])) {
          floorIndex = Math.min(floorIndex, index);
          break;
        }
      }
    }
  }

  return floorIndex;
}

/**
 * Selects the newest commit on `main` whose `push` CI run on `main` passed the
 * `CI passed` job, never going behind any live commit recorded in the ledger.
 *
 * Filtering to `branch=main&event=push` avoids confusing the merge queue's
 * affected-only run (`gh-readonly-queue/main/...`) with the full main suite.
 */
export async function selectReleaseCommit({
  commits,
  ledger = {},
  repository = process.env.GITHUB_REPOSITORY,
  token = process.env.GITHUB_TOKEN,
  apiBaseUrl = DEFAULT_API_BASE_URL,
  fetchImpl = globalThis.fetch,
  isAncestor = null,
  maxRunPages = 3,
}) {
  if (!Array.isArray(commits) || commits.length === 0) {
    return {
      sha: null,
      liveFloorSha: null,
      runUrl: null,
      skippedCount: 0,
      reason: "No commits found on main.",
    };
  }

  const floorIndex = findLiveFloorIndex(commits, ledger, isAncestor);
  const liveShas = new Set(
    Object.values(ledger ?? {})
      .map((entry) => (typeof entry?.sha === "string" ? entry.sha.trim() : ""))
      .filter(Boolean),
  );
  const liveFloorSha =
    floorIndex >= 0 && liveShas.has(commits[floorIndex])
      ? commits[floorIndex]
      : null;
  const candidates = commits.slice(0, floorIndex + 1);
  const candidateSet = new Set(candidates);

  const { owner, repo } = parseRepository(repository);
  const headers = buildGitHubHeaders(token);
  const newestRunBySha = new Map();
  let nextUrl = `${apiBaseUrl}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/workflows/${encodeURIComponent(CI_WORKFLOW_FILE)}/runs?branch=main&event=push&per_page=100`;

  for (let page = 0; page < maxRunPages && nextUrl; page += 1) {
    const { data, headers: resHeaders } = await fetchJson(
      fetchImpl,
      nextUrl,
      headers,
    );
    const runs = Array.isArray(data?.workflow_runs) ? data.workflow_runs : [];
    for (const run of runs) {
      if (run?.head_branch !== "main" || run?.event !== "push") continue;
      const sha = run?.head_sha;
      if (typeof sha !== "string" || !candidateSet.has(sha)) continue;
      if (!newestRunBySha.has(sha)) {
        newestRunBySha.set(sha, run);
      }
    }
    if (newestRunBySha.size === candidateSet.size) break;
    nextUrl = extractNextLink(resHeaders?.get?.("link") ?? null);
  }

  for (let index = 0; index < candidates.length; index += 1) {
    const sha = candidates[index];
    const run = newestRunBySha.get(sha);
    if (!run || run.status !== "completed" || run.conclusion !== "success") {
      continue;
    }
    const jobs = await fetchRunJobs({
      apiBaseUrl,
      owner,
      repo,
      runId: run.id,
      headers,
      fetchImpl,
    });
    if (hasCiPassedJob(jobs)) {
      return {
        sha,
        liveFloorSha,
        runUrl: run.html_url ?? null,
        skippedCount: index,
        reason:
          index === 0
            ? `Tip of main (${sha.slice(0, 12)}) passed "${CI_PASSED_JOB_NAME}".`
            : `Selected ${sha.slice(0, 12)} after skipping ${index} newer commit(s) without a passed "${CI_PASSED_JOB_NAME}" on main.`,
      };
    }
  }

  return {
    sha: null,
    liveFloorSha,
    runUrl: null,
    skippedCount: candidates.length,
    reason: liveFloorSha
      ? `No commit on main at or after live commit ${liveFloorSha.slice(0, 12)} has a passed "${CI_PASSED_JOB_NAME}" check.`
      : `No commit on main has a passed "${CI_PASSED_JOB_NAME}" check.`,
  };
}

export function listMainCommits({ repoRoot = process.cwd(), ref = "origin/main", limit = 200 } = {}) {
  try {
    execFileSync("git", ["rev-parse", "--verify", `${ref}^{commit}`], {
      cwd: repoRoot,
      stdio: "ignore",
    });
  } catch {
    throw new Error(
      `Missing git ref "${ref}"; fetch origin/main before selecting a release commit.`,
    );
  }
  const output = execFileSync(
    "git",
    ["rev-list", "--first-parent", "-n", String(limit), ref],
    { cwd: repoRoot, encoding: "utf8" },
  );
  return output
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

export function createGitIsAncestor(repoRoot = process.cwd()) {
  return (ancestor, descendant) => {
    try {
      execFileSync(
        "git",
        ["merge-base", "--is-ancestor", ancestor, descendant],
        { cwd: repoRoot, stdio: "ignore" },
      );
      return true;
    } catch {
      return false;
    }
  };
}

function parseCliArgs(argv) {
  const parsed = {
    ledgerFile: null,
    ref: "origin/main",
    limit: 200,
    githubOutput: null,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--ledger-file") {
      parsed.ledgerFile = argv[++index] ?? null;
    } else if (arg === "--ref") {
      parsed.ref = argv[++index] ?? "origin/main";
    } else if (arg === "--limit") {
      parsed.limit = Number(argv[++index] ?? 200);
    } else if (arg === "--github-output") {
      parsed.githubOutput = argv[++index] ?? null;
    } else if (arg === "--help" || arg === "-h") {
      console.error(
        "Usage: node scripts/deploy/release/select-commit.mjs --ledger-file <path> [--ref origin/main] [--limit 200] [--github-output <path>]",
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return parsed;
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const args = parseCliArgs(process.argv.slice(2));
  const ledger = args.ledgerFile
    ? JSON.parse(await readFile(args.ledgerFile, "utf8"))
    : {};
  const commits = listMainCommits({ ref: args.ref, limit: args.limit });
  const result = await selectReleaseCommit({
    commits,
    ledger,
    isAncestor: createGitIsAncestor(),
  });
  if (!result.sha) {
    console.log(`::notice::${result.reason}`);
  }
  if (args.githubOutput) {
    await appendFile(
      args.githubOutput,
      `sha=${result.sha ?? ""}\nhas_commit=${result.sha ? "true" : "false"}\n`,
    );
  }
  console.log(JSON.stringify(result, null, 2));
}
