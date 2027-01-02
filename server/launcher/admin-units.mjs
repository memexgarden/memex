import { lstatSync, readdirSync, readlinkSync } from "node:fs";
import path from "node:path";

function requireRootOwner(file, { link = false } = {}) {
  const stat = lstatSync(file);
  if (
    stat.uid !== 0 ||
    (stat.isSymbolicLink() ? !link : (stat.mode & 0o022) !== 0)
  ) {
    throw new Error(
      `Memex admin requires a root-owned, protected path: ${file}`,
    );
  }
  return stat;
}

export function protectedPath(file) {
  if (!path.isAbsolute(file)) throw new Error("Expected an absolute path");
  let current = "/";
  let links = 0;
  const pending = file.split("/");
  while (pending.length) {
    const name = pending.shift();
    if (!name || name === ".") continue;
    if (name === "..") {
      current = path.dirname(current);
      continue;
    }
    const entry = path.join(current, name);
    if (!requireRootOwner(entry, { link: true }).isSymbolicLink()) {
      current = entry;
      continue;
    }
    if (++links > 40) throw new Error(`Too many links: ${file}`);
    // Resolve each component before .., including npm's ../lib links.
    const target = readlinkSync(entry);
    if (path.isAbsolute(target)) current = "/";
    pending.unshift(...target.split("/"));
  }
  return current;
}

// The launcher ships its dependencies in this directory. No code from the
// service's home or the runtime's node_modules runs in the admin unit.
export function checkAdminInstall({ repoRoot, nodeBin, user }) {
  if (
    !path.isAbsolute(repoRoot) ||
    !path.isAbsolute(nodeBin) ||
    user === "root"
  ) {
    throw new Error("Memex admin requires absolute paths and a service user");
  }
  protectedPath(nodeBin);
  const root = protectedPath(repoRoot);
  const launcher = protectedPath(path.join(root, "server/launcher"));
  for (const name of readdirSync(launcher)) {
    requireRootOwner(path.join(launcher, name));
  }
  requireRootOwner(path.join(root, "release.json"));
  requireRootOwner(path.join(root, "secrets"));
  requireRootOwner(path.join(root, "secrets/memex-release-public-key.pem"));
}

export function addAdminUnits(
  units,
  { repoRoot, nodeBin, user, group, homeDir, envFile },
) {
  for (const value of [repoRoot, nodeBin, homeDir, envFile]) {
    if (!/^\/[a-zA-Z0-9_./+-]+$/.test(value))
      throw new Error("Invalid admin installation path");
  }
  for (const name of [user, group]) {
    if (!/^[a-z_][a-z0-9_-]*$/.test(name) || name === "root")
      throw new Error("Invalid Memex service account");
  }
  units.set(
    "memex-admin.socket",
    `[Unit]
Description=Memex administrator requests

[Socket]
ListenStream=/run/memex-admin.sock
SocketGroup=${group}
SocketMode=0660
Accept=yes
MaxConnections=1

[Install]
WantedBy=memex.target
`,
  );
  units.set(
    "memex-admin@.service",
    `[Unit]
Description=Apply one Memex administrator request

[Service]
StandardInput=socket
StandardOutput=socket
StandardError=journal
RuntimeMaxSec=30min
UMask=0022
ExecStart=${nodeBin} ${repoRoot}/server/launcher/linux-admin.mjs ${repoRoot} ${homeDir} ${envFile} ${user} ${group}
`,
  );
  units.set(
    "memex-operations.path",
    `[Unit]
Description=Check for Memex settings changes
PartOf=memex.target

[Path]
PathExistsGlob=${homeDir}/state/operations/performance-request-*.json
PathExists=${homeDir}/state/operations/update-request.json

[Install]
WantedBy=memex.target
`,
  );
  units.set(
    "memex-operations.service",
    `[Unit]
Description=Process Memex settings changes
Requires=memex-admin.socket
After=memex-admin.socket

[Service]
Type=oneshot
User=${user}
Group=${group}
TimeoutStartSec=35min
Environment=MEMEX_INSTALL_DIR=${repoRoot} MEMEX_HOME=${homeDir} MEMEX_STATE_ROOT=${homeDir}/state MEMEX_ENV_FILE=${envFile}
ExecStart=${nodeBin} ${repoRoot}/client/touchpoints/self-hosting/ops/runner.mjs process-admin-requests
`,
  );
}
