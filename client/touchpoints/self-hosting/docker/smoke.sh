#!/bin/bash
# Run only against an isolated Compose project. Its volumes are disposable.
set -euo pipefail
cd "$(dirname "$0")"
export MEMEX_PORT=${MEMEX_PORT:-18090}
export MEMEX_PUBLIC_ORIGIN=http://localhost:$MEMEX_PORT
: "${MEMEX_IMAGE:?Provide a local memex image to test}"
: "${MEMEX_POSTGRES_IMAGE:?Provide a local postgres image to test}"
: "${MEMEX_UPDATER_IMAGE:?Provide a local updater image to test}"
project="memex-test-$(openssl rand -hex 6)"
backup=$(mktemp)
compose() { docker compose -p "$project" -f compose.yaml "$@"; }
inside() { compose exec -T memex "$@"; }
cleanup() {
    local status=$?
    if [[ $status != 0 ]]; then
        echo "Smoke test failed (exit $status)" >&2
        compose logs --tail 80
    fi
    rm -f "$backup"
    compose down --volumes
}
trap 'echo "Failed at line $LINENO: $BASH_COMMAND" >&2' ERR
trap cleanup EXIT

start() {
    compose up -d --pull never --wait --wait-timeout 240
    curl -fsS --max-time 30 "$MEMEX_PUBLIC_ORIGIN/readyz" >/dev/null
    curl -fsS --max-time 30 "$MEMEX_PUBLIC_ORIGIN/api/v1/auth/healthz" >/dev/null
    curl -fsS --max-time 30 -H 'Accept: text/html' "$MEMEX_PUBLIC_ORIGIN/get-started" >/dev/null
    local discovery
    discovery=$(curl -fsS --max-time 30 "$MEMEX_PUBLIC_ORIGIN/.well-known/mem")
    grep -Fq "$MEMEX_PUBLIC_ORIGIN" <<<"$discovery"
    test "$(inside id -u)" -ne 0
}
sql() {
    compose exec -T postgres psql -U postgres -d postgres -v ON_ERROR_STOP=1 -Atc "$1"
}
fingerprint() {
    inside sh -ec 'grep -E "^(JWT_SECRET|MEMEX_INSTANCE_ID|POSTGRES_PASSWORD)=" /data/memex.env | sha256sum; sha256sum /data/state/backup-recovery-key'
}

start
# Verify isolation: no host ports on postgres, qdrant or updater, and docker.sock only on updater.
for svc in postgres qdrant updater; do
    cid=$(compose ps -q "$svc")
    published=$(docker inspect "$cid" --format '{{range $p, $b := .NetworkSettings.Ports}}{{if $b}}{{$p}}{{end}}{{end}}')
    test -z "$published"
done
for svc in memex postgres qdrant; do
    cid=$(compose ps -q "$svc")
    if docker inspect "$cid" --format '{{json .Mounts}}' | grep -Fq 'docker.sock'; then
        echo "Unexpected docker.sock mount on $svc" >&2
        exit 1
    fi
done
updater_cid=$(compose ps -q updater)
docker inspect "$updater_cid" --format '{{json .Mounts}}' | grep -Fq 'docker.sock'

# Verify external Qdrant refuses unauthenticated requests and accepts the auto-generated API key.
inside sh -ec 'code=$(curl -sS -o /dev/null -w "%{http_code}" --max-time 10 http://qdrant:6333/collections); test "$code" = 401 || test "$code" = 403'
inside sh -ec 'curl -fsS --max-time 10 -H "api-key: $(cat /run/memex-secrets/qdrant-api-key)" http://qdrant:6333/collections >/dev/null'

pg_cid_before=$(compose ps -q postgres)
qd_cid_before=$(compose ps -q qdrant)
before=$(fingerprint)

# Core exits cleanly on SIGTERM; watchdog restarts it without touching Postgres or Qdrant.
inside node --input-type=module <<'JS'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { setTimeout as pause } from 'node:timers/promises'
const read = () => JSON.parse(readFileSync('/data/state/pids/core.json', 'utf8'))
const { pid, supervisorPid } = read()
assert.ok(supervisorPid)
process.kill(pid, 'SIGTERM')
const deadline = Date.now() + 30000
while (read().pid === pid && Date.now() < deadline) await pause(250)
assert.notEqual(read().pid, pid)
assert.equal(read().supervisorPid, supervisorPid)
JS
inside node server/launcher/cli.mjs wait-ready core
curl -fsS --max-time 30 "$MEMEX_PUBLIC_ORIGIN/readyz" >/dev/null
test "$(compose ps -q postgres)" = "$pg_cid_before"
test "$(compose ps -q qdrant)" = "$qd_cid_before"

# Verify backup and restore via external Postgres + pg_dump/pg_restore inside memex.
sql "CREATE TABLE docker_probe (value integer); INSERT INTO docker_probe VALUES (42);"
inside node client/touchpoints/self-hosting/ops/runner.mjs backup
inside test -s /data/state/last-backup.json
backup_id=$(inside node -e "console.log(JSON.parse(require('node:fs').readFileSync('/data/state/last-backup.json','utf8')).backupId)")
sql "INSERT INTO docker_probe VALUES (99);"
inside node client/touchpoints/self-hosting/ops/runner.mjs restore "$backup_id"
test "$(sql 'SELECT count(*) FROM docker_probe')" = 1
test "$(sql 'SELECT value FROM docker_probe')" = 42

inside sh -ec 'echo persisted >/data/state/recreate-test'
inside sh -ec 'echo retained >/backups/probe'
compose down
export MEMEX_PUBLIC_ORIGIN=https://memex.example.com/
compose up -d --pull never --wait --wait-timeout 240
inside grep -qx retained /backups/probe
test "$before" = "$(fingerprint)"
test "$(sql 'SELECT value FROM docker_probe')" = 42
inside grep -qx persisted /data/state/recreate-test

# Exercise the public first claim without passing the setup token in argv.
inside node --input-type=module <<'JS'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
const link = new URL(execFileSync('bin/memex', ['setup'], { encoding: 'utf8' }).trim())
assert.equal(link.origin, new URL(process.env.MEMEX_PUBLIC_ORIGIN).origin)
assert.equal(link.pathname, '/api/setup/start')
assert.ok(link.searchParams.get('token'))
const gateway = 'http://127.0.0.1:8080'
const claim = (cookie) => fetch(gateway + '/api/setup/admin', {
  method: 'POST',
  headers: { 'content-type': 'application/json', cookie, origin: link.origin },
  body: JSON.stringify({ email: 'docker-test@example.com', password: randomUUID() }),
})
const refused = await claim('')
assert.equal(refused.status, 403)
assert.match((await refused.json()).message, /docker compose exec memex bin\/memex setup/)
const open = () => fetch(gateway + link.pathname + link.search, { redirect: 'manual' })
const response = await open()
assert.equal(response.status, 303)
assert.equal((await claim(response.headers.get('set-cookie').split(';')[0])).status, 201)
assert.equal((await open()).status, 403)
JS

inside sh -ec 'test "$(curl -sS -o /dev/null -w "%{http_code}" http://updater:8090/status)" = 401'
inside sh -ec 'curl -fsS -H "Authorization: Bearer $(cat /run/memex-secrets/updater-token)" http://updater:8090/status | grep -Fq "\"state\""'

# Verify idle sleep restarts core while preserving admin state and keeping postgres/qdrant up.
inside sed -i '/^MEMEX_IDLE_SLEEP_MINUTES=/d' /data/memex.env
inside sh -ec 'echo MEMEX_IDLE_SLEEP_MINUTES=1 >> /data/memex.env'
compose restart memex
for _ in $(seq 1 60); do
    if curl -fsS --max-time 5 "http://127.0.0.1:$MEMEX_PORT/readyz" >/dev/null 2>&1; then
        break
    fi
    sleep 1
done
curl -fsS --max-time 30 "http://127.0.0.1:$MEMEX_PORT/readyz" >/dev/null
inside node --input-type=module <<'JS'
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import { setTimeout as pause } from 'node:timers/promises'
const read = () => JSON.parse(readFileSync('/data/state/pids/core.json', 'utf8'))
const { pid, supervisorPid } = read()
const deadline = Date.now() + 240000
while (existsSync('/proc/' + pid) && Date.now() < deadline) await pause(100)
assert.ok(!existsSync('/proc/' + pid), 'core did not exit after idle timeout')
const state = await fetch('http://127.0.0.1:8080/api/setup/state', {
  signal: AbortSignal.timeout(30000),
})
assert.equal(state.status, 200)
assert.equal((await state.json()).needsAdmin, false)
assert.notEqual(read().pid, pid)
assert.equal(read().supervisorPid, supervisorPid)
JS
