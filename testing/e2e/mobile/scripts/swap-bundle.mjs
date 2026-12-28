import { execFileSync } from "node:child_process";
import { isDeepStrictEqual } from "node:util";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
} from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { shareableNamespace } from "./app-namespace.mjs";

export function androidSdk() {
  return (
    process.env.ANDROID_HOME ||
    process.env.ANDROID_SDK_ROOT ||
    path.join(os.homedir(), "Library/Android/sdk")
  );
}

export function androidBuildTools() {
  const root = path.join(androidSdk(), "build-tools");
  const latest = readdirSync(root)
    .filter((v) => /^\d+\.\d+\.\d+$/.test(v))
    .sort((a, b) => a.localeCompare(b, "en", { numeric: true }))
    .at(-1);
  if (!latest) throw new Error("Missing Android build tools.");
  return path.join(root, latest);
}

function packageDir(name, from) {
  return path.dirname(
    createRequire(path.join(from, "package.json")).resolve(
      name + "/package.json",
    ),
  );
}

function embed({ mobileRoot, platform, work, env }) {
  const ios = platform === "ios";
  const expo = packageDir("expo", mobileRoot);
  const entry = execFileSync(
    process.execPath,
    [
      "-e",
      "require('expo/scripts/resolveAppEntry')",
      mobileRoot,
      platform,
      "absolute",
    ],
    { cwd: mobileRoot, env, encoding: "utf8" },
  )
    .trim()
    .split("\n")
    .pop();
  const bundle = ios ? "main.jsbundle" : "index.android.bundle";
  const plain = path.join(work, bundle);
  const dest = path.join(work, "payload");
  const assets = ios ? dest : path.join(work, "res");
  mkdirSync(dest);
  const run = (command, args) =>
    execFileSync(command, args, {
      cwd: mobileRoot,
      env,
      stdio: ["ignore", "ignore", "inherit"],
    });
  run(process.execPath, [
    createRequire(path.join(expo, "package.json")).resolve("@expo/cli"),
    "export:embed",
    "--entry-file",
    entry,
    "--platform",
    platform,
    "--dev",
    "false",
    "--reset-cache",
    "--bundle-output",
    plain,
    "--assets-dest",
    assets,
    "--minify",
    "false",
    ...(ios ? [] : ["--sourcemap-output", plain + ".map"]),
  ]);
  const compiler = packageDir(
    "hermes-compiler",
    packageDir("react-native", mobileRoot),
  );
  run(path.join(compiler, "hermesc/osx-bin/hermesc"), [
    "-emit-binary",
    "-max-diagnostic-width=80",
    "-O",
    "-w",
    ...(ios ? [] : ["-output-source-map"]),
    "-out",
    path.join(dest, bundle),
    plain,
  ]);
  run(process.execPath, [
    path.join(packageDir("expo-constants", expo), "scripts/getAppConfig.js"),
    mobileRoot,
    dest,
    platform,
    "false",
    "production",
  ]);
  run(process.execPath, [
    path.join(
      packageDir("expo-updates", mobileRoot),
      "utils/build/createUpdatesResources.js",
    ),
    platform,
    mobileRoot,
    dest,
    "all",
    entry,
    "production",
  ]);
  return { dest, bundle };
}

function replaceIos(app, dest, bundle) {
  rmSync(path.join(app, "assets"), { recursive: true, force: true });
  if (existsSync(path.join(dest, "assets")))
    cpSync(path.join(dest, "assets"), path.join(app, "assets"), {
      recursive: true,
    });
  for (const [file, dir] of [
    [bundle, ""],
    ["app.config", "EXConstants.bundle"],
    ["app.manifest", "EXUpdates.bundle"],
    ["fingerprint", "EXUpdates.bundle"],
  ]) {
    cpSync(path.join(dest, file), path.join(app, dir, file));
  }
  execFileSync("codesign", [
    "--force",
    "--sign",
    "-",
    "--preserve-metadata=identifier,entitlements,flags",
    app,
  ]);
  execFileSync("codesign", ["--verify", "--strict", app]);
}

function replaceAndroid({ app, dest, bundle, work, mobileRoot, tools }) {
  const signer = path.join(tools, "apksigner");
  const align = path.join(tools, "zipalign");
  const certificate = (file) =>
    execFileSync(signer, ["verify", "--print-certs", file], {
      encoding: "utf8",
    }).match(/certificate SHA-256 digest: ([a-f0-9]+)/)?.[1];
  const before = certificate(app);
  const aligned = path.join(work, "aligned.apk");
  const signed = path.join(work, "signed.apk");
  const key = "package/android/app/debug.keystore";
  execFileSync("tar", [
    "-xzf",
    path.join(packageDir("expo", mobileRoot), "template.tgz"),
    "-C",
    work,
    key,
  ]);
  renameSync(dest, path.join(work, "assets"));
  const unsigned = path.join(work, "unsigned.apk");
  cpSync(app, unsigned);
  // Hermes maps the uncompressed bytecode directly from the APK.
  execFileSync("zip", ["-q", "-0", unsigned, "assets/" + bundle], {
    cwd: work,
  });
  execFileSync(
    "zip",
    [
      "-q",
      unsigned,
      "assets/app.config",
      "assets/app.manifest",
      "assets/fingerprint",
    ],
    { cwd: work },
  );
  execFileSync(align, ["-P", "16", "4", unsigned, aligned]);
  execFileSync(
    signer,
    [
      "sign",
      "--ks",
      path.join(work, key),
      "--ks-pass",
      "stdin",
      "--v1-signing-enabled",
      "false",
      "--v2-signing-enabled",
      "true",
      "--v3-signing-enabled",
      "false",
      "--v4-signing-enabled",
      "false",
      "--out",
      signed,
      aligned,
    ],
    { input: "android\n" },
  );
  execFileSync(align, ["-c", "-P", "16", "4", signed]);
  if (!before || before !== certificate(signed))
    throw new Error("Android test certificate changed.");
  cpSync(signed, app);
}

export function embeddedFile(app, platform, name) {
  return platform === "ios"
    ? readFileSync(
        path.join(
          app,
          name === "app.config" ? "EXConstants.bundle" : "EXUpdates.bundle",
          name,
        ),
        "utf8",
      )
    : execFileSync("unzip", ["-p", app, "assets/" + name], {
        encoding: "utf8",
      });
}

export function swapBundle({ app, mobileRoot, platform, env, tools }) {
  const work = mkdtempSync(path.join(os.tmpdir(), "memex-e2e-bundle-"));
  try {
    const { dest, bundle } = embed({ mobileRoot, platform, work, env });
    const ios = platform === "ios";
    const original = (name) => embeddedFile(app, platform, name);
    const replacement = (name) => readFileSync(path.join(dest, name), "utf8");
    const config = (raw) => {
      const current = JSON.parse(raw);
      if (
        !shareableNamespace(
          current.extra.memexPublicOrigin,
          current.extra.memexPublishableKey,
        )
      ) {
        throw new Error("Bundle replacement requires a local test namespace.");
      }
      delete current.extra.memexPublicOrigin;
      delete current.extra.memexPublishableKey;
      return current;
    };
    if (
      !isDeepStrictEqual(
        config(original("app.config")),
        config(replacement("app.config")),
      ) ||
      original("fingerprint") !== replacement("fingerprint")
    ) {
      throw new Error("Native app configuration or runtime changed.");
    }
    if (ios) {
      if (
        JSON.parse(replacement("app.manifest")).assets.some(
          (asset) => !asset.nsBundleDir.startsWith("assets/"),
        )
      ) {
        throw new Error("Asset outside the iOS bundle assets folder.");
      }
      return replaceIos(app, dest, bundle);
    }
    // Gradle compiles these files into the APK resource table.
    if (
      !isDeepStrictEqual(
        JSON.parse(original("app.manifest")).assets,
        JSON.parse(replacement("app.manifest")).assets,
      )
    ) {
      throw new Error("Android resources changed.");
    }
    replaceAndroid({ app, dest, bundle, work, mobileRoot, tools });
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
