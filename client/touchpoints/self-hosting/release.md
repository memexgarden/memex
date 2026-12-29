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
- `MEMEX_MIN_EXTENSION_VERSION`, `MEMEX_MAX_EXTENSION_VERSION` and
  `MEMEX_RECOMMENDED_EXTENSION_VERSION` specify the tested range and an
  available recommended version. Follow the [compatibility rule](README.md#compatibility-release-rule).

Set `MEMEX_SELF_HOSTED_ENABLED=true` last. Dispatch Release on current main
or wait for the next merge. Until then, website changes run a temporary-key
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

Retry a failed job after correcting the cause. For a stale candidate start a
new run on current main. Preserve previous releases for installed servers.
Key rotation requires a separate trust migration.
