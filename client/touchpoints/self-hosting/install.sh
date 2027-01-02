#!/bin/sh
set -eu

script_dir=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
os=$(uname -s)
arch=$(uname -m)

pgbackrest_version=${MEMEX_PGBACKREST_VERSION:-2.60.1}
release_url=${MEMEX_RELEASE_URL:-https://releases.memex.garden/self-hosted/memex-self-hosted-latest.tar.gz}
release_sha256=${MEMEX_RELEASE_SHA256:-}
memex_home=${MEMEX_HOME:-/var/lib/memex}
env_file=${MEMEX_ENV_FILE:-/etc/memex/memex.env}
service_user=${MEMEX_SERVICE_USER:-memex}
public_url=${MEMEX_PUBLIC_URL:-}
non_interactive=${MEMEX_NON_INTERACTIVE:-false}
start_services=${MEMEX_START_SERVICES:-true}
no_browser=${MEMEX_NO_BROWSER:-false}

if [ -n "${MEMEX_INSTALL_DIR:-}" ]; then
    install_dir=$MEMEX_INSTALL_DIR
elif [ -f "$script_dir/server/launcher/cli.mjs" ]; then
    install_dir=$script_dir
elif [ -f "$script_dir/../../../server/launcher/cli.mjs" ]; then
    install_dir=$(CDPATH='' cd -- "$script_dir/../../.." && pwd)
else
    install_dir=/opt/memex/current
fi

say() {
    printf '%s\n' "$*"
}

die() {
    printf 'Memex installer: %s\n' "$*" >&2
    exit 1
}

usage() {
    cat <<'EOF'
Memex Self-Hosted Native Installer (no Docker)

Usage:
  install.sh [options]

Options:
  --install-dir <path>    Install/release root (default: /opt/memex/current or bundle dir)
  --home <path>           Launcher state/data home (default: /var/lib/memex)
  --env-file <path>       Environment file path (default: /etc/memex/memex.env)
  --user <name>           Linux systemd service user (default: memex)
  --release-url <url>     Release tarball URL when installing outside a bundle
  --release-sha256 <hex>  Optional SHA-256 checksum for the release tarball
  --url <origin>          Override the detected HTTPS address (also MEMEX_PUBLIC_URL).
                          Use http://localhost:8088 for private access.
  --non-interactive       Reuse --env-file and secure unclaimed public setup
  --no-browser            Skip opening the setup page
  --no-start              Install and enable systemd units without starting them now
  -h, --help              Show this help
EOF
}

while [ "$#" -gt 0 ]; do
    case "$1" in
        --install-dir|--home|--env-file|--user|--release-url|--release-sha256|--url)
            [ "$#" -ge 2 ] || die "$1 requires a value"
            case "$1" in
                --install-dir) install_dir=$2 ;;
                --home) memex_home=$2 ;;
                --env-file) env_file=$2 ;;
                --user) service_user=$2 ;;
                --release-url) release_url=$2 ;;
                --release-sha256) release_sha256=$2 ;;
                --url) public_url=$2 ;;
            esac
            shift 2
            ;;
        --non-interactive) non_interactive=true; shift ;;
        --no-browser) no_browser=true; shift ;;
        --no-start) start_services=false; shift ;;
        -h|--help) usage; exit 0 ;;
        *) die "Unknown option: $1 (run with --help)" ;;
    esac
done

run_step() {
    step_log=$(mktemp)
    step_status=0
    "$@" >"$step_log" 2>&1 || step_status=$?
    if [ "$step_status" -eq 0 ]; then
        rm -f "$step_log"
        return 0
    fi
    cat "$step_log" >&2
    rm -f "$step_log"
    return "$step_status"
}

swap_in_use() {
    if [ -e "${MEMEX_SWAP_DIR:-}$1" ] || [ -L "${MEMEX_SWAP_DIR:-}$1" ]; then
        return 0
    fi
    [ -r "$fstab_file" ] && grep -Eq "^[[:space:]]*$1([[:space:]]|\$)" "$fstab_file"
}

check_linux_memory() {
    meminfo_file=${MEMEX_MEMINFO_FILE:-/proc/meminfo}
    [ -r "$meminfo_file" ] || return 0
    mem_kb=0
    swap_kb=0
    while read -r key value _ || [ -n "$key" ]; do
        case "$key" in
            MemTotal:) mem_kb=$value ;;
            SwapTotal:) swap_kb=$value ;;
        esac
    done < "$meminfo_file"
    case "$mem_kb:$swap_kb" in *[!0-9:]*) return 0 ;; esac
    [ "$mem_kb" -gt 0 ] || return 0
    total_mb=$(((mem_kb + swap_kb) / 1024))
    [ "$total_mb" -ge 1400 ] && return 0

    fstab_file=${MEMEX_FSTAB_FILE:-/etc/fstab}
    swap_file=/swapfile
    if swap_in_use "$swap_file"; then
        swap_file=/swapfile-memex
        swap_n=2
        while swap_in_use "$swap_file"; do
            swap_file="/swapfile-memex-${swap_n}"
            swap_n=$((swap_n + 1))
        done
    fi
    if [ "$(id -u)" -eq 0 ]; then
        swap_cmd=
        fstab_append=">> /etc/fstab"
    else
        swap_cmd="sudo "
        fstab_append="| sudo tee -a /etc/fstab >/dev/null"
    fi
    cat >&2 <<EOF
Not enough memory to install Memex: found ${total_mb} MB ($((mem_kb / 1024)) MB RAM + $((swap_kb / 1024)) MB swap).
Installation needs at least 1,400 MB total (512 MB RAM is enough to run Memex on Eco afterwards).

Add 1 GB of swap, then re-run the installer:
  ${swap_cmd}fallocate -l 1G ${swap_file}
  ${swap_cmd}chmod 600 ${swap_file}
  ${swap_cmd}mkswap ${swap_file}
  ${swap_cmd}swapon ${swap_file}
  echo '${swap_file} none swap sw 0 0' ${fstab_append}
EOF
    exit 1
}

check_linux_sudo() {
    [ "$(id -u)" -eq 0 ] && return 0
    command -v sudo >/dev/null 2>&1 || {
        echo "Root privileges are required. Run this command as root, or install sudo and run it in a terminal." >&2
        exit 1
    }
    sudo -n true >/dev/null 2>&1 && return 0
    tty_device=${MEMEX_TTY_DEVICE:-/dev/tty}
    if ! ( exec <"$tty_device" && [ -t 0 ] ) 2>/dev/null; then
        echo "sudo requires a password, and no terminal is available to ask for it. Run this command in a terminal, configure passwordless sudo, or run it as root." >&2
        exit 1
    fi
    # Redirect the user's terminal so piped invocations can still prompt.
    # shellcheck disable=SC2024
    sudo -v <"$tty_device" || {
        echo "Could not obtain root privileges with sudo. Run this command in a terminal or as root." >&2
        exit 1
    }
}

check_linux_preflight() {
    command -v apt-get >/dev/null 2>&1 || {
        echo "Memex automatic installation requires apt-get. Supported systems: Debian and Ubuntu." >&2
        exit 1
    }
    check_linux_memory
    check_linux_sudo
}

as_root() {
    if [ "$(id -u)" -eq 0 ]; then
        "$@"
    elif command -v sudo >/dev/null 2>&1; then
        sudo "$@"
    else
        die "This step requires root privileges. Re-run as root or install sudo."
    fi
}

as_install_owner() {
    if [ "$os" = "Linux" ]; then
        as_root "$@"
    else
        "$@"
    fi
}

as_service_user() {
    as_root runuser -u "$service_user" -- "$@"
}

as_runtime_user() {
    if [ "$os" = "Linux" ]; then
        as_service_user "$@"
    else
        "$@"
    fi
}

launcher() {
    owner=$1
    shift
    "$owner" "$node_bin" "$launcher_cli" "$@" \
        --mode self-hosted --home "$memex_home" --repo-root "$install_dir"
}

apt_install() {
    run_step as_root env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends "$@"
}

protected_path() {
    names=$(namei -l -- "$1") || return 1
    printf '%s\n' "$names" | awk 'NR>1 && ($2!="root" || ($1!~/^l/ && $1~/^.....w|^........w/)) {exit 1}'
}

node_major() {
    bin=$1
    "$bin" -p "process.versions.node.split('.')[0]" 2>/dev/null || printf '0'
}

find_node24() {
    for candidate in "${MEMEX_NODE_BIN:-}" "$(command -v node 2>/dev/null || true)" \
        /opt/homebrew/opt/node@24/bin/node /usr/local/opt/node@24/bin/node /usr/bin/node; do
        [ -x "$candidate" ] || continue
        [ "$os" != Linux ] || protected_path "$candidate" || continue
        if [ "$(node_major "$candidate")" -ge 24 ]; then
            printf '%s' "$candidate"
            return 0
        fi
    done
    return 1
}

install_linux_os_prerequisites() {
    say "Installing Linux prerequisites..."
    run_step as_root apt-get update -qq
    apt_install ca-certificates curl gnupg git openssh-client xz-utils lsb-release

    # shellcheck disable=SC1091
    codename=$(. /etc/os-release 2>/dev/null && printf '%s' "${VERSION_CODENAME:-}")
    if [ -z "$codename" ] && command -v lsb_release >/dev/null 2>&1; then
        codename=$(lsb_release -cs)
    fi
    [ -n "$codename" ] || die "Could not determine Debian/Ubuntu release codename for PGDG apt repository."

    say "Configuring official PGDG apt repository for pgBackRest ${pgbackrest_version}..."
    pgdg_key=/usr/share/postgresql-common/pgdg/apt.postgresql.org.asc
    as_root install -d "$(dirname "$pgdg_key")"
    as_root curl -fsSL https://www.postgresql.org/media/keys/ACCC4CF8.asc -o "$pgdg_key"
    printf 'deb [signed-by=%s] https://apt.postgresql.org/pub/repos/apt %s-pgdg main\n' \
        "$pgdg_key" "$codename" | as_root tee /etc/apt/sources.list.d/pgdg.list >/dev/null
    run_step as_root apt-get update -qq

    say "Installing pinned pgBackRest (${pgbackrest_version})..."
    apt_install "pgbackrest=${pgbackrest_version}-1.pgdg*"
}

ensure_node24() {
    if node_bin=$(find_node24); then
        say "Using Node.js $("$node_bin" -v) at $node_bin"
        return 0
    fi

    case "$os" in
        Linux)
            say "Installing Node.js 24 from NodeSource..."
            tmp_nodesource=$(mktemp)
            trap 'rm -f "$tmp_nodesource"' EXIT INT TERM
            curl -fsSL https://deb.nodesource.com/setup_24.x -o "$tmp_nodesource"
            run_step as_root bash "$tmp_nodesource"
            rm -f "$tmp_nodesource"
            apt_install nodejs
            ;;
        Darwin)
            if command -v brew >/dev/null 2>&1; then
                say "Installing Node.js 24 via Homebrew..."
                brew install node@24
            else
                die "Node.js 24+ is required on macOS. Install it via Homebrew (brew install node@24) or https://nodejs.org and re-run."
            fi
            ;;
    esac

    node_bin=$(find_node24) || die "Node.js 24+ was installed but could not be found on PATH."
    say "Using Node.js $("$node_bin" -v) at $node_bin"
}

fetch_release_if_needed() {
    if [ -f "$install_dir/server/launcher/cli.mjs" ]; then
        say "Using Memex release at $install_dir"
        return 0
    fi

    [ -n "$release_url" ] || die "No local release found at $install_dir and MEMEX_RELEASE_URL is empty."
    command -v curl >/dev/null 2>&1 || die "curl is required to download the Memex release."
    command -v tar >/dev/null 2>&1 || die "tar is required to unpack the Memex release."

    tmp_release_dir=$(mktemp -d)
    trap 'rm -rf "$tmp_release_dir"' EXIT INT TERM
    archive_path="$tmp_release_dir/memex-self-hosted.tar.gz"

    say "Downloading Memex release from $release_url..."
    curl -fsSL "$release_url" -o "$archive_path"

    if [ -n "$release_sha256" ]; then
        if command -v sha256sum >/dev/null 2>&1; then
            actual_sha=$(sha256sum "$archive_path")
        elif command -v shasum >/dev/null 2>&1; then
            actual_sha=$(shasum -a 256 "$archive_path")
        else
            die "sha256sum or shasum is required to verify MEMEX_RELEASE_SHA256."
        fi
        actual_sha=${actual_sha%% *}
        [ "$actual_sha" = "$release_sha256" ] || die "Release checksum mismatch (expected $release_sha256, got $actual_sha)."
    fi

    extract_dir="$tmp_release_dir/extracted"
    mkdir -p "$extract_dir"
    tar -xzf "$archive_path" -C "$extract_dir"

    unpacked_root=
    for candidate in "$extract_dir" "$extract_dir"/*; do
        if [ -f "$candidate/server/launcher/cli.mjs" ]; then
            unpacked_root=$candidate
            break
        fi
    done
    [ -n "$unpacked_root" ] || die "Downloaded release archive does not contain server/launcher/cli.mjs."

    release_target="$(dirname "$install_dir")/releases/$(date -u +%Y%m%d%H%M%S)"
    as_root mkdir -p "$release_target"
    as_root cp -R "$unpacked_root/." "$release_target/"
    as_root ln -sfn "$release_target" "$install_dir"
    rm -rf "$tmp_release_dir"
    say "Installed Memex release to $release_target (linked at $install_dir)"
}

ensure_service_user_and_dirs() {
    env_dir=$(dirname "$env_file")
    if [ "$os" = "Linux" ]; then
        if ! id "$service_user" >/dev/null 2>&1; then
            say "Creating system user '$service_user'..."
            as_root useradd --system --home-dir "$memex_home" --shell /usr/sbin/nologin --create-home "$service_user"
        fi
        service_uid=$(id -u "$service_user")
        service_gid=$(id -g "$service_user")
        [ "$service_uid" != 0 ] || die "Use a non-root service user."
        as_root install -d -m 0750 -o "$service_uid" -g "$service_gid" "$memex_home" "$env_dir"
    else
        service_uid=$(id -u)
        service_gid=$(id -g)
        mkdir -p "$memex_home" "$env_dir"
    fi
}

# Never follow service-owned links as root.
claim_env_file() {
    if as_root test -f "$env_file"; then
        as_root chown -h "${service_uid}:${service_gid}" "$env_file"
        as_service_user chmod 0600 "$env_file"
    fi
}

configure_instance() {
    configure_entry="$install_dir/client/touchpoints/self-hosting/setup/configure.mjs"
    [ -f "$configure_entry" ] || die "configure.mjs not found under $install_dir."

    if [ "$non_interactive" = true ] || { [ -z "$public_url" ] && as_install_owner test -f "$env_file" && as_install_owner grep -q '^JWT_SECRET=.' "$env_file"; }; then
        as_install_owner test -f "$env_file" || die "--non-interactive requires an existing env file at $env_file."
        if [ "$os" = Linux ]; then
            as_service_user "$node_bin" "$configure_entry" --env-path "$env_file" --ensure-setup
        fi
        say "Using existing configuration at $env_file."
        return 0
    fi

    if [ -f "$install_dir/release.env" ]; then
        [ "$os" != Linux ] || protected_path "$install_dir/release.env" || die "Unsafe release.env"
        set -a
        # shellcheck disable=SC1090,SC1091
        . "$install_dir/release.env"
        set +a
    fi

    say "Writing Memex configuration to $env_file..."
    set -- --env-path "$env_file" --home "$memex_home" --install-root "$install_dir"
    [ -n "$public_url" ] && set -- "$@" --url "$public_url"
    if [ "$os" = "Linux" ]; then
        as_root mkdir -p "$install_dir/secrets"
        as_service_user env \
            MEMEX_HOST_UID="$service_uid" \
            MEMEX_HOST_GID="$service_gid" \
            RAILWAY_PUBLIC_DOMAIN="${RAILWAY_PUBLIC_DOMAIN:-}" \
            RENDER_EXTERNAL_URL="${RENDER_EXTERNAL_URL:-}" \
            ${MEMEX_SERVER_VERSION:+MEMEX_SERVER_VERSION="$MEMEX_SERVER_VERSION"} \
            ${MEMEX_MIN_EXTENSION_VERSION:+MEMEX_MIN_EXTENSION_VERSION="$MEMEX_MIN_EXTENSION_VERSION"} \
            ${MEMEX_RECOMMENDED_EXTENSION_VERSION:+MEMEX_RECOMMENDED_EXTENSION_VERSION="$MEMEX_RECOMMENDED_EXTENSION_VERSION"} \
            ${MEMEX_SCHEMA_VERSION:+MEMEX_SCHEMA_VERSION="$MEMEX_SCHEMA_VERSION"} \
            ${MEMEX_RELEASE_MANIFEST_URL:+MEMEX_RELEASE_MANIFEST_URL="$MEMEX_RELEASE_MANIFEST_URL"} \
            ${MEMEX_RELEASE_KEY_ID:+MEMEX_RELEASE_KEY_ID="$MEMEX_RELEASE_KEY_ID"} \
            "$node_bin" "$configure_entry" --detect-url "$@"
    else
        MEMEX_HOST_UID="$service_uid" MEMEX_HOST_GID="$service_gid" \
            "$node_bin" "$configure_entry" "$@"
    fi
}

read_public_origin() {
    as_install_owner sed -n 's/^MEMEX_PUBLIC_ORIGIN=//p' "$env_file" | tr -d '"' | tail -n 1
}

open_setup_page() {
    origin=$(read_public_origin)
    [ -n "$origin" ] || die "MEMEX_PUBLIC_ORIGIN is missing from $env_file."
    setup_url="$origin/get-started"
    say ""
    say "Memex is running at $origin."
    if [ "$os" = "Linux" ]; then
        case "$origin" in
            http://localhost:8088)
                say "Memex is private. From another computer, open an SSH tunnel first."
                say "Replace user@your-server with your SSH login and keep this command running:"
                say "  ssh -N -L 8088:127.0.0.1:8088 user@your-server"
                ;;
            https://*)
                say "Allow inbound ports 80 and 443. The first HTTPS certificate may take a minute."
                say "Claim your instance before sharing its address."
                ;;
        esac
        operator="$install_dir/bin/memex"
        [ -f "$operator" ] || operator="$install_dir/client/touchpoints/self-hosting/bin/memex"
        recovery=$(as_service_user "$node_bin" "$configure_entry" --env-path "$env_file" --setup-command "$operator")
        # A cloud console can record even a terminal's output.
        if [ ! -t 1 ] || [ "$non_interactive" = true ] || [ "${MEMEX_HIDE_SETUP_LINK:-false}" = true ]; then
            say "To get your setup link, run $recovery in a private terminal on this server."
            say "After setup, install the Memex extension and open $origin/auth"
            return 0
        fi
        setup_url=$(as_service_user env MEMEX_ENV_FILE="$env_file" MEMEX_NODE_BIN="$node_bin" sh "$operator" setup)
        case "$setup_url" in
            */api/setup/start\?token=*)
                say "Keep this link private. It grants the first administrator account."
                say "To see it again, run $recovery."
                # Keep the link out of process arguments and desktop opener logs.
                no_browser=true
                ;;
        esac
    fi
    say ""
    say "Next steps:"
    say "1. Complete setup: $setup_url"
    say "2. Install the Memex extension and open $origin/auth"
    if [ "$no_browser" = "true" ]; then
        return 0
    fi
    if [ "$os" = "Darwin" ]; then
        open "$setup_url" >/dev/null 2>&1 || true
    elif command -v xdg-open >/dev/null 2>&1 && [ -n "${DISPLAY:-}" ]; then
        xdg-open "$setup_url" >/dev/null 2>&1 || true
    fi
}

main() {
    say "Memex Self-Hosted Native Installer (${os}/${arch})"
    case "$os" in
        Linux)
            check_linux_preflight
            caller_mask=$(umask)
            umask 022
            install_linux_os_prerequisites
            ;;
        Darwin)
            command -v git >/dev/null 2>&1 || die "git is required on macOS (install Xcode Command Line Tools)."
            command -v ssh >/dev/null 2>&1 || die "openssh-client (ssh) is required on macOS."
            ;;
        *)
            die "Unsupported operating system: $os"
            ;;
    esac

    ensure_node24
    fetch_release_if_needed
    ensure_service_user_and_dirs

    launcher_cli="$install_dir/server/launcher/cli.mjs"
    [ -f "$launcher_cli" ] || die "Launcher CLI missing at $launcher_cli."

    say "Installing Memex runtime binaries..."
    if [ "$os" = Linux ]; then
        protected_path "$launcher_cli" || die "Use a root-owned release."
        unsafe=$(as_root find -H "$install_dir" ! -type l \( ! -uid 0 -o -perm /022 \) -print -quit)
        [ -z "$unsafe" ] || die "Unprotected release file: $unsafe"
        launcher as_root install node-deps --env-file /dev/null
        umask "$caller_mask"
        launcher as_service_user install all --skip-node-deps
        claim_env_file
    else
        launcher as_install_owner install all
    fi

    configure_instance

    say "Preparing PostgreSQL cluster and running migrations..."
    launcher as_runtime_user prepare --skip-seed --env-file "$env_file"

    if [ "$os" = "Linux" ]; then
        say "Installing and enabling systemd units..."
        set -- systemd install --env-file "$env_file" --node-bin "$node_bin" --user "$service_user"
        [ "$start_services" = "true" ] && set -- "$@" --start
        launcher as_root "$@"
        say "Memex is installed under systemd (target: memex.target)."
        say "Inspect status with: systemctl status memex.target"
    elif [ "$start_services" = "true" ]; then
        say "Starting Memex services..."
        launcher as_install_owner start all --env-file "$env_file"
    fi

    if [ "$start_services" = "false" ]; then
        say "Memex is configured at $env_file. Start it with: memex start"
        return 0
    fi

    say "Waiting for Memex to be ready..."
    launcher as_runtime_user wait-ready core --env-file "$env_file"
    open_setup_page
}

main "$@"
