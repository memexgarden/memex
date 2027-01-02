import { execFileSync } from "node:child_process";
import {
  chmodSync,
  lstatSync,
  mkdtempSync,
  readSync,
  renameSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import path from "node:path";
import process from "node:process";
import { Effect } from "effect";
import { checkAdminInstall, protectedPath } from "./admin-units.mjs";
import { readReleaseTrust, selectSignedRelease } from "./admin-release.mjs";
import { presetEnvironment } from "./admin-presets.mjs";
import { downloadAndVerify } from "./installer.mjs";
import { parseEnvFile } from "./storage-environment.mjs";

const nodeBin = process.execPath;
const env = { PATH: "/usr/sbin:/usr/bin:/sbin:/bin", HOME: "/root" };

function run(program, args, options = {}) {
  return execFileSync(program, args, {
    cwd: "/",
    env,
    encoding: "utf8",
    stdio: ["pipe", "pipe", "pipe"],
    ...options,
  });
}

export function authorizeAdminRequest(request, trust) {
  const keys = Object.keys(request).sort().join(",");
  if (keys === "operation" && request.operation === "restart")
    return { operation: "restart" };
  if (keys === "operation,preset" && request.operation === "performance") {
    return {
      operation: "performance",
      values: presetEnvironment(request.preset),
    };
  }
  if (keys === "manifest,operation" && request.operation === "update") {
    return {
      operation: "update",
      ...selectSignedRelease(request.manifest, trust),
    };
  }
  throw new Error("Unsupported Memex admin request");
}

// Pass only unit topology to the launcher. In particular, a service-owned env
// file cannot select a Node executable, preload code, or change root's PATH.
export function unitEnvironment(text) {
  const result = {};
  for (const [name, value] of Object.entries(parseEnvFile(text))) {
    if (
      /^MEMEX_(REALTIME|WORKERS|PROVIDER_RUNTIME)_ENABLED$/.test(name) &&
      /^(true|false)$/.test(value)
    ) {
      result[name] = value;
    }
    if (
      /^(MEMEX_([A-Z_]+_PORT|LAUNCHER_PORT_OFFSET|IDLE_SLEEP_MINUTES|REALTIME_IDLE_SLEEP_MINUTES)|PGRST_SERVER_PORT|REALTIME_INTERNAL_PORT|QDRANT_PORT)$/.test(
        name,
      ) &&
      /^\d{1,5}$/.test(value)
    ) {
      result[name] = value;
    }
  }
  return result;
}

/**
 * @type {(input: {
 *   parent: string,
 *   stage: {activated: boolean, name?: string},
 *   artifact: {url: string, sha256: string}
 * }) => Effect.Effect<{staging: string, archive: string}, unknown, import("effect").Scope.Scope>}
 */
export const stageArchive = Effect.fnUntraced(function* ({
  parent,
  stage,
  artifact,
}) {
  const staging = mkdtempSync(path.join(parent, "update-"));
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      if (!stage.activated) rmSync(staging, { recursive: true, force: true });
    }),
  );
  stage.name = "downloading and verifying the archive";
  const archive = path.join(staging, "release.tar.gz");
  yield* downloadAndVerify(artifact.url, artifact.sha256, archive);
  return { staging, archive };
});

const installUpdate = Effect.fnUntraced(function* ({
  stage,
  repoRoot,
  homeDir,
  user,
  release,
  artifact,
}) {
  if (!lstatSync(repoRoot).isSymbolicLink())
    throw new Error("Memex updates need a release symlink");
  const parent = protectedPath(path.join(path.dirname(repoRoot), "releases"));
  const { staging, archive } = yield* stageArchive({ parent, stage, artifact });
  stage.name = "unpacking the release";
  run("/usr/bin/tar", [
    "--no-same-owner",
    "--no-same-permissions",
    "-xzf",
    archive,
    "-C",
    staging,
  ]);
  rmSync(archive);
  const root = path.join(staging, "bundle");
  checkAdminInstall({ repoRoot: root, nodeBin, user });
  if (readReleaseTrust(root).version !== release.version)
    throw new Error("Release version mismatch");
  const cli = path.join(root, "server/launcher/cli.mjs");
  const args = [
    "--mode",
    "self-hosted",
    "--home",
    homeDir,
    "--repo-root",
    root,
    "--env-file",
    "/dev/null",
  ];
  stage.name = "installing runtime dependencies";
  run(nodeBin, [cli, "install", "node-deps", ...args]);
  chmodSync(staging, 0o755);
  run("/usr/sbin/runuser", [
    "-u",
    user,
    "--",
    nodeBin,
    cli,
    "install",
    "all",
    "--skip-node-deps",
    ...args,
  ]);
  return root;
});

const applyRequest = Effect.fnUntraced(function* (request, installation) {
  const { repoRoot, homeDir, envFile, user, group, stage } = installation;
  stage.name = "checking installation ownership";
  checkAdminInstall({ repoRoot, nodeBin, user });
  stage.name = "authorizing the request";
  const action = authorizeAdminRequest(
    request,
    request?.operation === "update" ? readReleaseTrust(repoRoot) : undefined,
  );
  if (action.operation === "restart") {
    // The HTTP handler needs time to return before systemd stops it.
    stage.name = "scheduling the restart";
    run("/usr/bin/systemd-run", [
      "--quiet",
      "--collect",
      "--on-active=1s",
      "--timer-property=AccuracySec=100ms",
      "/usr/bin/systemctl",
      "restart",
      "memex.target",
    ]);
    return;
  }
  const next =
    action.operation === "update"
      ? yield* installUpdate({ ...installation, ...action })
      : null;
  stage.name = "saving settings";
  const asUser = ["-u", user, "--"];
  const settings = path.join(
    repoRoot,
    "client/touchpoints/self-hosting/ops/admin-settings.mjs",
  );
  run("/usr/sbin/runuser", [...asUser, nodeBin, settings, envFile], {
    input: JSON.stringify(action),
  });
  const topology = unitEnvironment(
    run("/usr/sbin/runuser", [...asUser, "/usr/bin/cat", "--", envFile]),
  );
  if (next) {
    const link = path.join(path.dirname(next), "current");
    symlinkSync(next, link);
    renameSync(link, repoRoot);
    stage.activated = true;
  }
  stage.name = "restarting services";
  run(
    nodeBin,
    [
      path.join(repoRoot, "server/launcher/cli.mjs"),
      "systemd",
      "install",
      "--start",
      "--user",
      user,
      "--group",
      group,
      "--node-bin",
      nodeBin,
      "--repo-root",
      repoRoot,
      "--home",
      homeDir,
      "--cache-dir",
      path.join(repoRoot, "server/launcher"),
      "--env-file",
      "/dev/null",
      "--target-env-file",
      envFile,
    ],
    { env: { ...env, ...topology } },
  );
});

function readRequest() {
  const bytes = Buffer.alloc(1024 * 1024);
  let length = 0;
  while (length < bytes.length) {
    const count = readSync(0, bytes, length, bytes.length - length);
    if (!count) return JSON.parse(bytes.toString("utf8", 0, length));
    length += count;
  }
  throw new Error("Memex admin request is too large");
}

if (import.meta.main) {
  const [repoRoot, homeDir, envFile, user, group] = process.argv.slice(2);
  const stage = { name: "reading the request", activated: false };
  try {
    await Effect.runPromise(
      applyRequest(readRequest(), {
        repoRoot,
        homeDir,
        envFile,
        user,
        group,
        stage,
      }).pipe(Effect.scoped),
    );
    process.stdout.write("ok\n");
  } catch {
    process.stderr.write(`Memex admin failed while ${stage.name}.\n`);
    process.stdout.write(
      "Memex admin failed. Check the memex-admin service journal.\n",
    );
    process.exitCode = 1;
  }
}
