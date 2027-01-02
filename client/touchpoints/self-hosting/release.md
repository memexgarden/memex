# Stable self-hosted releases

Release compares native inputs on main with the last successful
`release/self-hosted` deployment. Hosted and client updates ship first.
The native build uses the Release workflow run number and UTC build date.
The supported extension range is independent.

## One-time setup

Run Release rehearsal. It signs with a temporary Ed25519 key and tests
installation on Ubuntu x64 and ARM64 without publishing.

Restrict the GitHub environment `self-hosted-signing` to main and set
`MEMEX_SIGNING_PRIVATE_KEY` there (Ed25519 PKCS#8 PEM). Only the package job selects this environment
and reads the key. Do not copy the key into a repository secret. The rehearsal uses a
temporary key. If signing fails, check the selected environment and both
[reusable workflow calls](https://docs.github.com/en/actions/how-tos/reuse-automations/reuse-workflows#passing-secrets-to-nested-workflows).
Never print a key to diagnose a missing value.

Set these repository Actions variables.

- `MEMEX_RELEASE_PUBLIC_KEY` holds the matching PEM public key.
- `MEMEX_RELEASE_KEY_ID` identifies that key across releases.
- `MEMEX_SCHEMA_VERSION` is the release schema number.
- `MEMEX_MIN_EXTENSION_VERSION` and `MEMEX_RECOMMENDED_EXTENSION_VERSION`
  specify the minimum supported version and an available recommended version.
  Follow the [compatibility rule](README.md#compatibility-release-rule).

Set `MEMEX_SELF_HOSTED_ENABLED=true` last. Dispatch Release on current main
or wait for the next hourly release. Until then, website changes run a temporary-key
installer test. Keep the switch enabled after publication. A recorded
release blocks disabling the channel. If the first ledger write fails, a
changed website also checks the live manifest before it can replace the site.

## Every production release

The workflow checks a clean extraction before signing. Both Linux jobs
verify the same archive, start Memex via systemd and probe localhost.
Each job checks the archive digest before extracting it. GitHub stages
a prerelease only after both installations succeed. The workflow then
dispatches Release on current main. It checks both successful Linux jobs
against the digest in the signed manifest and marks the archive
stable after website deployment. Only a tag matching the current native input hash
can trigger installer publication. Retries never overwrite assets. The website job verifies the public
download and stages the installer and signed manifest together. Only after
both live files match and GitHub finalizes the release does the ledger advance. Website-only builds
reuse the signed channel at `https://memex.garden/self-hosted-stable.json`.

After a failure correct the cause and
[start a new release](../../../docs/agents/release-pipeline.md#start-a-release-by-hand).
The publishing jobs refuse a second attempt. For a stale candidate start a
new run on current main. Preserve previous releases for installed servers.
Key rotation requires a separate trust migration.

## Docker image

The self-hosted release tests the extracted archive with Docker on Linux
AMD64 and ARM64. After the rehearsal passes, set the repository variable
`MEMEX_DOCKER_ENABLED=true` to publish images on subsequent stable releases.
Give the release workflow permission to write packages and make the GHCR
package public for anonymous pulls. The publishing jobs verify the live
signed archive, build and test both images, then publish the release version
and `latest` at `ghcr.io/<owner>/memex`.

To build locally from a [prepared bundle](../../../.agents/core/deployment/install-memex.md#select-the-source),
run these commands at the repository root. The test creates and removes
its own Compose project and volume.

```sh
export MEMEX_IMAGE=memex:local
docker build --build-context release=build/self-hosting/bundle -t "$MEMEX_IMAGE" client/touchpoints/self-hosting/docker
bash client/touchpoints/self-hosting/docker/smoke.sh
```

### Docker backups and updates

Run one container per instance. The image includes the release programs
and dependencies. It runs as UID 1000. Mount a volume at `/data` and keep
it private. For a bind mount, make the directory writable by UID 1000.
Use `docker compose logs memex` for startup and
`docker compose exec memex bin/memex status` for individual services.
The reverse proxy configuration listens on the host loopback interface.
If your proxy also runs in Docker, join both services to a private network
and forward to `http://memex:8080`. Remove the host port mapping in that case.

For scheduled backups, select the folder `/backups` in Settings or use S3.
Compose mounts a separate persistent volume there. Other container folders
can disappear when you replace the image. Keep a copy off the server.

Before an image upgrade, make a complete
offline copy as well. The archive includes both volumes and their secrets. Store it encrypted away
from the server and back up any external object storage separately.

```sh
set -eu
umask 077
backup=$(mktemp ./memex-backup.XXXXXXXX)
docker compose stop
docker compose run --rm -T --no-deps --entrypoint tar memex -C / -czf - data backups > "$backup"
tar -tzf "$backup" >/dev/null
echo "Verified $backup"
docker compose pull
docker compose up -d --wait
```

Set `MEMEX_IMAGE` in `.env` to pin a version. On startup the launcher applies
pending migrations. To recover after an upgrade, use the previous image
with **fresh volumes** in a separate Compose project. Stop the old instance
first. Use the original public address and restore before starting Memex.
Set `backup` to the path of the verified archive.

```sh
docker compose -p memex-recovery run --rm -T --no-deps --entrypoint tar memex -C / -xzf - < "$backup"
docker compose -p memex-recovery up -d --wait
```
