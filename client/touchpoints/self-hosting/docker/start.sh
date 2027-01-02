#!/bin/bash
set -euo pipefail
umask 077
: "${MEMEX_PUBLIC_ORIGIN:?Set MEMEX_PUBLIC_ORIGIN to the public HTTPS URL}"
case "${MEMEX_DOCKER_INGRESS:-}" in
    proxy) export MEMEX_INTERNAL_READINESS_URL=http://127.0.0.1:8080/readyz ;;
    direct) [[ "$MEMEX_PUBLIC_ORIGIN" == https://* ]] || exit 64 ;;
    *) echo "Set MEMEX_DOCKER_INGRESS to proxy or direct" >&2; exit 64 ;;
esac

# Load read-only shared container secrets when mounted by Compose.
secrets_dir="${MEMEX_SECRETS_DIR:-/run/memex-secrets}"
if [[ -z "${POSTGRES_PASSWORD:-}" && -r "$secrets_dir/postgres-password" ]]; then
    POSTGRES_PASSWORD=$(tr -d '\r\n' < "$secrets_dir/postgres-password")
    export POSTGRES_PASSWORD
fi
if [[ -z "${QDRANT_API_KEY:-}" && -r "$secrets_dir/qdrant-api-key" ]]; then
    QDRANT_API_KEY=$(tr -d '\r\n' < "$secrets_dir/qdrant-api-key")
    export QDRANT_API_KEY
fi
if [[ -z "${MEMEX_UPDATER_TOKEN_FILE:-}" && -r "$secrets_dir/updater-token" ]]; then
    export MEMEX_UPDATER_TOKEN_FILE="$secrets_dir/updater-token"
fi

external_postgres=false
case "${POSTGRES_HOST:-}" in
    ""|127.0.0.1|localhost|::1|0.0.0.0|::) external_postgres=false ;;
    *) external_postgres=true ;;
esac

# PID numbers can belong to unrelated processes after a container replacement.
exec 9>/data/instance.lock
flock -n 9 || { echo "Another container owns this volume" >&2; exit 1; }
if [[ "$external_postgres" == false && -d /data/data/postgres/pgdata ]] && ! grep -q '^JWT_SECRET=.' "$MEMEX_ENV_FILE"; then
    echo "Missing instance credentials. Restore the complete /data volume." >&2
    exit 1
fi
rm -rf -- /data/state/pids
rm -f /tmp/memex-ready
set -a
# shellcheck source=/dev/null
source ./release.env
set +a

node client/touchpoints/self-hosting/setup/configure.mjs \
    --env-path "$MEMEX_ENV_FILE" --home /data --install-root "$PWD" \
    --detect-url --url "$MEMEX_PUBLIC_ORIGIN"
# Configure writes the canonical origin and database password into MEMEX_ENV_FILE.
unset MEMEX_PUBLIC_ORIGIN
unset POSTGRES_PASSWORD

if [[ "$external_postgres" == true ]]; then
    pg_ready=false
    for _ in $(seq 1 60); do
        if pg_isready -q -h "$POSTGRES_HOST" -p "${POSTGRES_PORT:-5432}" -U "${POSTGRES_USER:-postgres}"; then
            pg_ready=true
            break
        fi
        sleep 1
    done
    if [[ "$pg_ready" != true ]]; then
        echo "External Postgres at $POSTGRES_HOST:${POSTGRES_PORT:-5432} did not become ready." >&2
        exit 1
    fi
fi

launcher() { node server/launcher/cli.mjs "$@"; }
launcher prepare --skip-seed

# ShellCheck cannot see the EXIT trap when it also handles termination.
# shellcheck disable=SC2329
stop_memex() {
    trap - EXIT TERM INT
    rm -f /tmp/memex-ready
    if [[ -n "${ops:-}" ]]; then
        kill "$ops" 2>/dev/null || true
        wait "$ops" || true
    fi
    launcher stop all
}
trap 'stop_memex' EXIT
trap 'exit 0' TERM INT
# Detached launch uses the same watchdogs and on-demand services as native Memex.
launcher start all
launcher wait-ready core
node client/touchpoints/self-hosting/ops/runner.mjs &
ops=$!
touch /tmp/memex-ready
echo 'Memex started. Run docker compose exec memex bin/memex setup in a private terminal.'
# A healthcheck alone cannot restart a Docker container. Check process
# ownership without sending traffic that keeps the sleeping services awake.
check_services() {
    local file pid
    for file in /data/state/pids/*.json; do
        case "$file" in *.spec.json|*.watchdog.json) continue ;; esac
        [[ -e "$file" ]] || continue
        pid=$(sed -n 's/^  "pid": \([0-9]*\).*/\1/p' "$file") || return 1
        if [[ -z "$pid" ]] || ! kill -0 "$pid" 2>/dev/null; then
            echo "Missing process for $file" >&2
            return 1
        fi
    done
    [[ -s /data/state/pids/gateway.json ]] || return 1
    if [[ "$external_postgres" == false ]]; then
        [[ -s /data/state/pids/postgres.json ]] || return 1
    fi
}

# Setup and performance changes can restart services in place.
failures=0
while (( failures < 3 )); do
    sleep 30 &
    timer=$!
    wait -n "$timer" "$ops" || exit 1
    kill -0 "$ops" 2>/dev/null || exit 1
    if check_services; then failures=0; else failures=$((failures + 1)); fi
done
echo 'A Memex service stopped. Restarting the container.' >&2
exit 1
