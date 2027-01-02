#!/usr/bin/env node
// Builds a Release simulator app (iOS) or emulator APK (Android) of the Memex
// mobile shell that opens one E2E namespace stack.
//
// The namespace's public origin and publishable key are baked in as the app's
// default instance, so the first launch talks only to the isolated stack and
// never to the developer's default ports. A Release build bundles its
// JavaScript, so no Metro server runs during tests.
//
// Usage: node testing/e2e/mobile/scripts/build-app.mjs <namespace> [ios|android] [--jobs N]
// Output: .cache/e2e/<namespace>-app/<platform>/
//
// iOS builds use their own Xcode DerivedData folder per namespace
// (.cache/e2e/<namespace>-app/ios-derived-data), so builds for two namespaces
// can run at once, and never clean it (Expo's default keeps the build cache):
// a warm rebuild compiles only what changed. Xcode jobs: --jobs N, else
// MEMEX_MOBILE_BUILD_JOBS, else 3 locally or 6 in CI.
//
// --swap-bundle replaces the embedded JavaScript and Expo data, then signs
// the test app again. It uses the app in the output folder by default.
// A source namespace copies its app first.

import { appNamespace } from "./app-namespace.mjs";
import { androidBuildTools, swapBundle } from "./swap-bundle.mjs";
import { execFileSync, spawn } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../..",
);
const mobileRoot = path.join(repoRoot, "client/touchpoints/mobile");
const cliArgs = process.argv.slice(2);
const jobsFlag = cliArgs.indexOf("--jobs");
const jobs = jobsFlag === -1 ? undefined : cliArgs.splice(jobsFlag, 2)[1];
const swapFlag = cliArgs.indexOf("--swap-bundle");
const swapFrom =
  swapFlag === -1
    ? undefined
    : cliArgs[swapFlag + 1] && !cliArgs[swapFlag + 1].startsWith("--")
      ? cliArgs.splice(swapFlag, 2)[1]
      : (cliArgs.splice(swapFlag, 1), null);
const outputDirFlag = cliArgs.indexOf("--output-dir");
const explicitOutputDir =
  outputDirFlag === -1 ? undefined : cliArgs.splice(outputDirFlag, 2)[1];
const [namespace, platform = "ios"] = cliArgs;
if (!namespace || (platform !== "ios" && platform !== "android")) {
  console.error(
    "Usage: build-app.mjs <namespace> [ios|android] [--jobs N] [--output-dir <dir>] [--swap-bundle [<from-namespace>]]",
  );
  process.exit(2);
}
const { origin, publishableKey } = appNamespace(repoRoot, namespace);
const outputDir = explicitOutputDir
  ? path.resolve(repoRoot, explicitOutputDir)
  : path.join(repoRoot, ".cache/e2e", `${namespace}-app`, platform);
mkdirSync(outputDir, { recursive: true });

const env = {
  ...process.env,
  MEMEX_PUBLIC_ORIGIN: origin.origin,
  MEMEX_PUBLISHABLE_KEY: publishableKey,
  EXPO_PUBLIC_MEMEX_PUBLISHABLE_KEY: publishableKey,
  EXPO_PUBLIC_MEMEX_WEB_PORT: origin.port,
  // A Release iOS app compares its version with the live App Store and covers
  // itself with "App Update Required" when the store is newer. Tests must not
  // depend on what the store offers, so this build is newer than any release.
  ...(platform === "ios" && { EXPO_MOBILE_APP_VERSION_OVERRIDE: "9999.0.0" }),
  MEMEX_MOBILE_BUILD_JOBS:
    jobs ?? process.env.MEMEX_MOBILE_BUILD_JOBS ?? (process.env.CI ? "6" : "3"),
};

if (swapFrom !== undefined) {
  const name = platform === "ios" ? "Memex.app" : "memex.apk";
  const app = path.join(outputDir, name);
  if (swapFrom) {
    const source = path.join(
      repoRoot,
      ".cache/e2e",
      swapFrom + "-app",
      platform,
      name,
    );
    if (source !== app) {
      rmSync(app, { recursive: true, force: true });
      execFileSync("cp", ["-cR", source, app]);
    }
  }
  const { LOCAL_BACKEND_ENV_PROFILE, withEnvProfile } = await import(
    path.join(mobileRoot, "scripts/env-profile.mjs")
  );
  const bundleEnv = withEnvProfile({
    env: { ...env, EXPO_MOBILE_APP_PLATFORM: platform },
    cwd: mobileRoot,
    profile: LOCAL_BACKEND_ENV_PROFILE,
  });
  if (platform === "android") disablePurchases(bundleEnv);
  swapBundle({
    app,
    mobileRoot,
    platform,
    env: bundleEnv,
    tools: platform === "android" ? androidBuildTools() : undefined,
  });
  console.log(`[mobile-e2e] Replaced the bundle in ${app}`);
} else if (platform === "ios") {
  const child = spawn(
    process.execPath,
    [
      "scripts/run-expo-command.mjs",
      "--local-backend",
      "run:ios",
      "--configuration",
      "Release",
      "--device",
      "generic",
      "--output",
      outputDir,
    ],
    {
      cwd: mobileRoot,
      env: {
        ...env,
        // CocoaPods stops without a UTF-8 locale, and agent shells have none.
        LANG: "en_US.UTF-8",
        LC_ALL: "en_US.UTF-8",
        // Read by scripts/build-tools/xcodebuild.
        MEMEX_MOBILE_DERIVED_DATA_PATH: path.join(
          repoRoot,
          ".cache/e2e",
          `${namespace}-app`,
          "ios-derived-data",
        ),
        // The simulators run on this Mac, so one architecture is enough.
        MEMEX_MOBILE_BUILD_ARCHS: process.arch === "arm64" ? "arm64" : "x86_64",
      },
      stdio: "inherit",
    },
  );
  child.on("exit", (code) => {
    if (code !== 0) process.exit(code ?? 1);
    const app = readdirSync(outputDir).find((name) => name.endsWith(".app"));
    console.log(
      `[mobile-e2e] App: ${path.join(outputDir, app ?? "<missing>")}`,
    );
  });
} else {
  // Android: Gradle directly, with the same local-backend env profile that
  // run-expo-command.mjs applies, plus an init script that lets this E2E
  // build reach the namespace over http://localhost (a release APK refuses
  // cleartext otherwise). Nothing is installed; the test run installs it.
  const { LOCAL_BACKEND_ENV_PROFILE, withEnvProfile } = await import(
    path.join(mobileRoot, "scripts/env-profile.mjs")
  );
  const { withMobileBuildResourceLimits } = await import(
    path.join(mobileRoot, "scripts/build-resource-limits.mjs")
  );
  const gradleEnv = withMobileBuildResourceLimits(
    withEnvProfile({
      env: {
        // The local emulators are arm64 (Apple silicon); one ABI keeps
        // the native build short.
        ORG_GRADLE_PROJECT_reactNativeArchitectures: "arm64-v8a",
        ...env,
        EXPO_MOBILE_APP_PLATFORM: "android",
      },
      cwd: mobileRoot,
      profile: LOCAL_BACKEND_ENV_PROFILE,
    }),
  );
  disablePurchases(gradleEnv);
  const initScript = path.join(
    repoRoot,
    "testing/e2e/mobile/scripts/android-e2e-cleartext.init.gradle",
  );
  if (!existsSync(path.join(mobileRoot, "android/gradlew"))) {
    // Fresh worktrees and CI checkouts have no prebuilt android/ folder yet.
    execFileSync(
      process.execPath,
      [
        "scripts/run-expo-command.mjs",
        "--local-backend",
        "prebuild",
        "--platform",
        "android",
        "--no-install",
      ],
      { cwd: mobileRoot, env: gradleEnv, stdio: "inherit" },
    );
  }
  const child = spawn(
    "./gradlew",
    [
      // The env is baked into the JS bundle, but it is no Gradle input:
      // rebuild the bundle so this namespace's values replace any older ones.
      "app:createBundleReleaseJsAndAssets",
      "--rerun",
      "app:assembleRelease",
      ...(process.env.CI
        ? []
        : ["--max-workers", gradleEnv.MEMEX_MOBILE_BUILD_JOBS]),
      "--init-script",
      initScript,
    ],
    { cwd: path.join(mobileRoot, "android"), env: gradleEnv, stdio: "inherit" },
  );
  child.on("exit", (code) => {
    if (code !== 0) process.exit(code ?? 1);
    const apk = path.join(outputDir, "memex.apk");
    copyFileSync(
      path.join(
        mobileRoot,
        "android/app/build/outputs/apk/release/app-release.apk",
      ),
      apk,
    );
    console.log(`[mobile-e2e] APK: ${apk}`);
  });
}

function disablePurchases(env) {
  // A release APK closes after sign-in with a RevenueCat test key.
  env.EXPO_PUBLIC_REVENUECAT_ANDROID_API_KEY = "";
  env.EXPO_PUBLIC_REVENUECAT_API_KEY = "";
}
