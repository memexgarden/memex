import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { primaryCheckout } from "../../testing/e2e/scripts/primary-checkout.mjs";
import {
  appNamespace,
  shareableNamespace,
} from "../../testing/e2e/mobile/scripts/app-namespace.mjs";
import {
  androidSdk,
  embeddedFile,
} from "../../testing/e2e/mobile/scripts/swap-bundle.mjs";
import { mobileRoot } from "../deploy/release/mobile-closure.mjs";
import {
  hashPathspecs,
  sha256,
  hashReviewInputs,
} from "./local-mobile-review-plan.mjs";

function toolVersions(platform) {
  const run = (cmd, ...args) =>
    execFileSync(cmd, args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  if (platform === "ios")
    return [
      run("xcodebuild", "-version"),
      run("xcrun", "--sdk", "iphonesimulator", "--show-sdk-build-version"),
      run("pod", "--version"),
    ];
  const sdk = androidSdk();
  const packages = ["build-tools", "platforms", "ndk", "cmake"].flatMap(
    (group) => {
      const dir = path.join(sdk, group);
      if (!existsSync(dir)) return [];
      return readdirSync(dir)
        .sort()
        .flatMap((name) => {
          const file = path.join(dir, name, "source.properties");
          return existsSync(file)
            ? [group, name, readFileSync(file, "utf8")]
            : [];
        });
    },
  );
  return [run("java", "--version"), ...packages];
}

export function nativeBuildKey(
  { repoRoot, platform, nativeFingerprint },
  versions = toolVersions(platform),
) {
  const version = JSON.parse(
    readFileSync(path.join(repoRoot, "config/release-version.json"), "utf8"),
  ).mobileApp[platform];
  const files = hashPathspecs(repoRoot, [
    "pnpm-lock.yaml",
    "pnpm-workspace.yaml",
    "patches/**",
    "scripts/build-tools/release-version.mjs",
    "testing/e2e/mobile/scripts/build-app.mjs",
    "testing/e2e/mobile/scripts/swap-bundle.mjs",
    "testing/e2e/mobile/scripts/app-namespace.mjs",
    "testing/e2e/mobile/scripts/android-e2e-cleartext.init.gradle",
    mobileRoot + "/app.config.ts",
    mobileRoot + "/app.base.json",
    mobileRoot + "/scripts/**",
    mobileRoot + "/plugins/**",
    mobileRoot + "/fingerprint.config.js",
  ]);
  return sha256(
    "review-only-v1",
    platform,
    nativeFingerprint,
    files,
    JSON.stringify(version),
    process.arch,
    process.version,
    ...versions,
  );
}

export function sharedInputs({
  repoRoot,
  namespace,
  platform,
  nativeFingerprint,
  baseUrl,
  publishableKeyHash,
}) {
  const { origin, publishableKey } = appNamespace(repoRoot, namespace);
  if (
    !shareableNamespace(baseUrl, publishableKey) ||
    !shareableNamespace(origin.href, publishableKey) ||
    origin.origin !== new URL(baseUrl).origin ||
    sha256(publishableKey).slice(0, 16) !== publishableKeyHash ||
    !nativeFingerprint ||
    [".env", ".env.local"].some((name) =>
      existsSync(path.join(repoRoot, mobileRoot, name)),
    ) ||
    Object.keys(process.env).some((name) =>
      /^(EXPO_PUBLIC_|EXPO_MOBILE_|EXPO_UPDATES_|EAS_|MOBILE_LOCAL_BACKEND_HOST|ORG_GRADLE_PROJECT_|RCT_|USE_HERMES)/.test(
        name,
      ),
    )
  )
    return null;

  const project = sha256(primaryCheckout(repoRoot)).slice(0, 16);
  return {
    root: path.join(
      os.homedir(),
      ".cache/memex-mobile-builds",
      project,
      platform,
    ),
    nativeKey: nativeBuildKey({ repoRoot, platform, nativeFingerprint }),
  };
}

// A build can take minutes. Do not publish it under a key from before an edit.
export function matchesBuild(input, nativeKey, appPath) {
  const {
    platform,
    repoRoot,
    nativeFingerprint,
    bundleHash,
    publishableKeyHash,
    baseUrl,
  } = input;
  const { extra } = JSON.parse(embeddedFile(appPath, platform, "app.config"));
  return (
    shareableNamespace(extra.memexPublicOrigin, extra.memexPublishableKey) &&
    extra.memexPublicOrigin === new URL(baseUrl).origin &&
    sha256(extra.memexPublishableKey).slice(0, 16) === publishableKeyHash &&
    embeddedFile(appPath, platform, "fingerprint") === nativeFingerprint &&
    hashReviewInputs(repoRoot).bundleHash === bundleHash &&
    sharedInputs(input)?.nativeKey === nativeKey
  );
}
