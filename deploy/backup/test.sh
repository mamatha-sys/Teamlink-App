#!/usr/bin/env bash
# shellcheck disable=SC2016
# For developers: a real backup and restore on a local PostgreSQL, without Docker.
#   PGHOST=localhost PGUSER=.. PGPASSWORD=.. TEST_NAME=mytest ./test.sh
# The login must be a database administrator. It makes and deletes the database and
# the login "<TEST_NAME>_backup_test" and nothing else.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
export PGDATABASE=${TEST_NAME:?}_backup_test
export DB_OWNER=$PGDATABASE
work=$(mktemp -d)
export STORAGE_DIR=$work/files BACKUP_DIR=$work/backups BACKUP_KEY=test-key
admin() { psql -X -q -v ON_ERROR_STOP=1 -d postgres -c "$1"; }
value() { psql -X -qAt -v ON_ERROR_STOP=1 -c "$1"; }
clean() { rm -rf "$work"; admin "DROP DATABASE IF EXISTS $PGDATABASE WITH (FORCE)"; admin "DROP ROLE IF EXISTS $DB_OWNER"; }
trap clean EXIT
ok() { echo "ok    $1"; }
same() { if [ "$2" = "$3" ]; then ok "$1"; else echo "WRONG $1: expected '$2', found '$3'"; exit 1; fi; }
refused() { local what=$1; shift; if "$@" 2>"$work/err"; then echo "WRONG $what: it was accepted"; exit 1; fi; ok "$what ($(tail -1 "$work/err" | cut -c21-90))"; }
print() { # everything in the database and the files, as one number
  { pg_dump --data-only --inserts | grep -v '^\\\(un\)\?restrict' | sort; (cd "$STORAGE_DIR" && find . -type f -exec sha256sum {} + | sort -k2); } | sha256sum | cut -c1-16
}

admin "CREATE ROLE $DB_OWNER LOGIN PASSWORD 'test'"
admin "CREATE DATABASE $PGDATABASE OWNER $DB_OWNER"
export DATABASE_URL="postgresql://$DB_OWNER:test@$PGHOST:${PGPORT:-5432}/$PGDATABASE"
export DATA_KEY=dGVzdHRlc3R0ZXN0dGVzdHRlc3R0ZXN0dGVzdHRlc3Q= APP_URL=http://localhost
cd "$here/../../server"
npx prisma migrate deploy >/dev/null 2>&1; ok "tables made by a login that is not an administrator"
node prisma/seed-demo.js >/dev/null; ok "demo data: $(value 'SELECT count(*) FROM "AuditLog"') audit records, $(find "$STORAGE_DIR" -type f | wc -l) files"

before=$(print)
name=$(bash "$here/backup.sh" 2>/dev/null); ok "backup $name"
same "nothing readable inside" 0 "$(grep -rlaE 'PGDMP|AuditLog|%PDF' "$BACKUP_DIR/$name" | wc -l)"
bash "$here/restore.sh" check latest 2>"$work/err" || { cat "$work/err"; exit 1; }; ok "check of a good backup"
same "the check changed nothing" "$before" "$(print)"

value 'UPDATE "Partner" SET "name" = $$Changed$$' ; victim=$(find "$STORAGE_DIR" -type f | head -1); rm "$victim"; echo extra > "$STORAGE_DIR/extra"
[ "$before" != "$(print)" ]; ok "live data damaged on purpose"
damaged=$(print)

refused "wrong key" env BACKUP_KEY=wrong bash "$here/restore.sh" replace "$name"
same "the live data is as it was" "$damaged" "$(print)"
cp -r "$BACKUP_DIR/$name" "$BACKUP_DIR/teamlink-20200101-000000"
truncate -s -2000 "$BACKUP_DIR/teamlink-20200101-000000/database.gpg"
refused "a cut-off backup" bash "$here/restore.sh" replace teamlink-20200101-000000
same "the live data is as it was" "$damaged" "$(print)"
refused "a name that is not a backup" bash "$here/restore.sh" replace ../../etc

bash "$here/restore.sh" replace "$name" 2>/dev/null
same "restored exactly" "$before" "$(print)"
same "the portal's login still owns the tables" "$DB_OWNER" "$(value "SELECT DISTINCT tableowner FROM pg_tables WHERE schemaname = 'public'")"
refused "the audit log can still not be edited" psql -X -q "$DATABASE_URL" -v ON_ERROR_STOP=1 -c 'UPDATE "AuditLog" SET "action" = $$x$$'
same "no half-restored database left" 0 "$(psql -X -qAt -d postgres -c "SELECT count(*) FROM pg_database WHERE datname = '${PGDATABASE}_restoring'")"

# Retention: older than 30 days goes, but never the newest 7.
rm -rf "$BACKUP_DIR"/teamlink-2020*
for d in 5 20 40 41 42 43 44 45 46; do mkdir "$BACKUP_DIR/teamlink-$(date -u -d "$d days ago" +%Y%m%d-%H%M%S)"; done
bash "$here/backup.sh" --keep-all >/dev/null 2>&1
same "--keep-all deletes nothing" 11 "$(find "$BACKUP_DIR" -name 'teamlink-*' | wc -l)"
bash "$here/backup.sh" >/dev/null 2>&1
same "old backups deleted, newest 7 kept" 7 "$(find "$BACKUP_DIR" -name 'teamlink-*' | wc -l)"
for d in 1 2 3 4 6 7 8; do mkdir "$BACKUP_DIR/teamlink-$(date -u -d "$d days ago" +%Y%m%d-%H%M%S)"; done
bash "$here/backup.sh" >/dev/null 2>&1
same "none older than 30 days when there are enough new ones" 0 "$(find "$BACKUP_DIR" -name 'teamlink-*' -printf '%f\n' | awk -v o="teamlink-$(date -u -d '30 days ago' +%Y%m%d)" '$0 < o' | wc -l)"
echo "All good."
