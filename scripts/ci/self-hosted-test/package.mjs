/* oxlint-disable no-console -- The command reports its package in the terminal. */
// Builds one self-hosted release package of a checkout for the CI test
// (.github/workflows/self-hosted-test.yml). It uses no credential: the release
// key is made here, signs this package only, and is deleted afterwards.
//
//   node package.mjs --repo <checkout> --out <directory> [--next]
//
// `--next` gives the package a higher version than its checkout has, so that a
// server with the package of the base commit accepts it as an update.
//
// The hosted job also runs a copy of this file for the base commit, which can
// be older than the file. So it imports only Node modules.
import { execFileSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

/** The installed server downloads the update from this address on its own host. */
export const PACKAGE_ORIGIN = "http://127.0.0.1:8099";

export function nextVersion(version) {
  const parts = version.split(".");
  return [...parts.slice(0, -1), Number(parts.at(-1)) + 1].join(".");
}

export function buildPackage({ repo, out, next }) {
  const versionFile = path.join(repo, "config/release-version.json");
  const versionSource = readFileSync(versionFile, "utf8");
  const config = JSON.parse(versionSource);
  const version = next ? nextVersion(config.version) : config.version;
  const keys = mkdtempSync(path.join(tmpdir(), "memex-self-hosted-test-"));
  const privateKeyFile = path.join(keys, "release.key");
  const publicKeyFile = path.join(keys, "release.pub");
  const pair = generateKeyPairSync("ed25519", {
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  });
  const run = (...args) =>
    execFileSync("pnpm", ["run", ...args], {
      cwd: repo,
      stdio: "inherit",
      env: {
        ...process.env,
        // macOS tar would add a "._" file for each file, also for migrations.
        COPYFILE_DISABLE: "1",
        MEMEX_BUNDLE_DOWNLOAD_URL: `${PACKAGE_ORIGIN}/${next ? "next" : "base"}/bundle.tar.gz`,
        MEMEX_RELEASE_MANIFEST_URL: `${PACKAGE_ORIGIN}/next/release-manifest.json`,
        MEMEX_RELEASE_NOTES_URL: `${PACKAGE_ORIGIN}/notes`,
        MEMEX_RELEASE_KEY_ID: "ci-test",
        MEMEX_SIGNING_KEY_ID: "ci-test",
        MEMEX_RELEASE_PUBLIC_KEY_FILE: publicKeyFile,
        MEMEX_SIGNING_PRIVATE_KEY_FILE: privateKeyFile,
        // The test pairs the extension of the same commit with both packages.
        MEMEX_MIN_EXTENSION_VERSION: "0.0.1",
        MEMEX_RECOMMENDED_EXTENSION_VERSION: config.version,
        MEMEX_MAX_EXTENSION_VERSION: "65535.0.0",
        MEMEX_SCHEMA_VERSION: "0",
      },
    });
  try {
    writeFileSync(privateKeyFile, pair.privateKey, { mode: 0o600 });
    writeFileSync(publicKeyFile, pair.publicKey);
    if (next) {
      writeFileSync(
        versionFile,
        `${JSON.stringify({ ...config, version }, null, 2)}\n`,
      );
    }
    run("build:self-hosted");
    run(
      "release:self-hosted",
      "--push",
      "--local-only",
      "--skip-runtime-build",
    );
  } finally {
    writeFileSync(versionFile, versionSource);
    rmSync(keys, { recursive: true, force: true });
  }
  const built = path.join(repo, "dist/release/self-hosting");
  const manifest = JSON.parse(
    readFileSync(path.join(built, "release-manifest-payload.json"), "utf8"),
  );
  const [release] = manifest.releases;
  if (release?.version !== version) {
    throw new Error(`The package has the version ${release?.version}`);
  }
  mkdirSync(out, { recursive: true });
  copyFileSync(
    path.join(built, `memex-self-hosted-${version}.tar.gz`),
    path.join(out, "bundle.tar.gz"),
  );
  copyFileSync(
    path.join(built, "release-manifest.json"),
    path.join(out, "release-manifest.json"),
  );
  writeFileSync(path.join(out, "release.pub"), pair.publicKey);
  // Older base packages use the decoded record. The test also reads its checksum.
  writeFileSync(
    path.join(out, "release.json"),
    `${JSON.stringify(release, null, 2)}\n`,
  );
  return version;
}

if (process.argv[1] && import.meta.filename === path.resolve(process.argv[1])) {
  const { values } = parseArgs({
    options: {
      repo: {
        type: "string",
        default: fileURLToPath(new URL("../../..", import.meta.url)),
      },
      out: { type: "string" },
      next: { type: "boolean", default: false },
    },
  });
  if (!values.out) throw new Error("Give --out <directory>.");
  const version = buildPackage({
    repo: path.resolve(values.repo),
    out: path.resolve(values.out),
    next: values.next,
  });
  console.log(`[self-hosted-test] Packaged ${version} in ${values.out}`);
}
