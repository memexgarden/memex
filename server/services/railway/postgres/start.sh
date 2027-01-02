#!/bin/sh
# Postgres refuses to run as root, which is the user of a Railpack container.
# The volume belongs to root at the first start.
set -eu

if [ "$(id -u)" = 0 ]; then
    id postgres >/dev/null 2>&1 || useradd --system --user-group --uid 999 --no-create-home postgres
    if [ "$(stat -c %U "$MEMEX_LAUNCHER_DATA_DIR")" != postgres ]; then
        chown -R postgres:postgres "$MEMEX_LAUNCHER_DATA_DIR"
    fi
    # The launcher keeps its state there, outside the volume.
    install -d -o postgres -g postgres /var/lib/memex
    exec setpriv --reuid=postgres --regid=postgres --init-groups /bin/sh "$0" "$@"
fi
exec /bin/sh server/launcher/exec.sh postgres "$@"
