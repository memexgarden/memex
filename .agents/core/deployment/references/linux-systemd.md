# Linux VPS / Home Server installation (native `systemd`)

Use the selected release bundle and its native installer. The supported V1 target is an `amd64` or `arm64` Debian/Ubuntu Linux VPS or home server with `systemd` — no container runtime is required. The retained macOS launcher is not a supported V1 deployment target.

## 1. Preflight the host

Inspect without changing the machine:

```bash
uname -s
uname -m
systemctl --version
node -v || true
```

Also establish free disk capacity, whether ports 80/443 are already occupied, any assigned public address, firewall/router reachability, and where durable instance data (`/var/lib/memex` by default) and off-platform backups will live. Use numeric sizing from the current release documentation if present; otherwise do not invent a minimum.

Explain that `install.sh` installs OS prerequisites (Node 24 and PGDG-pinned `pgbackrest`), downloads pinned runtime binaries via `server/launcher/`, installs frozen production `node_modules`, and writes `systemd` units (`memex.target`). Ask for explicit consent before running it because it changes the host and requires root/`sudo`.

## 2. Run the install command

For a fork, pack the output of `pnpm run build:self-hosted:bundle` on
the build machine and record its digest.

```bash
COPYFILE_DISABLE=1 tar -czf bundle.tar.gz -C build/self-hosting bundle
shasum -a 256 bundle.tar.gz
```

Copy the archive to the server. Check that `sha256sum bundle.tar.gz` matches
the build digest and that the archive contains `bundle/server/launcher/cli.mjs`
and `bundle/release.env`. On a new server, extract it as root. Keep Node,
the bundle and their parent directories root-owned and writable only by
root. The helper switches the `current` link during updates.

```bash
sudo install -d -m 0755 /opt/memex/releases
sudo tar --no-same-owner --no-same-permissions -xzf bundle.tar.gz -C /opt/memex/releases
sudo ln -s /opt/memex/releases/bundle /opt/memex/current
sudo /opt/memex/current/install.sh
```

Never use the download command for a fork.

For an official installation run this command on the host:

```bash
curl -fsSL https://memex.garden/install.sh | sh
```

It verifies the pinned release download and installs it at `/opt/memex/current`.

It asks no questions. It generates the secrets, writes `/etc/memex/memex.env` and the state files with restricted permissions, prepares Postgres and Qdrant via `server/launcher/`, runs migrations, installs and starts the `systemd` units (`memex.target`), waits until the instance is ready, and prints setup instructions.

The backup recovery key is in `/var/lib/memex/state/backup-recovery-key` (under `--home` when that is set). The installer does not display it; direct the user to store a copy off the server without copying it into chat.

## 3. Finish setup in the instance

On public Linux servers, have the operator open the private setup link in their browser. For unattended installs, follow the printed recovery command in a private terminal on the server (by default `sudo /opt/memex/current/bin/memex setup`). Keep the link out of chat and logs. Guide the user through the following steps.

- **Admin account:** the email and password of the first administrator.
- **AI search, content types, sign-up providers:** the optional OpenRouter key, the social provider key, and Google, GitHub, or X sign-up credentials. Saving them restarts the services.

Storage, backups, and other instance settings are in Settings after sign-in. Backups stay off until an administrator sets a location in **Settings -> Admin -> Backups** using an existing folder outside the Memex home or an S3-compatible bucket. Once saved, Memex runs the first backup right away, then backs up daily and keeps 7 copies.

The installer detects a provider hostname or public IP. Allow TCP 80 and 443 to reach Caddy for public HTTPS. Without a clear public address, follow the SSH forwarding instructions for localhost. A custom domain is optional and can be added later.

## 4. Verify and onboard

Use the bundled operator command for status and readiness:

```bash
/opt/memex/current/bin/memex status
/opt/memex/current/bin/memex ready
```

For an install from a copied bundle, run `bin/memex` from that bundle's root. The public checks are `${PUBLIC_ORIGIN}/.well-known/mem` and `${PUBLIC_ORIGIN}/readyz`; discovery must report the configured origin.

Open the public origin in the in-app browser, let the user sign in at `${PUBLIC_ORIGIN}/auth`, confirm the connection in the extension popup when prompted, and begin Memex client onboarding.
