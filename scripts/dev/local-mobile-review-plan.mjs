// Pure decision, input-hashing, cache, device-selection and prerequisite helpers
// for scripts/dev/local-mobile-review.mjs.

import { mobileBuildOverrides } from "./mobile-build-overrides.mjs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import {
  MOBILE_APP_BUNDLE_PATHSPECS,
  MOBILE_WEB_PATHSPECS,
} from "../deploy/release/mobile-inputs.mjs";
import {
  mobileRoot,
  readShell,
  shellClosure,
} from "../deploy/release/mobile-closure.mjs";
import {
  computeNativeFingerprints,
  NATIVE_FINGERPRINT_CANDIDATE_PATHSPECS,
} from "../deploy/release/mobile-fingerprint.mjs";
import {
  onlyCommentsDiffer,
  readCode,
} from "./mobile-comment-only-changes.mjs";
import {
  androidOnly,
  PHONE_TEST_HELPERS,
  rules,
} from "./local-mobile-review-rules.mjs";

export { SHARE_SCENARIO_PATH } from "./local-mobile-review-rules.mjs";
const MOBILE_E2E_PATHSPECS = [
  "testing/e2e/mobile/**",
  ...PHONE_TEST_HELPERS,
  "scripts/dev/local-mobile-review*.mjs",
  "scripts/dev/mobile-*.mjs",
  "testing/e2e/page-objects/mobile/**",
  "testing/e2e/mobile.config.ts",
  "e2e.mobile.config.ts",
  "e2e.memex-mobile.config.ts",
];
export const CACHE_REL_DIR = ".cache/local-mobile-review";

export function sha256(...parts) {
  const hash = createHash("sha256");
  for (const part of parts) {
    hash.update(String(part ?? "\0none\0")).update("\0");
  }
  return hash.digest("hex");
}

function git(repoRoot, args) {
  return execFileSync("git", ["-c", "core.quotePath=false", ...args], {
    cwd: repoRoot,
    encoding: "utf8",
    maxBuffer: 1 << 28,
  });
}

function splitNull(text) {
  return text.split("\0").filter(Boolean);
}

/** Resolves the merge base commit against explicit ref, publish base, or origin/main. */
export function resolveMergeBase(repoRoot, env = process.env, explicitBase) {
  const candidateRef =
    explicitBase ||
    (env.PROJECT_PUBLISH_ROOT === repoRoot ? env.PROJECT_PUBLISH_BASE : "") ||
    env.MEMEX_PUBLISH_BASE ||
    "origin/main";
  const commit = git(repoRoot, [
    "rev-parse",
    "--verify",
    "--quiet",
    `${candidateRef}^{commit}`,
  ]).trim();
  if (!commit) {
    throw new Error(
      `Could not resolve base ref "${candidateRef}". Fetch origin/main or pass --base <ref>.`,
    );
  }
  const mergeBase = git(repoRoot, ["merge-base", "HEAD", commit]).trim();
  return { ref: candidateRef, commit: mergeBase || commit };
}

/** Lists committed, uncommitted, and untracked files changed since `baseCommit`. */
function listChangedFiles(repoRoot, baseCommit, pathspecs) {
  const diffed = splitNull(
    git(repoRoot, [
      "diff",
      "-z",
      "--name-only",
      "--no-renames",
      baseCommit,
      "--",
      ...pathspecs,
    ]),
  );
  const untracked = splitNull(
    git(repoRoot, [
      "ls-files",
      "-z",
      "--others",
      "--exclude-standard",
      "--",
      ...pathspecs,
    ]),
  );
  return [...new Set([...diffed, ...untracked])].sort();
}

/**
 * TypeScript files whose changes since `baseCommit` are only ordinary comments.
 * A new, deleted or moved file, another file mode and a link never count.
 */
function commentOnlyChanges(repoRoot, baseCommit, files) {
  const candidates = files.filter((file) => /\.tsx?$/.test(file));
  if (!candidates.length) return new Set();
  const fields = splitNull(
    git(repoRoot, [
      "diff",
      "-z",
      "--raw",
      "--no-renames",
      baseCommit,
      "--",
      ...candidates.map((file) => `:(literal)${file}`),
    ]),
  );
  const result = new Set();
  for (let index = 0; index < fields.length; index += 2) {
    const [oldMode, newMode, , , status] = fields[index].slice(1).split(" ");
    const file = fields[index + 1];
    if (status !== "M" || oldMode !== newMode || !oldMode.startsWith("100"))
      continue;
    const before = git(repoRoot, ["show", `${baseCommit}:${file}`]);
    const after = readFileSync(path.join(repoRoot, file), "utf8");
    if (onlyCommentsDiffer(file, before, after)) result.add(file);
  }
  return result;
}

/** Hashes the current working-tree state (tracked + modified + untracked) of pathspecs. */
export function hashPathspecs(repoRoot, pathspecs) {
  const hash = createHash("sha256");
  const staged = git(repoRoot, ["ls-files", "-s", "-z", "--", ...pathspecs]);
  hash.update(staged);
  const changed = splitNull(
    git(repoRoot, [
      "ls-files",
      "-m",
      "-o",
      "--exclude-standard",
      "-z",
      "--",
      ...pathspecs,
    ]),
  );
  for (const file of [...new Set(changed)].sort()) {
    hash.update(`\0file ${file}\0`);
    const abs = path.join(repoRoot, file);
    hash.update(existsSync(abs) ? readFileSync(abs) : "deleted");
  }
  return hash.digest("hex").slice(0, 24);
}

export function decideReviewMode({
  files,
  forceFull = false,
  nativeChanged = false,
  nativeChangedPlatforms = /** @type {string[]} */ ([]),
}) {
  const reasons = [...files];
  if (forceFull) reasons.push("--full");
  if (nativeChanged)
    reasons.push(
      `native fingerprint changed (${nativeChangedPlatforms.join(", ") || "native"})`,
    );
  const tests = new Set();
  let full = nativeChanged || forceFull;
  for (const file of files) {
    if (/^testing\/e2e\/mobile\/.*\.e2e\.ts$/.test(file)) {
      tests.add(file);
      continue;
    }
    const rule = rules.find(({ paths }) =>
      paths.some((pattern) => path.posix.matchesGlob(file, pattern)),
    );
    if (
      !rule ||
      (file.startsWith(`${mobileRoot}/`) && !/\.[cm]?[jt]sx?$/.test(file))
    ) {
      full = true;
      break;
    }
    for (const test of rule.tests) tests.add(test);
  }
  const scenarios = full ? [] : [...tests].sort();
  const mode = full ? "full" : scenarios.length ? "selected" : "skip";
  return {
    mode,
    scenarios,
    reason: reasons.length ? reasons.join(", ") : "no phone inputs changed",
  };
}

export function computePassKey({
  mode,
  scenarios,
  platforms,
  nativeFingerprints,
  bundleHash,
  mobileWebHash,
  mobileE2eHash,
  mobileE2eRaw = "",
}) {
  return sha256(
    "v3",
    mode,
    JSON.stringify(
      [...platforms]
        .sort()
        .map((platform) => [
          platform,
          nativeFingerprints[platform],
          typeof mobileE2eHash === "string"
            ? mobileE2eHash
            : mobileE2eHash[platform],
        ]),
    ),
    JSON.stringify([...scenarios].sort()),
    bundleHash,
    mobileWebHash,
    mobileE2eRaw,
  ).slice(0, 24);
}

export function platformPassKeys(inputs) {
  return Object.fromEntries(
    inputs.platforms.map((platform) => [
      platform,
      computePassKey({
        ...inputs,
        platforms: [platform],
        mobileE2eRaw: undefined,
      }),
    ]),
  );
}

/** Computes the build cache key for one platform's Release E2E app artifact. */
export function computeBuildKey({
  platform,
  nativeFingerprint,
  nativeKey = nativeFingerprint,
  bundleHash,
  baseUrl,
  publishableKeyHash,
}) {
  return sha256(
    "local-e2e-v2",
    platform,
    nativeKey,
    bundleHash,
    baseUrl,
    publishableKeyHash,
  ).slice(0, 24);
}

export function readPassCache(cacheDir) {
  const file = path.join(cacheDir, "passed.json");
  if (!existsSync(file)) return { passes: {} };
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    return {
      passes: parsed?.passes ?? {},
      platformPasses: parsed?.platformPasses ?? {},
      partial: parsed?.partial ?? {},
    };
  } catch {
    return { passes: {} };
  }
}

export function writePassRecord(
  cacheDir,
  passKey,
  record,
  current = readPassCache(cacheDir),
) {
  current.passes[passKey] = { ...record, passKey, passed: true };
  savePassCache(cacheDir, current);
}

export function savePassCache(cacheDir, current) {
  mkdirSync(cacheDir, { recursive: true });
  const file = path.join(cacheDir, "passed.json");
  const temp = `${file}.${process.pid}`;
  writeFileSync(temp, `${JSON.stringify(current, null, 2)}\n`);
  renameSync(temp, file);
}

function testHashes(repoRoot) {
  const files = splitNull(
    git(repoRoot, [
      "ls-files",
      "-z",
      "--cached",
      "--others",
      "--exclude-standard",
      "--",
      ...MOBILE_E2E_PATHSPECS,
    ]),
  );
  const shared = [];
  const android = [];
  for (const file of [...new Set(files)].sort()) {
    const absolute = path.join(repoRoot, file);
    if (!existsSync(absolute)) continue;
    const stat = lstatSync(absolute);
    const link = stat.isSymbolicLink() ? readlinkSync(absolute) : "";
    const bytes = readFileSync(absolute);
    const code = /\.tsx?$/.test(file)
      ? readCode(file, bytes.toString("utf8"))
      : null;
    const digest = createHash("sha256")
      .update(code ?? bytes)
      .digest("hex");
    (androidOnly.has(file) ? android : shared).push(
      file,
      link,
      String(stat.mode & 0o111),
      digest,
    );
  }
  const ios = sha256(...shared);
  return { ios, android: sha256(ios, ...android) };
}

export function hashReviewInputs(repoRoot) {
  const bundle = hashPathspecs(
    repoRoot,
    mobileBundlePathspecs(shellClosure(repoRoot)),
  );
  const overrides = mobileBuildOverrides(repoRoot);
  return {
    bundleHash: overrides.length
      ? sha256(bundle, ...overrides).slice(0, 24)
      : bundle,
    mobileWebHash: hashPathspecs(repoRoot, MOBILE_WEB_PATHSPECS),
    mobileE2eHash: testHashes(repoRoot),
    // Even a comment can move the file:line selectors of a running test.
    mobileE2eRaw: hashPathspecs(repoRoot, MOBILE_E2E_PATHSPECS),
  };
}

/** A partial pass has no exit code. Only a complete review can return zero. */
export async function finishPassedRun({
  repoRoot,
  cacheDir,
  passKey,
  mode,
  platforms,
  scenarios,
  platform,
  record,
  log,
  partial = undefined,
  interrupted = undefined,
}) {
  const inputs = {
    mode,
    scenarios,
    platforms,
    nativeFingerprints: await computeNativeFingerprints(repoRoot, platforms),
    ...hashReviewInputs(repoRoot),
  };
  interrupted?.throwIfAborted();
  if (computePassKey(inputs) !== passKey) {
    log(
      `FAIL: inputs changed during the ${mode} run. Run it again for the current files.`,
    );
    return 1;
  }
  const keys = platformPassKeys(inputs);
  const current = readPassCache(cacheDir);
  const key = keys[platform];
  if (partial) {
    (current.partial ??= {})[key] = partial;
    savePassCache(cacheDir, current);
    return null;
  }
  delete current.partial?.[key];
  const passes = (current.platformPasses ??= {});
  passes[keys[platform]] = { ...record, mode, platform, passed: true };
  log(`Passed ${mode} on ${platform}.`);
  if (!platforms.every((name) => passes[keys[name]]?.passed === true)) {
    savePassCache(cacheDir, current);
    return null;
  }
  const buildKeys = Object.fromEntries(
    platforms.map((name) => [name, passes[keys[name]].buildKey]),
  );
  writePassRecord(
    cacheDir,
    passKey,
    {
      head: record.head,
      baseCommit: record.baseCommit,
      finishedAt: record.finishedAt,
      mode,
      scenarios,
      platforms,
      buildKeys,
      platformKeys: keys,
    },
    current,
  );
  log(`PASS (${mode}, platforms: ${platforms.join(", ")}, key: ${passKey}).`);
  return 0;
}

export function appBinaryName(platform) {
  return platform === "ios" ? "Memex.app" : "memex.apk";
}

function parseRuntimeVersion(runtimeKey) {
  const match = /iOS-(\d+)-(\d+)/i.exec(runtimeKey);
  if (!match) return [0, 0];
  return [Number(match[1]), Number(match[2])];
}

/** iPhone simulators in order of preference: the newest iOS runtime first. */
export function iosCandidates(simctlJson, preferredUdid) {
  const entries = [];
  for (const [runtime, devices] of Object.entries(simctlJson?.devices ?? {})) {
    if (!runtime.toLowerCase().includes("ios")) continue;
    const [major, minor] = parseRuntimeVersion(runtime);
    for (const device of devices ?? []) {
      if (!device.isAvailable) continue;
      entries.push({ ...device, runtime, major, minor });
    }
  }
  if (preferredUdid) return entries.filter((d) => d.udid === preferredUdid);
  return entries
    .filter((d) => d.name.includes("iPhone"))
    .sort((a, b) => b.major - a.major || b.minor - a.minor);
}

// adb finds emulators on the even ports from 5554 to 5584. The first two are
// the defaults of Android Studio and other tools.
export function androidPortCandidates() {
  return Array.from({ length: 14 }, (_, index) => 5558 + index * 2);
}

/**
 * Picks the AVD to boot. One without the Play Store, because a Play image
 * updates its apps after a cold boot. `lockedAvds` run in an emulator that
 * does not share them (see `emulatorArgs`).
 *
 * @param {{ avds: string[], lockedAvds?: string[], preferredAvd?: string }} options
 */
export function selectAndroidAvd({ avds, lockedAvds = [], preferredAvd }) {
  if (avds.length === 0) return null;
  const usable = avds.filter((name) => !/play/i.test(name));
  const wanted =
    preferredAvd && avds.includes(preferredAvd)
      ? [preferredAvd]
      : usable.length > 0
        ? usable
        : avds;
  const avd = wanted.find((name) => !lockedAvds.includes(name));
  if (!avd) {
    throw new Error(
      `Another program runs ${wanted.join(" and ")}, so this review cannot start an emulator. Stop one, or create another AVD.`,
    );
  }
  return avd;
}

/** A deleted shared file counts while the app still imports it. */
export function filesInMobileApp(files, { files: closure, missing }) {
  const shared = new Set(closure);
  return files.filter(
    (file) =>
      file.startsWith(`${mobileRoot}/`) ||
      shared.has(file) ||
      missing.has(file),
  );
}

/** Pathspecs of what the app bundle reads, without unrelated shared code. */
function mobileBundlePathspecs(closure) {
  return [
    // Keep git ls-files at the root. With only mobile paths, Git can strip
    // the common prefix from the exclusion globs and omit the entire bundle.
    ":(literal).git",
    `${mobileRoot}/tsconfig.json`,
    `${mobileRoot}/scripts/**`,
    "scripts/build-tools/release-version.mjs",
    ...MOBILE_APP_BUNDLE_PATHSPECS.filter(
      (spec) => spec.startsWith(`${mobileRoot}/`) || spec.startsWith(":("),
    ),
    ...closure,
  ];
}

/**
 * The changed files that can make the mobile review build an app and start a
 * simulator, without files that got only other comments. It computes no
 * fingerprint, so a native input counts even when the review later finds the
 * same fingerprint.
 */
export function mobileReviewInputs(repoRoot, baseCommit) {
  if (!existsSync(path.join(repoRoot, mobileRoot))) {
    return [];
  }
  const changed = (pathspecs) =>
    listChangedFiles(repoRoot, baseCommit, pathspecs);
  const files = [
    ...new Set([
      ...filesInMobileApp(
        changed([`:(exclude)${mobileRoot}/**`]),
        readShell(repoRoot),
      ),
      ...changed([
        ...mobileBundlePathspecs([]),
        ...MOBILE_WEB_PATHSPECS,
        ":(exclude,glob)**/*.md",
      ]),
      ...changed([
        ...MOBILE_E2E_PATHSPECS,
        ...NATIVE_FINGERPRINT_CANDIDATE_PATHSPECS,
      ]),
    ]),
  ]
    .filter(
      (file) =>
        !file.endsWith(".e2e.ts") || existsSync(path.join(repoRoot, file)),
    )
    .sort();
  const commentOnly = commentOnlyChanges(repoRoot, baseCommit, files);
  return files.filter((file) => !commentOnly.has(file));
}

function extractEnvValue(text, key) {
  return new RegExp(`^${key}=(.*)$`, "m")
    .exec(text)?.[1]
    ?.trim()
    .replace(/^(['"])(.*)\1$/, "$2");
}

export function readNamespaceKeysStatus(namespaceHome) {
  const providerKeysPath = path.join(namespaceHome, "provider-keys.env");
  const envPath = path.join(namespaceHome, ".env");
  const combined =
    (existsSync(providerKeysPath)
      ? readFileSync(providerKeysPath, "utf8")
      : "") +
    "\n" +
    (existsSync(envPath) ? readFileSync(envPath, "utf8") : "");
  const missing = [];
  if (!extractEnvValue(combined, "STRIPE_SECRET_KEY")) {
    missing.push("STRIPE_SECRET_KEY");
  }
  const publishableKey = extractEnvValue(combined, "MEMEX_PUBLISHABLE_KEY");
  return { missing, publishableKey };
}

/**
 * Validates prerequisites needed before running mobile E2E tests and returns a
 * list of human-actionable error messages (empty when everything is ready).
 *
 * @param {{
 *   namespace: string,
 *   namespaceInfo: { baseUrl: string, portOffset?: number } | null,
 *   namespaceReachable: boolean,
 *   namespaceKeyStatus: { missing: string[], publishableKey?: string } | null,
 *   webBuildStale: boolean,
 *   hasE2eBin: boolean,
 *   hasAgentDeviceBin: boolean,
 *   hasIosSimulator: boolean,
 *   preferredIosUdid?: string,
 *   isMacOs: boolean,
 *   primaryProgramCacheHint?: string,
 * }} options
 */
export function validatePrerequisites({
  namespace,
  namespaceInfo,
  namespaceReachable,
  namespaceKeyStatus,
  webBuildStale,
  hasE2eBin,
  hasAgentDeviceBin,
  hasIosSimulator,
  preferredIosUdid,
  isMacOs,
  primaryProgramCacheHint,
}) {
  const errors = [];
  if (!hasE2eBin || !hasAgentDeviceBin) {
    errors.push(
      "Missing E2E runner binaries (node_modules/.bin/e2e or node_modules/.bin/agent-device). Run `pnpm install`.",
    );
  }
  if (!isMacOs) {
    errors.push(
      "Local mobile review requires macOS with Xcode iOS Simulator support.",
    );
  } else if (!hasIosSimulator) {
    errors.push(
      preferredIosUdid
        ? `No available iOS simulator with UDID ${preferredIosUdid}. Check \`xcrun simctl list devices available\` or unset E2E_MOBILE_DEVICE_ID.`
        : "No available iPhone simulator found. Install an iOS Simulator runtime in Xcode (Settings -> Components) or create one with `xcrun simctl create`.",
    );
  }
  const cacheFlag = primaryProgramCacheHint
    ? ` --cache-dir ${primaryProgramCacheHint}`
    : "";
  if (!namespaceInfo) {
    errors.push(
      `Isolated E2E namespace "${namespace}" does not exist (.cache/e2e/${namespace}/namespace.json is missing).\n` +
        `  Start one with:\n` +
        `    pnpm run e2e:ns up ${namespace} --port-offset 1200${cacheFlag}\n` +
        `  (Or set MEMEX_MOBILE_REVIEW_NAMESPACE=<ns> to an existing running E2E namespace; never use the developer stack from \`pnpm run memex:dev\`.)`,
    );
  } else {
    if (!namespaceReachable) {
      errors.push(
        `Isolated E2E namespace "${namespace}" is not running (${namespaceInfo.baseUrl}/runtime-config.js did not respond).\n` +
          `  Start it with:\n` +
          `    pnpm run e2e:ns up ${namespace} --port-offset ${namespaceInfo.portOffset ?? 1200}`,
      );
    }
    if (namespaceKeyStatus?.missing?.length) {
      errors.push(
        `E2E namespace "${namespace}" is missing ${namespaceKeyStatus.missing.join(", ")} in .cache/e2e/${namespace}/provider-keys.env.\n` +
          `  Add test keys and restart the namespace:\n` +
          `    grep '^STRIPE_SECRET_KEY=' server/.env.local >> .cache/e2e/${namespace}/provider-keys.env\n` +
          `    pnpm run e2e:ns down ${namespace} && pnpm run e2e:ns up ${namespace} --port-offset ${namespaceInfo.portOffset ?? 1200}`,
      );
    }
    if (!namespaceKeyStatus?.publishableKey) {
      errors.push(
        `E2E namespace "${namespace}" has no MEMEX_PUBLISHABLE_KEY in .cache/e2e/${namespace}/.env. Recreate it with \`pnpm run e2e:ns up ${namespace} --port-offset ${namespaceInfo.portOffset ?? 1200}\`.`,
      );
    }
    if (webBuildStale) {
      errors.push(
        `E2E namespace "${namespace}" is serving an older web build than your working tree.\n` +
          `  Update it before running mobile review:\n` +
          `    pnpm run e2e:ns build --web && pnpm run e2e:ns refresh ${namespace}`,
      );
    }
  }
  return errors;
}
