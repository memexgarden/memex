/* oxlint-disable no-console */
import { execFileSync } from "node:child_process";
import { appendFile, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  computeStagingStateInputsWithIndex,
  hashSpec,
  withRefIndex,
} from "../staging-components.mjs";
import { readLedger } from "./ledger.mjs";
import { reconcileLedger } from "./native-candidate.mjs";
import {
  formatPhonePauseSummary,
  inspectDailyPhoneTests,
  resolvePhoneTestPauses,
} from "./phone-test-status.mjs";
import { liveDocument, readStable } from "./self-hosted.mjs";
import {
  createGitIsAncestor,
  listMainCommits,
  selectReleaseCommit,
} from "./select-commit.mjs";
import { combineFunctionsTierHash, TARGET_SPECS } from "./target-hashes.mjs";
import {
  assertKnownCadence,
  HOURLY_TARGET_IDS,
  PAUSED_TARGETS,
} from "./targets.mjs";

const defaultRepoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../..",
);

const MOBILE_OTA_TARGETS = new Set(["mobile-ota-ios", "mobile-ota-android"]);

function git(repoRoot, args) {
  return execFileSync("git", args, {
    cwd: repoRoot,
    encoding: "utf8",
    maxBuffer: 128 * 1024 * 1024,
  });
}

async function readAlwaysOnFunctionSlugs(repoRoot, commit) {
  const relPath = "server/services/railway/functions/always-on.json";
  const raw = commit
    ? git(repoRoot, ["show", `${commit}:${relPath}`])
    : await readFile(path.join(repoRoot, relPath), "utf8");
  return new Set(JSON.parse(raw));
}

/**
 * Computes hashes for hourly targets using only git and Node built-ins so an
 * empty hourly run can exit before installing node_modules.
 */
export async function computeHourlyTargetHashes({
  repoRoot = defaultRepoRoot,
  ref = null,
} = {}) {
  return withRefIndex({ repoRoot, ref }, async ({ commit, indexFile }) => {
    const options = { ref: commit, indexFile };
    const [
      stagingInputs,
      alwaysOnSlugs,
      web,
      selfHosted,
      edge,
      functionsRuntimeBase,
      backendBackgroundWorkers,
      backendProviderRuntime,
      backendUserDataMigrationWorker,
      backendAuth,
      backendRest,
      backendRestGateway,
      backendStorageGateway,
      backendRealtime,
      mobileOtaIos,
      mobileOtaAndroid,
      extension,
    ] = await Promise.all([
      computeStagingStateInputsWithIndex(repoRoot, options),
      readAlwaysOnFunctionSlugs(repoRoot, commit),
      hashSpec(repoRoot, "web", TARGET_SPECS.web, options),
      hashSpec(repoRoot, "self-hosted", TARGET_SPECS["self-hosted"], options),
      hashSpec(repoRoot, "edge", TARGET_SPECS.edge, options),
      hashSpec(
        repoRoot,
        "functionsRuntimeBase",
        TARGET_SPECS.functionsRuntimeBase,
        options,
      ),
      hashSpec(
        repoRoot,
        "backend-background-workers",
        TARGET_SPECS["backend-background-workers"],
        options,
      ),
      hashSpec(
        repoRoot,
        "backend-provider-runtime",
        TARGET_SPECS["backend-provider-runtime"],
        options,
      ),
      hashSpec(
        repoRoot,
        "backend-user-data-migration-worker",
        TARGET_SPECS["backend-user-data-migration-worker"],
        options,
      ),
      hashSpec(repoRoot, "backend-auth", TARGET_SPECS["backend-auth"], options),
      hashSpec(repoRoot, "backend-rest", TARGET_SPECS["backend-rest"], options),
      hashSpec(
        repoRoot,
        "backend-rest-gateway",
        TARGET_SPECS["backend-rest-gateway"],
        options,
      ),
      hashSpec(
        repoRoot,
        "backend-storage-gateway",
        TARGET_SPECS["backend-storage-gateway"],
        options,
      ),
      hashSpec(
        repoRoot,
        "backend-realtime",
        TARGET_SPECS["backend-realtime"],
        options,
      ),
      hashSpec(
        repoRoot,
        "mobile-ota-ios",
        TARGET_SPECS["mobile-ota-ios"],
        options,
      ),
      hashSpec(
        repoRoot,
        "mobile-ota-android",
        TARGET_SPECS["mobile-ota-android"],
        options,
      ),
      hashSpec(repoRoot, "extension", TARGET_SPECS.extension, options),
    ]);

    const alwaysOnSlugHashes = {};
    const serverlessSlugHashes = {};
    for (const [slug, slugHash] of Object.entries(
      stagingInputs.functionSlugHashes,
    )) {
      if (alwaysOnSlugs.has(slug)) {
        alwaysOnSlugHashes[slug] = slugHash;
      } else {
        serverlessSlugHashes[slug] = slugHash;
      }
    }

    return {
      web,
      "self-hosted": selfHosted,
      edge,
      "backend-migrations": stagingInputs.componentHashes.migrations,
      "backend-functions-always-on": combineFunctionsTierHash({
        tier: "always-on",
        functionsSharedHash: stagingInputs.functionsSharedHash,
        functionsRuntimeBaseHash: functionsRuntimeBase,
        slugHashes: alwaysOnSlugHashes,
      }),
      "backend-functions-serverless": combineFunctionsTierHash({
        tier: "serverless",
        functionsSharedHash: stagingInputs.functionsSharedHash,
        functionsRuntimeBaseHash: functionsRuntimeBase,
        slugHashes: serverlessSlugHashes,
      }),
      "backend-background-workers": backendBackgroundWorkers,
      "backend-provider-runtime": backendProviderRuntime,
      "backend-user-data-migration-worker": backendUserDataMigrationWorker,
      "backend-auth": backendAuth,
      "backend-rest": backendRest,
      "backend-rest-gateway": backendRestGateway,
      "backend-storage-gateway": backendStorageGateway,
      "backend-realtime": backendRealtime,
      "mobile-ota-ios": mobileOtaIos,
      "mobile-ota-android": mobileOtaAndroid,
      extension,
    };
  });
}

export function findChangedHourlyTargets({
  hourlyHashes,
  ledger = {},
  pausedTargets = PAUSED_TARGETS,
  selfHostedEnabled = true,
}) {
  const changed = [];
  for (const targetId of HOURLY_TARGET_IDS) {
    if (targetId === "self-hosted") {
      if (!selfHostedEnabled) {
        if (ledger["self-hosted"]) changed.push(targetId);
        continue;
      }
      if ("self-hosted" in pausedTargets || "web" in pausedTargets) continue;
    } else if (targetId in pausedTargets) {
      continue;
    }
    const liveHash = ledger?.[targetId]?.hash ?? null;
    if (liveHash !== hourlyHashes[targetId]) {
      changed.push(targetId);
    }
  }
  return changed;
}

/** The first merged fix of a failed release that the commit does not contain. */
export function findMissingFix({ fixShas = "", sha, isAncestor }) {
  return fixShas
    .split(",")
    .filter(Boolean)
    .find((fix) => !isAncestor(fix, sha));
}

function assertCommitEligibleForRelease(repoRoot, sha) {
  execFileSync("git", ["merge-base", "--is-ancestor", sha, "origin/main"], {
    cwd: repoRoot,
    stdio: "inherit",
  });
  try {
    execFileSync(
      "git",
      ["cat-file", "-e", `${sha}:scripts/deploy/release/prepare-plan.mjs`],
      { cwd: repoRoot, stdio: "ignore" },
    );
  } catch {
    console.log(
      "::error::This revision predates the scheduled release pipeline. Choose a newer commit on main.",
    );
    process.exit(1);
  }
}

async function writePrecheckOutput(githubOutput, { shouldRun, sha }) {
  if (!githubOutput) return;
  await appendFile(
    githubOutput,
    `should_run=${shouldRun ? "true" : "false"}\nsha=${sha ?? ""}\n`,
  );
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const cadence = assertKnownCadence(process.env.CADENCE || "all");
  const rehearsal = process.env.REHEARSAL === "true";
  const requireCiPassed = process.env.REQUIRE_CI_PASSED === "true";
  const inputSha = (process.env.INPUT_SHA || "").trim();
  const selfHostedEnabled = process.env.MEMEX_SELF_HOSTED_ENABLED === "true";
  const ledgerFile = process.env.LEDGER_FILE;
  const githubOutput = process.env.GITHUB_OUTPUT;
  const summaryFile = process.env.GITHUB_STEP_SUMMARY;

  const ledger = await readLedger();
  if (ledgerFile) {
    await writeFile(ledgerFile, JSON.stringify(ledger, null, 2));
  }

  let sha = "";
  if (!rehearsal && requireCiPassed && !inputSha) {
    const commits = listMainCommits({ repoRoot: defaultRepoRoot });
    const selection = await selectReleaseCommit({
      commits,
      ledger,
      isAncestor: createGitIsAncestor(defaultRepoRoot),
    });
    if (!selection.sha) {
      console.log(`::notice::${selection.reason}`);
      if (summaryFile) {
        await appendFile(
          summaryFile,
          `## Release skipped\n\n${selection.reason}\n`,
        );
      }
      await writePrecheckOutput(githubOutput, { shouldRun: false, sha: "" });
      process.exit(0);
    }
    sha = selection.sha;
  } else {
    sha = git(defaultRepoRoot, [
      "rev-parse",
      "--verify",
      inputSha || "HEAD",
    ]).trim();
  }

  assertCommitEligibleForRelease(defaultRepoRoot, sha);

  const missingFix = findMissingFix({
    fixShas: process.env.FIX_SHAS,
    sha,
    isAncestor: createGitIsAncestor(defaultRepoRoot),
  });
  if (missingFix) {
    const message = `${sha.slice(0, 12)} does not contain ${missingFix.slice(0, 12)}, the fix of a failed release. A later release ships it after its CI on main passed.`;
    console.log(`::notice::${message}`);
    if (summaryFile) {
      await appendFile(summaryFile, `## Release skipped\n\n${message}\n`);
    }
    await writePrecheckOutput(githubOutput, { shouldRun: false, sha });
    process.exit(0);
  }

  if (!rehearsal && cadence === "hourly") {
    const ledgerCopy = structuredClone(ledger);
    let reconcileFailed = false;
    if (selfHostedEnabled && ledgerCopy["self-hosted"]) {
      try {
        const live = await liveDocument(fetch, false);
        const current = readStable(
          live,
          process.env.MEMEX_RELEASE_KEY_ID,
          process.env.MEMEX_RELEASE_PUBLIC_KEY,
        );
        reconcileLedger(ledgerCopy, current);
      } catch {
        reconcileFailed = true;
      }
    }

    if (!reconcileFailed) {
      const hourlyHashes = await computeHourlyTargetHashes({
        repoRoot: defaultRepoRoot,
        ref: sha,
      });
      const changed = findChangedHourlyTargets({
        hourlyHashes,
        ledger: ledgerCopy,
        pausedTargets: PAUSED_TARGETS,
        selfHostedEnabled,
      });

      if (changed.length === 0) {
        const message = `No hourly targets changed at ${sha.slice(0, 12)}; nothing to release.`;
        console.log(`::notice::${message}`);
        if (summaryFile) {
          await appendFile(summaryFile, `## Release skipped\n\n${message}\n`);
        }
        await writePrecheckOutput(githubOutput, { shouldRun: false, sha });
        process.exit(0);
      }

      if (changed.every((target) => MOBILE_OTA_TARGETS.has(target))) {
        const dailyStatus = await inspectDailyPhoneTests();
        const pauseResult = resolvePhoneTestPauses({ dailyStatus });
        if (changed.every((target) => target in pauseResult.paused)) {
          for (const warning of pauseResult.warnings) {
            console.log(`::warning::${warning}`);
          }
          if (summaryFile && pauseResult.summaryLines.length > 0) {
            await appendFile(
              summaryFile,
              formatPhonePauseSummary(pauseResult.summaryLines),
            );
          }
          console.log(
            `::notice::All changed hourly targets (${changed.join(", ")}) are paused by daily phone tests at ${sha.slice(0, 12)}; nothing to release.`,
          );
          await writePrecheckOutput(githubOutput, { shouldRun: false, sha });
          process.exit(0);
        }
      }
    }
  }

  await writePrecheckOutput(githubOutput, { shouldRun: true, sha });
}
