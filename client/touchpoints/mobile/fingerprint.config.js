/* oxlint-disable typescript/no-require-imports, no-undef -- Expo loads this file as CommonJS. */
const fs = require("node:fs");
const path = require("node:path");
const { dependencies } = require("./package.json");

// Expo hashes a package by its package.json, which a pnpm patch does not
// change. Without these, a patch of native code would never reach the stores.
// JavaScript counts too, because config plugins and Codegen make native code.
const patchesDir = "../../../patches";
const appPatches = fs
  .globSync("*.patch", { cwd: path.join(__dirname, patchesDir) })
  .filter(
    (file) =>
      file.slice(0, file.lastIndexOf("@")).replace("__", "/") in dependencies,
  )
  .sort()
  .map((file) => ({
    type: "file",
    filePath: `${patchesDir}/${file}`,
    reasons: ["pnpmPatch"],
  }));

const config = {
  preset: "balanced",
  // Keep CI, local review, and expo-updates managed-workflow fingerprinting aligned
  // regardless of prebuilt native folders, local caches, signing material, or tests.
  ignorePaths: [
    "android/**/*",
    "ios/**/*",
    "**/.expo/**/*",
    "**/dist/**/*",
    "**/web-build/**/*",
    "**/coverage/**/*",
    "**/.turbo/**/*",
    "**/.cache/**/*",
    "**/*.tsbuildinfo",
    ".local-ios-build-number",
    ".local-ios-podfile-sha256",
    ".env*",
    "credentials.json",
    "credentials/**/*",
    ".secrets/**/*",
    "keys/**/*",
    "**/*.pem",
    "**/*.p8",
    "**/*.p12",
    "**/*.jks",
    "**/*.key",
    "**/*.mobileprovision",
    "**/*.orig.*",
    "**/.metro-health-check*",
    "**/.cursor/**/*",
    "**/.vscode/**/*",
    "**/__tests__/**/*",
    "**/*.test.*",
    "**/*.spec.*",
    "docs/**/*",
    "store-listings/**/*",
    "fastlane/**/*",
    "README.md",
  ],
  // Extends the balanced preset skips: scripts, .gitignore, and env-populated extra
  // runtime values do not change native code, while native plugins and assets stay hashed.
  sourceSkips: [
    "ExpoConfigVersions",
    "ExpoConfigRuntimeVersionIfString",
    "ExpoConfigExtraSection",
    "PackageJsonScriptsAll",
    "GitIgnore",
    "EasJson",
    "Easignore",
    "AutolinkingConfigPaths",
  ],
  // with-native-app-update-module copies Kotlin sources via fs.readFile during prebuild,
  // so ExpoConfigLoader does not discover them automatically.
  extraSources: [
    {
      type: "dir",
      filePath: "plugins/native-app-update",
      reasons: ["nativeAppUpdatePlugin"],
    },
    ...appPatches,
  ],
};

module.exports = config;
