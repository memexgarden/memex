#!/bin/sh
# Writes the upload archive of the copy job:
#   sh stage.sh <archive.tar.gz> [migrations.txt]
# migrations.txt, one file name per line, limits the migrations the job applies
# to the new database, for example to those the old database has.
set -eu
archive=$1
only=${2:-}
here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$here/../../.." && pwd)
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
mkdir -p "$stage/server/scripts/database" "$stage/server/database" "$stage/server/services/railway/auth"
cp "$here/railpack.json" "$here/railway.json" "$here/run.sh" "$stage/"
cat > "$stage/package.json" <<'EOF'
{
    "name": "memex-database-copy",
    "private": true,
    "type": "module",
    "engines": {
        "node": ">=24 <25"
    },
    "dependencies": {
        "pg": "8.20.0"
    }
}
EOF
(cd "$repo" && node "$repo/scripts/build-tools/bundle-migration-runner.mjs" "$stage/server/scripts/database/migrate.mjs")
cp "$repo/server/scripts/database/migration-plan.mjs" "$stage/server/scripts/database/"
cp -R "$repo/server/scripts/database/cutover" "$stage/server/scripts/database/"
if [ -n "$only" ]; then
    mkdir -p "$stage/server/database/migrations"
    while IFS= read -r name; do
        [ -n "$name" ] || continue
        cp "$repo/server/database/migrations/$name" "$stage/server/database/migrations/"
    done < "$only"
else
    cp -R "$repo/server/database/migrations" "$stage/server/database/"
fi
(cd "$repo" && node --input-type=module -e '
  import { writeMigrationOrder } from "./server/scripts/database/migration-plan.mjs";
  writeMigrationOrder(process.cwd(), process.argv[1], Boolean(process.argv[2]));
' "$stage/server/database/migrations" "$only")
cp "$repo/server/services/railway/auth/credential.mjs" "$repo/server/services/railway/auth/provision-role.sql" \
    "$stage/server/services/railway/auth/"
COPYFILE_DISABLE=1 tar -czf "$archive" -C "$stage" .
echo "$archive"
