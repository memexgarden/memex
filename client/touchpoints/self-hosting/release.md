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

## Docker images

The self-hosted release tests the four-container Compose stack (`memex`,
`postgres`, `qdrant` and `updater`) on Linux AMD64 and ARM64. After the
rehearsal passes, set the repository variable `MEMEX_DOCKER_ENABLED=true`
to publish images on subsequent stable releases. Give the release workflow
permission to write packages and make the GHCR packages public for anonymous
pulls. The publishing jobs verify the live signed archive, build and test
both architectures, and publish the release version and `latest` tags at:

- `ghcr.io/<owner>/memex`
- `ghcr.io/<owner>/memex-postgres`
- `ghcr.io/<owner>/memex-updater`

Qdrant uses the pinned upstream image matching `server/launcher/manifest.json`.

To build and test locally on a Linux Docker host from a
[prepared bundle](../../../.agents/core/deployment/install-memex.md#select-the-source),
run these commands at the repository root. The test creates and removes its
own isolated Compose project and volumes.

```sh
export MEMEX_IMAGE=memex:local
export MEMEX_POSTGRES_IMAGE=memex-postgres:local
export MEMEX_UPDATER_IMAGE=memex-updater:local
docker build --build-context release=bundle -t "$MEMEX_IMAGE" client/touchpoints/self-hosting/docker
docker build -t "$MEMEX_POSTGRES_IMAGE" server/services/postgres
docker build --build-context release=bundle -f client/touchpoints/self-hosting/docker/updater/Dockerfile -t "$MEMEX_UPDATER_IMAGE" client/touchpoints/self-hosting/docker
bash client/touchpoints/self-hosting/docker/smoke.sh
```

### Docker backups, settings and updates

Run one Compose project per instance. `memex` runs as UID 1000 without Docker
access. `postgres` and `qdrant` stay on the private Compose network with no
published host ports. Only `updater` mounts `/var/run/docker.sock` (or a
Podman socket via `MEMEX_DOCKER_SOCKET`). The updater generates shared
first-run credentials into the `memex-secrets` volume (mounted read-only by
the other containers) and scopes Docker operations strictly to its own Compose
project.

Use `docker compose logs memex` (or `updater`, `postgres`, `qdrant`) for
container logs and `docker compose exec memex bin/memex status` for internal
services. The reverse proxy configuration listens on the host loopback
interface. If your proxy also runs in Docker, join both services to a private
network and forward to `http://memex:8080`, then remove the host port mapping.

#### Automatic and in-app updates

In **Settings > Admin**, enable automatic updates or click **Install update**.
The `memex` container sends an authenticated update request to `updater`.
The updater independently fetches and verifies the Ed25519 release manifest
and exact `@sha256:` image digests, runs a verified backup inside `memex`
before migrations, and replaces only changed containers. An app-only update
briefly restarts `memex` while leaving `postgres` and `qdrant` running.

If the new `memex` container fails readiness and the schema version did not
change, the updater restores the previous `memex` container automatically.
If migrations may have started, the updater stops and reports the backup ID
and recovery steps in `docker compose logs updater` and Settings.

Operators who prefer manual upgrades can omit the `updater` service (and
supply `POSTGRES_PASSWORD` and `QDRANT_API_KEY` in `.env`), then update with
`docker compose pull` and `docker compose up -d --wait`.

#### Performance settings and PITR

App limits in **Settings > Admin > Performance** apply in place inside
`memex`. Postgres cache settings (`MEMEX_PERF_PG_SHARED_BUFFERS_MB`,
`MEMEX_PERF_PG_EFFECTIVE_CACHE_SIZE_MB`) and the Qdrant memory limit
(`MEMEX_QDRANT_MEMORY_LIMIT`) live in `.env` and apply on the next
`docker compose up -d`.

For scheduled backups, select `/backups` in Settings or configure S3.
Optional continuous WAL archiving (`pgBackRest` PITR) is supported in the
`postgres` container by setting `MEMEX_PITR_MODE=archive` and the S3
`PGBACKREST_REPO1_*` variables in `.env`.

#### Manual offline recovery

To recover after a failed migration, stop `memex`, pin the previous
`MEMEX_IMAGE` in `.env`, restore the encrypted backup recorded before the
update using `docker compose exec memex node client/touchpoints/self-hosting/ops/runner.mjs restore <backup-id>`,
and run `docker compose up -d --wait`.
