> The [original Memex extension](https://github.com/memexgarden/memex/tree/legacy) is available on the legacy branch.

# Memex

**A research second brain for you and your AI.** Curate everything. Create everywhere.

Memex saves what you read, watch and listen to online, and makes it useful
again: for you, and for the AI agents you work with. Use it hosted at
[memex.garden](https://memex.garden), or run your own server.

> [!WARNING]
> **Alpha software.** Self-hosting is in alpha. Please follow our
> [security reporting instructions](SECURITY.md) if you find a problem.

## What Memex does

- **Save with one click.** Web pages, PDFs, YouTube videos, posts and reels
  from X, TikTok and Instagram. Memex transcribes and indexes them, so you
  and your agents can search them when it matters.
- **Add your thoughts to everything.** Highlight and take notes right in the
  tab while your insight is fresh, on desktop and on mobile.
- **Summarize and ask questions** with references to the exact sentence,
  image or timestamp.
- **Create, write and automate with your own taste.** Connect any AI agent
  (ChatGPT, Claude, Grok, OpenClaw, Hermes and others) to search, save and
  cite your research. See the [agent docs](https://docs.memex.garden/for-agents/mcp).
- **Custom auto-tagging.** Describe what you want, and Memex sorts the
  matching items for you.

Memex runs as a
[Chrome extension](https://chromewebstore.google.com/detail/memex/jafcdndekgfbdajgmkiogbjackacckdp),
a web app, and mobile apps for
[iOS](https://apps.apple.com/us/app/memex-go/id6759632078) and
[Android](https://play.google.com/store/apps/details?id=garden.memex.mobile).

## Get started

- **Hosted:** [sign up at memex.garden](https://memex.garden/auth). No
  subscription: you pay only for what you use.
- **Self-hosted:** run Memex on your own server, free. See
  [Self-hosting](#self-hosting).

### Used the first version of Memex?

We can move your data from the first version of Memex to the new one. Reach
out to us on our [help page](https://help.memex.garden/) and we will migrate
it for you.

## Self-hosting

Self-hosted Memex runs the same programs as the hosted version: PostgreSQL,
Qdrant search, object storage, auth, background workers and the web app,
behind one HTTPS address. You can [run it with Docker Compose](#docker-compose)
or use the [native installer](#install). Local development still runs
directly on macOS or Linux without Docker, OrbStack or a virtual machine.

### Performance: runs on a VPS with less than 500 MB of RAM

Memex is built to run on a small server. Choose a performance preset in
Settings (Eco, Normal or Poweruser). On the Eco preset the whole stack uses
about 120 MB of RAM while idle and stays below 350 MB while you use it, so a
cheap VPS with 512 MB of RAM is enough. Some services sleep while unused and
wake again on the next request.

### Docker Compose

Use this option on any AMD64 or ARM64 Linux server with Docker Engine (or
Podman) and Compose, including non-Debian distributions, NAS hosts and shared
machines. Choose the [native installer](#install) instead on a dedicated
Debian or Ubuntu VPS where you prefer `systemd` with no container runtime.

The Compose stack runs four containers on a private network:

- `memex`: web app, core server, gateway, PostgREST, Realtime, workers, file
  storage and provider runtime. It has no access to Docker.
- `postgres`: Memex PostgreSQL 17 image with required extensions and optional
  `pgBackRest` S3 point-in-time recovery. Not published on host ports.
- `qdrant`: search index with its own storage volume and memory limit. Not
  published on host ports.
- `updater`: the only container with access to `/var/run/docker.sock`. It
  generates shared first-run secrets, independently verifies signed release
  digests, runs a backup before migrations and replaces only changed
  containers so app updates leave `postgres` and `qdrant` running.

Download [compose.yaml](client/touchpoints/self-hosting/docker/compose.yaml)
and [.env.example](client/touchpoints/self-hosting/docker/.env.example)
into a new directory. Rename the example to `.env` and set
`MEMEX_PUBLIC_ORIGIN` to the HTTPS address you want to use.

- **Existing reverse proxy**. Forward that address to `http://127.0.0.1:8080`
  on the Docker host. Preserve the Host header and enable WebSocket forwarding.
- **Direct HTTPS**. Point your domain to the server and open ports 80 and 443.
  With Compose 2.24.4 or later, also download
  [compose.direct.yaml](client/touchpoints/self-hosting/docker/compose.direct.yaml).
  Add `COMPOSE_FILE=compose.yaml:compose.direct.yaml` to `.env`. Caddy handles TLS.
- **Podman or SELinux enforcing**. Also download
  [compose.selinux.yaml](client/touchpoints/self-hosting/docker/compose.selinux.yaml)
  and include it in `COMPOSE_FILE`.

Run these commands in that directory. Open the private link in your browser
to create the first admin account.

```sh
docker compose up -d --wait
docker compose exec memex bin/memex setup
```

Click **Install update** in **Settings > Admin** (or enable automatic updates
in the update prompt) without routine shell commands. Keep the same directory
and project name.
The named volumes hold your database, search index, files, settings and
credentials. **Deleting the volumes deletes the instance.** See
[Docker backups and updates](client/touchpoints/self-hosting/release.md#docker-backups-and-updates)
for updater permissions, `.env` tuning and manual recovery.

### Native installation requirements

- A Debian or Ubuntu Linux server (`amd64` or `arm64`) with `systemd`: a VPS
  or a computer at home.
- About 1.5 GB of memory including swap during installation, so a server with
  512 MB or 1 GB of RAM needs swap first. Afterwards, 512 MB of RAM is enough
  to run Memex on the Eco preset (about 120 MB idle, below 350 MB in use).
- `curl` and root or `sudo` access (root or passwordless `sudo` for unattended
  runs such as an agent). For direct public access, allow incoming connections
  on ports 80 and 443. You don't need a domain.

### Install

For local development from a checkout, follow the
[local setup instructions](CONTRIBUTING.md#local-development). To build
your own installation, follow the [source installation guide](.agents/core/deployment/install-memex.md#select-the-source).

#### Install an official release

Run this command on the server or give it to an agent with access to the
server. Until the first stable installer is published, the script exits
without changing the server.

```bash
curl -fsSL https://memex.garden/install.sh | sh
```

Memex verifies the download and installs its dependencies, including Node.
It builds a setup link using the provider's address, the server's public
hostname or its public IP. If Memex can't identify a single public address,
it stays on localhost and prints instructions for connecting over SSH.

For a fork, give the agent your Git URL and follow the
[source build steps](.agents/core/deployment/install-memex.md#select-the-source).
On Linux, [install the bundle as root](.agents/core/deployment/references/linux-systemd.md#2-run-the-install-command).
The command above downloads the official release.

### After the install

1. Open the setup link in your terminal. If an agent or cloud-init ran the
   installer unattended, run `sudo /opt/memex/current/bin/memex setup` on
   the server to see the link. Keep it private. On a new public server it
   authorizes you to create the administrator account.
2. Install the
   [Memex extension](https://chromewebstore.google.com/detail/memex/jafcdndekgfbdajgmkiogbjackacckdp)
   and open `/auth` at the same address.

### Optional custom domain

As the server administrator, point your DNS records to the server and allow
traffic on ports 80 and 443. Replace `memex.example.com` with your domain.

```sh
sudo /opt/memex/current/bin/memex set-domain memex.example.com
sudo systemctl restart memex.target
```

Caddy manages the certificate. Open the new HTTPS address. If you already
paired the extension, remove the old server profile first. This clears its
local session. Add the new address and sign in again.

## Vibe extend Memex by yourself

Change your own Memex with any coding agent, and keep getting our updates.
Your agent follows the rules in [`AGENTS.md`](AGENTS.md), records the intent
of each change, and keeps your changes when it updates your copy from
Memex.

Describe a change to see it in a local preview. Say **“Publish this change”**
to have the agent review it and deploy to your configured server. Ask
**“Update Memex”** to bring in upstream changes. [See how it works](EXTENDING.md).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for how to suggest features and set
up Memex for development.

## Help

- [Help page and chat](https://help.memex.garden/)
- [Feature requests and bug reports](https://feedback.memex.garden/)
- [Documentation](https://docs.memex.garden/)

## License

Memex is available under the [MIT License](LICENSE). Third-party code,
fonts and assets retain their own licenses and copyright notices.
