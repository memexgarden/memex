/* global process, fetch, AbortSignal */
import { Effect } from "effect";
import { io } from "./backup-retention.mjs";
import { buildReleaseValues } from "./admin-settings.mjs";
import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import {
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  symlink,
} from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { changeEnvFile } from "../../../../server/launcher/env-file.mjs";
import { selectReleaseArtifact } from "./release-artifact.mjs";

function timestamp() {
  return new Date().toISOString().replace(/[:.]/g, "-").replace("T", "_");
}

function parseEnvironment(source) {
  return Object.fromEntries(
    source.split(/\r?\n/).flatMap((line) => {
      const match = line.match(/^([A-Z][A-Z0-9_]*)=(.*)$/);
      if (!match) return [];
      let value = match[2];
      if (value.startsWith('"') && value.endsWith('"')) {
        value = value.slice(1, -1);
      }
      return [[match[1], value]];
    }),
  );
}

async function downloadAndVerifyArtifact(artifact, destinationPath) {
  const response = await fetch(artifact.url, {
    signal: AbortSignal.timeout(10 * 60 * 1000),
  });
  if (!response.ok || !response.body) {
    throw new Error(
      `Failed to download release artifact ${artifact.url} (HTTP ${response.status})`,
    );
  }
  const hash = createHash("sha256");
  await mkdir(path.dirname(destinationPath), { recursive: true });
  const out = createWriteStream(destinationPath, { mode: 0o600 });
  const nodeStream = Readable.fromWeb(response.body);
  nodeStream.on("data", (chunk) => hash.update(chunk));
  await pipeline(nodeStream, out);
  const actual = hash.digest("hex");
  if (actual !== artifact.sha256.toLowerCase()) {
    await rm(destinationPath, { force: true });
    throw new Error(
      `Release artifact checksum mismatch: expected ${artifact.sha256}, got ${actual}`,
    );
  }
}

export const applyNativeRelease = Effect.fnUntraced(function* (params) {
  const {
    release,
    recordPreviousVersion,
    installRoot,
    stateRoot,
    envPath,
    log,
    run,
    runLauncher,
    pathExists,
    hasSystemdTarget,
    launcherCliPath,
    replaceEnvironmentValues,
  } = params;
  if (
    process.platform === "linux" &&
    (process.getuid() === 0 || (yield* io(hasSystemdTarget)))
  ) {
    throw new Error("Use memex update with a signed release manifest.");
  }
  const artifact = selectReleaseArtifact(release);
  const previousEnvironment = (yield* io(() => pathExists(envPath)))
    ? yield* io(() => readFile(envPath, "utf8"))
    : "";
  const previousVersion =
    parseEnvironment(previousEnvironment).MEMEX_SERVER_VERSION ?? null;
  yield* io(() => recordPreviousVersion(previousVersion));

  const releasesParent = path.dirname(installRoot);
  const releasesDir = path.join(releasesParent, "releases");
  const stagingDir = path.join(
    releasesDir,
    `${release.version}-${timestamp()}`,
  );
  const archivePath = path.join(
    stateRoot,
    "downloads",
    `${release.version}.tar.gz`,
  );

  log(`Downloading Memex ${release.version} (${artifact.platform})`);
  yield* io(() => downloadAndVerifyArtifact(artifact, archivePath));

  yield* io(() => mkdir(stagingDir, { recursive: true }));
  yield* io(() => run("tar", ["-xzf", archivePath, "-C", stagingDir]));
  yield* io(() => rm(archivePath, { force: true }));

  // Support tarballs wrapped in a single top-level directory or flat.
  let unpackedRoot = stagingDir;
  if (!(yield* io(() => pathExists(launcherCliPath(unpackedRoot))))) {
    const entries = yield* io(() =>
      readdir(stagingDir, { withFileTypes: true }),
    );
    const subdir = entries.find((entry) => entry.isDirectory());
    if (
      subdir &&
      (yield* io(() =>
        pathExists(launcherCliPath(path.join(stagingDir, subdir.name))),
      ))
    ) {
      unpackedRoot = path.join(stagingDir, subdir.name);
    }
  }
  if (!(yield* io(() => pathExists(launcherCliPath(unpackedRoot))))) {
    throw new Error(
      `Release ${release.version} archive does not contain server/launcher/cli.mjs`,
    );
  }

  log(
    `Installing binaries and frozen runtime dependencies for ${release.version}`,
  );
  yield* io(() =>
    runLauncher(["install", "all"], { installDir: unpackedRoot }),
  );

  // The download takes minutes, and an admin can save a setting meanwhile.
  yield* io(() =>
    changeEnvFile({ envPath, log }, (source) =>
      replaceEnvironmentValues(
        source,
        buildReleaseValues(release, parseEnvironment(source)),
      ),
    ),
  );

  // Atomically swap <installRoot> symlink to the new release directory.
  const nextLink = `${installRoot}.next-${Date.now()}`;
  yield* io(() => symlink(unpackedRoot, nextLink));
  yield* io(() => rename(nextLink, installRoot));

  log(`Running prepare & migrations for ${release.version}`);
  yield* io(() =>
    runLauncher(["prepare", "--skip-seed"], {
      installDir: installRoot,
    }),
  );

  log("Restarting native launcher services");
  yield* io(() => runLauncher(["stop", "all"], { installDir: installRoot }));
  yield* io(() => runLauncher(["start", "all"], { installDir: installRoot }));
  return { previousVersion };
});
