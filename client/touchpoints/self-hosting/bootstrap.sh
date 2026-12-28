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
exec sh "$install_root/install.sh" "$@"
