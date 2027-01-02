#!/bin/bash
# Run only against an isolated Compose project. Its volume is disposable.
set -euo pipefail
cd "$(dirname "$0")"
export MEMEX_PORT=${MEMEX_PORT:-18090}
export MEMEX_PUBLIC_ORIGIN=http://localhost:$MEMEX_PORT
: "${MEMEX_IMAGE:?Provide a local image to test}"
project="memex-test-$(openssl rand -hex 6)"
backup=$(mktemp)
compose() { docker compose -p "$project" -f compose.yaml "$@"; }
inside() { compose exec -T memex "$@"; }
cleanup() {
    if [[ $? != 0 ]]; then compose logs --tail 60; fi
    rm -f "$backup"
    compose down --volumes
}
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
    inside bash -ec '/opt/memex/programs/postgres/*/*/bin/psql -h /tmp/memex-pg-* -p 54322 -U postgres -d postgres -v ON_ERROR_STOP=1 -Atc "$1"' bash "$1"
}
fingerprint() {
    inside sh -ec 'grep -E "^(JWT_SECRET|MEMEX_INSTANCE_ID|POSTGRES_PASSWORD)=" /data/memex.env | sha256sum; sha256sum /data/state/backup-recovery-key'
}
start
before=$(fingerprint)
# Core also exits cleanly after going idle. Its watchdog must keep serving
# the same instance without restarting the database or the container.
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
sql "CREATE TABLE docker_probe (value integer); INSERT INTO docker_probe VALUES (42);"
inside sh -ec 'test -s /data/data/postgres/pgdata/PG_VERSION && echo persisted >/data/state/recreate-test'
inside sh -ec 'echo retained >/backups/probe'
compose down
start
inside grep -qx retained /backups/probe
test "$before" = "$(fingerprint)"
test "$(sql 'SELECT value FROM docker_probe')" = 42
inside grep -qx persisted /data/state/recreate-test
inside sed -i '/^MEMEX_IDLE_SLEEP_MINUTES=/d' /data/memex.env
inside sh -ec 'echo MEMEX_IDLE_SLEEP_MINUTES=1 >> /data/memex.env'
compose stop
compose run --rm -T --no-deps --entrypoint tar memex -C / -czf - data backups > "$backup"
compose down --volumes
compose run --rm -T --no-deps --entrypoint tar memex -C / -xzf - < "$backup"
export MEMEX_PUBLIC_ORIGIN=https://memex.example.com/
compose up -d --pull never --wait --wait-timeout 240
test "$before" = "$(fingerprint)"
test "$(sql 'SELECT value FROM docker_probe')" = 42
inside grep -qx retained /backups/probe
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
# Leave the gateway idle. The first request while core restarts must reach
# the replacement process, which must remember the administrator.
inside node --input-type=module <<'JS'
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import { setTimeout as pause } from 'node:timers/promises'
const read = () => JSON.parse(readFileSync('/data/state/pids/core.json', 'utf8'))
const { pid, supervisorPid } = read()
// The scheduled wake guard can postpone idle restart across a quarter hour.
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
