#!/usr/bin/env bash
# The server steps of the self-hosted release test on a disposable Linux
# runner. Each one uses the installer or the CLI as an operator does.
#
#   linux.sh install <packages>   the package of the base commit, from its archive
#   linux.sh update <packages>    to the package of this commit
#   linux.sh backup
#   linux.sh restore              the newest backup
#   linux.sh logs                 the ends of the service logs, without secrets
#
# <packages> has base/ and next/ from package.mjs.
set -euo pipefail

# GitHub Actions Ubuntu runners make shared /opt writable for tool caches,
# while Memex admin requires root-owned, non-group/world-writable ancestors.
install_dir=${MEMEX_INSTALL_DIR:-/srv/memex/current}
memex=$install_dir/bin/memex
# sudo resets PATH, which drops the Node version selected by setup-node.
node_root_dst=/srv/memex-test-node
node_bin=$node_root_dst/bin/node
as_root() {
  sudo env MEMEX_NODE_BIN="$node_bin" MEMEX_LOG_LINES="${MEMEX_LOG_LINES:-80}" "$memex" "$@"
}
record() {
  node -p 'const [file, key] = process.argv.slice(1); const r = JSON.parse(require("node:fs").readFileSync(file, "utf8")); key === "sha256" ? r.artifacts[0].sha256 : r[key]' "$1/release.json" "$2"
}
expect_ready() {
  curl -fsS --retry 30 --retry-delay 2 --retry-all-errors --max-time 30 http://localhost:8088/readyz
  echo
  # Readiness can answer between two crashes of a service.
  for service in postgres object-storage rest core gateway workers; do
    systemctl is-active "memex-$service.service"
  done
}
# The service user owns the state, and a backup of it must stay readable to it.
as_service() {
  sudo runuser -u memex -- env MEMEX_NODE_BIN="$node_bin" "$@"
}

case "${1:-}" in
  install)
    packages=$(realpath "$2")
    # The admin service cannot use a runner-owned Node installation.
    node_root=$(dirname "$(dirname "$(command -v node)")")
    sudo install -d -m 0755 -o root -g root "$node_root_dst"
    sudo cp -R "$node_root/bin" "$node_root/lib" "$node_root_dst/"
    sudo chown -Rh root:root "$node_root_dst"
    sudo chmod -R go-w "$node_root_dst"
    # The addresses in the packages name this server (PACKAGE_ORIGIN).
    # HTTP/1.1 keeps the connection open: Node's fetch can crash when a server
    # closes it while the last part of a download is still being written.
    sudo systemd-run --quiet --unit memex-test-packages --working-directory "$packages" \
      python3 -m http.server 8099 --bind 127.0.0.1 --protocol HTTP/1.1
    # Like the public install command: only the script, which gets the archive.
    installer=$(mktemp -d)
    tar -xzf "$packages/base/bundle.tar.gz" -C "$installer" --strip-components=1 bundle/install.sh
    curl -fsS --retry 10 --retry-delay 1 --retry-connrefused -o /dev/null http://127.0.0.1:8099/base/release.json
    sudo env MEMEX_NODE_BIN="$node_bin" sh "$installer/install.sh" --no-browser --url http://localhost:8088 \
      --install-dir "$install_dir" \
      --release-url http://127.0.0.1:8099/base/bundle.tar.gz \
      --release-sha256 "$(record "$packages/base" sha256)"
    expect_ready
    ;;
  update)
    packages=$(realpath "$2")
    if [ -f "$install_dir/server/launcher/linux-admin.mjs" ]; then
      # Separate build jobs each make an ephemeral signing key.
      sudo install -m 0644 "$packages/next/release.pub" "$install_dir/secrets/memex-release-public-key.pem"
      as_root update "$packages/next/release-manifest.json"
    else
      # The old updater preserves the uid and modes that tar recorded on the build host.
      sudo env TAR_OPTIONS="--no-same-owner --no-same-permissions" MEMEX_NODE_BIN="$node_bin" "$memex" update "$packages/next/release.json"
    fi
    systemctl is-active memex-admin.socket
    systemctl is-active memex-operations.path
    # Exercise the Settings queue with the catalogue shipped in the upgrade.
    as_service env MEMEX_INSTALL_DIR="$install_dir" "$node_bin" --input-type=module <<'NODE'
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile, rename, watch, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const installDir = process.env.MEMEX_INSTALL_DIR;
const { parseEnvFile } = await import(
  pathToFileURL(`${installDir}/server/launcher/storage-environment.mjs`).href
);
const profiles = JSON.parse(
  await readFile(`${installDir}/server/launcher/performance-profiles.json`, "utf8"),
);

const dir = "/var/lib/memex/state/operations";
const name = `performance-request-${randomUUID()}.json`;
const file = `${dir}/${name}`;
const values = Object.fromEntries(profiles.settings.map(s => [s.id, s.values.normal]));
const events = watch(dir, { signal: AbortSignal.timeout(180_000) });
let event = events.next();
await writeFile(file + ".tmp", JSON.stringify({ operation: "performance", values }));
await rename(file + ".tmp", file);
for (;;) {
  const { value: { filename } } = await event;
  if (filename === name + ".failed") throw new Error(await readFile(file + ".error", "utf8"));
  if (filename === name + ".complete") break;
  event = events.next();
}
await events.return();
const env = parseEnvFile(await readFile("/etc/memex/memex.env", "utf8"));
for (const setting of profiles.settings) assert.equal(env[setting.env], String(values[setting.id]));
NODE
    expect_ready
    version=$(record "$packages/next" version)
    grep -qx "MEMEX_SERVER_VERSION=\"\?$version\"\?" <(sudo cat /etc/memex/memex.env)
    # The update made its own backup first.
    test -n "$(as_root backups)"
    ;;
  backup)
    before=$(as_root backups | head -n 1)
    as_service "$memex" backup
    after=$(as_root backups | head -n 1)
    [ "$after" != "$before" ]
    ;;
  restore)
    backup=$(basename "$(as_root backups | head -n 1)")
    # The CLI asks for the ID again before it replaces the data.
    as_root restore "$backup" <<<"$backup"
    expect_ready
    ;;
  logs)
    sudo systemctl list-units --all --no-pager 'memex*' || true
    for unit in prepare core workers gateway rest postgres; do
      echo "== $unit"
      as_root logs "$unit" || true
    done
    ;;
  *)
    echo "Usage: linux.sh install <packages>|update <packages>|backup|restore|logs" >&2
    exit 64
    ;;
esac
