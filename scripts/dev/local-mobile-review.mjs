#!/usr/bin/env node
/* oxlint-disable no-console -- Local review progress and results go to the terminal. */
// Local mobile review. pr:ship and pr:push run it before anything goes to
// GitHub or to the agent review, and `ci:local:project` ends with it.

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { primaryCheckoutProgramCache } from "../../testing/e2e/scripts/primary-checkout.mjs";
import {
  checkShareReceptorPaths,
  formatShareReceptorViolations,
} from "../checks/check-share-receptor-paths.mjs";
import { checkReleaseNotes } from "../deploy/release/check-release-notes.mjs";
import {
  compareNativeFingerprintsAgainstBase,
  computeNativeFingerprints,
} from "../deploy/release/mobile-fingerprint.mjs";
import {
  CACHE_REL_DIR,
  computePassKey,
  decideReviewMode,
  finishPassedRun,
  hashReviewInputs,
  iosCandidates,
  mobileReviewInputs,
  platformPassKeys,
  readNamespaceKeysStatus,
  readPassCache,
  resolveMergeBase,
  savePassCache,
  sha256,
  validatePrerequisites,
} from "./local-mobile-review-plan.mjs";
import {
  detectAndroidAvd,
  ensureAppBuild,
  listSimulators,
  preferredIosUdid,
  runMobileE2e,
} from "./local-mobile-review-runner.mjs";
import { scheduleExclusiveJob } from "./exclusive-job.mjs";

const repoRoot = fileURLToPath(new URL("../..", import.meta.url));
const cacheDir = path.join(repoRoot, CACHE_REL_DIR);
const e2eBin = path.join(repoRoot, "node_modules/.bin/e2e");
const agentDeviceBin = path.join(repoRoot, "node_modules/.bin/agent-device");

function log(line) {
  console.log(`[local-mobile-review] ${line}`);
}

async function isNamespaceReachable(baseUrl) {
  try {
    const response = await fetch(new URL("/runtime-config.js", baseUrl), {
      signal: AbortSignal.timeout(3_000),
    });
    await response.arrayBuffer();
    return response.ok;
  } catch {
    return false;
  }
}

async function isNamespaceWebStale(namespaceInfo) {
  try {
    const { partInputHash, readBuildState } = await import(
      path.join(repoRoot, "testing/e2e/scripts/namespace-build.mjs")
    );
    const installedDir = namespaceInfo?.parts?.web;
    if (typeof installedDir !== "string" || !installedDir) return false;
    const state = await readBuildState();
    const builtWeb = state?.parts?.web;
    if (!builtWeb || builtWeb.dir !== installedDir) return true;
    const currentHash = await partInputHash("web");
    if (builtWeb.hash === currentHash) return false;
    // pnpm scripts use .nvmrc's Node version; avoid false staleness if the
    // caller invoked this script with a different shell Node binary.
    const nvmrcPath = path.join(repoRoot, ".nvmrc");
    if (existsSync(nvmrcPath)) {
      const nvmrcVersion = `v${readFileSync(nvmrcPath, "utf8").trim().replace(/^v/, "")}`;
      if (nvmrcVersion !== process.version) {
        const { buildInputHash, buildParts } = await import(
          path.join(repoRoot, "testing/e2e/scripts/build-inputs.ts")
        );
        const part = buildParts.web;
        const nvmrcHash = await buildInputHash({
          repoRoot,
          prefix: `schema 1\0node ${nvmrcVersion}\0`,
          paths: part.paths,
          ignoredFiles: part.ignoredFiles,
          envNames: part.envNames,
          envPrefixes: part.envPrefixes,
        });
        if (builtWeb.hash === nvmrcHash) return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}

async function main() {
  const { values } = parseArgs({
    options: {
      base: { type: "string" },
      full: { type: "boolean", default: false },
      fresh: { type: "boolean", default: false },
      "dry-run": { type: "boolean", default: false },
    },
  });

  const fresh =
    values.full ||
    values.fresh ||
    process.env.MEMEX_MOBILE_REVIEW_FRESH === "1";
  const plan = await planReview(values);
  if (!plan) return;
  if (!fresh && !missingPlatforms(plan).length) return;

  // Both app builds and both suites take more than an hour on a busy computer.
  // When its turn comes, this script starts again and makes a new plan.
  scheduleExclusiveJob(120);
  if (fresh) clearPasses(plan.platformKeys);
  await runReview(plan, missingPlatforms(plan));
}

function clearPasses(platformKeys) {
  const cache = readPassCache(cacheDir);
  if (!cache.platformPasses) return;
  for (const key of Object.values(platformKeys))
    delete cache.platformPasses[key];
  for (const [key, pass] of Object.entries(cache.passes)) {
    if (
      Object.entries(platformKeys).some(
        ([name, value]) => pass.platformKeys?.[name] === value,
      )
    ) {
      delete cache.passes[key];
    }
  }
  savePassCache(cacheDir, cache);
}

function missingPlatforms({ platforms, platformKeys, decision }) {
  const { platformPasses } = readPassCache(cacheDir);
  const pending = platforms.filter(
    (platform) => platformPasses?.[platformKeys[platform]]?.passed !== true,
  );
  if (!pending.length)
    log(
      `Reusing cached ${decision.mode} mobile pass for ${platforms.join(", ")}.`,
    );
  return pending;
}

async function planReview(values) {
  const receptorCheck = checkShareReceptorPaths({ root: repoRoot });
  if (receptorCheck.violations.length > 0) {
    console.error(formatShareReceptorViolations(receptorCheck.violations));
    process.exit(1);
  }

  const base = resolveMergeBase(repoRoot, process.env, values.base);
  const files = mobileReviewInputs(repoRoot, base.commit);
  const nativeComparison = await compareNativeFingerprintsAgainstBase({
    repoRoot,
    baseCommit: base.commit,
  });

  const decision = decideReviewMode({
    files,
    forceFull: values.full,
    nativeChanged: nativeComparison.changed,
    nativeChangedPlatforms: nativeComparison.changedPlatforms,
  });

  if (decision.mode === "skip") {
    log(
      `Skipped mobile E2E (${decision.reason} since ${base.ref} @ ${base.commit.slice(0, 12)}).`,
    );
    return;
  }

  const tests = decision.scenarios.map((file) =>
    path.basename(file, ".e2e.ts"),
  );
  log(`Tests: ${tests.join(", ") || "full suite"}. Inputs: ${decision.reason}`);
  if (nativeComparison.changed) {
    const notesResult = await checkReleaseNotes({
      repoRoot,
      baseRef: base.commit,
      nativeFingerprintChanged: true,
      changedPlatforms: nativeComparison.changedPlatforms,
    });
    if (!notesResult.ok) {
      console.error(notesResult.message);
      process.exit(1);
    }
    log(notesResult.message);
  }

  const androidAvd = detectAndroidAvd();
  const platforms = androidAvd ? ["ios", "android"] : ["ios"];
  if (!androidAvd) {
    log("No Android AVD available; running iOS only.");
  }

  const nativeFingerprints =
    nativeComparison.current ??
    (await computeNativeFingerprints(repoRoot, ["ios", "android"]));
  const inputHashes = hashReviewInputs(repoRoot);
  const { bundleHash } = inputHashes;
  const inputs = {
    mode: decision.mode,
    scenarios: decision.scenarios,
    platforms,
    nativeFingerprints,
    ...inputHashes,
  };
  const passKey = computePassKey(inputs);

  if (values["dry-run"]) {
    log(
      `Mode: ${decision.mode} (${decision.reason}); platforms: ${platforms.join(", ")}; passKey: ${passKey}`,
    );
    return;
  }

  return {
    decision,
    base,
    androidAvd,
    platforms,
    nativeFingerprints,
    bundleHash,
    platformKeys: platformPassKeys(inputs),
    passKey,
  };
}

async function runReview(
  {
    decision,
    base,
    androidAvd,
    platforms,
    nativeFingerprints,
    bundleHash,
    passKey,
  },
  pending,
) {
  // Missing setup fails with the command that fixes it; it never skips.
  const namespace =
    process.env.MEMEX_MOBILE_REVIEW_NAMESPACE?.trim() ||
    process.env.E2E_NAMESPACE?.trim() ||
    "mobile";
  const namespaceHome = path.join(repoRoot, ".cache/e2e", namespace);
  const namespaceFile = path.join(namespaceHome, "namespace.json");
  const namespaceInfo = existsSync(namespaceFile)
    ? JSON.parse(readFileSync(namespaceFile, "utf8"))
    : null;
  const namespaceReachable = namespaceInfo
    ? await isNamespaceReachable(namespaceInfo.baseUrl)
    : false;
  const namespaceKeyStatus = namespaceInfo
    ? readNamespaceKeysStatus(namespaceHome)
    : null;
  const webBuildStale =
    namespaceInfo && namespaceReachable
      ? await isNamespaceWebStale(namespaceInfo)
      : false;

  const prereqErrors = validatePrerequisites({
    namespace,
    namespaceInfo,
    namespaceReachable,
    namespaceKeyStatus,
    webBuildStale,
    hasE2eBin: existsSync(e2eBin),
    hasAgentDeviceBin: existsSync(agentDeviceBin),
    hasIosSimulator:
      iosCandidates(listSimulators(), preferredIosUdid).length > 0,
    preferredIosUdid,
    isMacOs: process.platform === "darwin",
    primaryProgramCacheHint: primaryCheckoutProgramCache(repoRoot),
  });
  if (prereqErrors.length > 0) {
    console.error(
      `Local mobile review (${decision.mode}: ${decision.reason}) cannot start:\n\n` +
        prereqErrors.map((err) => `- ${err}`).join("\n\n"),
    );
    process.exitCode = 1;
    return;
  }

  const publishableKeyHash = sha256(namespaceKeyStatus.publishableKey).slice(
    0,
    16,
  );
  let complete = false;
  for (const platform of platforms) {
    if (!pending.includes(platform)) {
      log(`Reusing cached ${decision.mode} mobile pass for ${platform}.`);
      continue;
    }
    let built;
    let code;
    try {
      built = await ensureAppBuild({
        repoRoot,
        cacheDir,
        mode: decision.mode,
        namespace,
        platform,
        nativeFingerprint: nativeFingerprints[platform],
        bundleHash,
        baseUrl: namespaceInfo.baseUrl,
        publishableKeyHash,
      });
      code = await runMobileE2e({
        repoRoot,
        e2eBin,
        agentDeviceBin,
        namespace,
        platform,
        appPath: built.appPath,
        scenarios: decision.scenarios,
        androidAvd,
      });
    } catch (error) {
      if (error.name === "AbortError") throw error;
      console.error(`[local-mobile-review] ${error.message}`);
      process.exitCode ||= 1;
      continue;
    }
    if (code !== 0) {
      console.error(
        `[local-mobile-review] ${platform} ${decision.mode} mobile E2E failed (exit ${code}).`,
      );
      process.exitCode ||= code;
      continue;
    }

    const head = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: repoRoot,
      encoding: "utf8",
    }).trim();
    const status = await finishPassedRun({
      repoRoot,
      cacheDir,
      passKey,
      mode: decision.mode,
      scenarios: decision.scenarios,
      platforms,
      platform,
      record: {
        head,
        baseCommit: base.commit,
        buildKey: built.buildKey,
        finishedAt: new Date().toISOString(),
      },
      log,
    });
    if (status === null) continue;
    if (status !== 0) {
      process.exitCode = status;
      return;
    }
    complete = true;
  }
  if (!process.exitCode && !complete) {
    throw new Error("Missing a platform pass for the current review.");
  }
}

if (
  process.argv[1] &&
  realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
) {
  await main();
}
