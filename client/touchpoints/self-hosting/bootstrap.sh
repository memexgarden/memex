#!/bin/sh
set -eu

bundle_url=
bundle_sha256=
install_root=
native_version=

while [ "$#" -gt 0 ]; do
    case "$1" in
        --bundle-url) bundle_url=$2; shift 2 ;;
        --sha256) bundle_sha256=$2; shift 2 ;;
        --install-root) install_root=$2; shift 2 ;;
        --native-version) native_version=$2; shift 2 ;;
        --) shift; break ;;
        *) echo "Unknown option: $1" >&2; exit 64 ;;
    esac
done

[ -n "$bundle_url" ] || { echo "--bundle-url is required" >&2; exit 64; }
[ -n "$bundle_sha256" ] || { echo "--sha256 is required" >&2; exit 64; }
[ -n "$native_version" ] || { echo "--native-version is required" >&2; exit 64; }
[ -n "$install_root" ] || { echo "--install-root is required" >&2; exit 64; }

# Keep the installer's other arguments in order. Resolve the destination
# here, before checking for an existing installation or unpacking anything.
remaining=$#
directory_set=false
while [ "$remaining" -gt 0 ]; do
    case "$1" in
        --install-dir)
            if [ "$directory_set" = true ] || [ "$remaining" -lt 2 ] || [ -z "$2" ] || [ "${2#--}" != "$2" ]; then
                echo "Specify --install-dir once with a directory path." >&2
                exit 64
            fi
            directory_set=true
            install_root=$2
            shift 2
            remaining=$((remaining - 2))
            ;;
        --release-url|--release-sha256)
            echo "The website installer uses a signed release. Cannot override $1." >&2
            exit 64
            ;;
        --help|-h) set -- --help; break ;;
        *)
            set -- "$@" "$1"
            shift
            remaining=$((remaining - 1))
            ;;
    esac
done

case "$install_root" in
    /*) ;;
    *) install_root=$PWD/$install_root ;;
esac
while [ "$install_root" != / ] && [ "${install_root%/}" != "$install_root" ]; do
    install_root=${install_root%/}
done

if [ -e "$install_root" ] || [ -L "$install_root" ]; then
    echo "Memex already exists at $install_root. Use its admin update screen or run $install_root/install.sh to resume setup." >&2
    exit 1
fi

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

# Preflight checks duplicate install.sh because both scripts must run standalone.
check_linux_preflight() {
    command -v apt-get >/dev/null 2>&1 || {
        echo "Memex automatic installation requires apt-get. Supported systems: Debian and Ubuntu." >&2
        exit 1
    }
    check_linux_memory
    check_linux_sudo
}

case "${1:-}" in
    --help|-h) ;;
    *) [ "$(uname -s)" != "Linux" ] || check_linux_preflight ;;
esac

temporary=$(mktemp -d)
trap 'rm -rf "$temporary"' EXIT INT TERM
command -v sha256sum >/dev/null 2>&1 || {
    echo "sha256sum is required to verify the Memex release." >&2
    exit 1
}
echo "Downloading Memex $native_version..."
curl -q -fsSL --proto '=https' "$bundle_url" -o "$temporary/bundle.tar.gz" || {
    echo "Could not download Memex $native_version from $bundle_url." >&2
    exit 1
}
actual=$(sha256sum < "$temporary/bundle.tar.gz")
actual=${actual%% *}
[ "$actual" = "$bundle_sha256" ] || {
    echo "Installer checksum mismatch" >&2
    exit 1
}
# The service user needs to read the extracted release.
caller_mask=$(umask)
umask 022
mkdir -p "$temporary/extracted"
tar -xzf "$temporary/bundle.tar.gz" -C "$temporary/extracted"
bundle=$temporary/extracted/bundle
[ -f "$bundle/install.sh" ] || {
    echo "Installer bundle is malformed" >&2
    exit 1
}

if [ ! -f "$bundle/server/launcher/cli.mjs" ] ||
    ! grep -Fxq "MEMEX_SERVER_VERSION=$native_version" "$bundle/release.env"; then
    echo "The download is not the expected Memex $native_version release." >&2
    exit 1
fi
case "${1:-}" in
    --help|-h) sh "$bundle/install.sh" --help; exit ;;
esac

as_root() {
    if [ "$(id -u)" -eq 0 ]; then
        "$@"
    elif command -v sudo >/dev/null 2>&1; then
        sudo "$@"
    else
        echo "Run the installer as root or install sudo." >&2
        exit 1
    fi
}

# The native updater switches this symlink after checking each new release.
releases=$(dirname "$install_root")/releases
as_root mkdir -p "$releases"
target=$(as_root mktemp -d "$releases/$native_version-XXXXXXXX")
as_root cp -R "$bundle/." "$target/"
as_root chmod 0755 "$target"
as_root ln -s "$target" "$install_root"
rm -rf "$temporary"
export MEMEX_INSTALL_DIR="$install_root"
export MEMEX_RELEASE_URL="$bundle_url" MEMEX_RELEASE_SHA256="$bundle_sha256"
umask "$caller_mask"
exec sh "$install_root/install.sh" "$@"
