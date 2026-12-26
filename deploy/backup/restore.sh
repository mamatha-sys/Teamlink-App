#!/usr/bin/env bash
# restore.sh check <backup|latest>    loads the backup beside the live data, tests it, removes it
# restore.sh replace <backup|latest>  the same, then puts it in place of the live data (stop the app first)
# The live data is not touched until the whole backup has been loaded.
source "$(dirname "$0")/common.sh"
mode=${1:-}
[ "$mode" = check ] || [ "$mode" = replace ] || fail "say check or replace"
backup=$(find_backup "${2:-latest}")
live=$PGDATABASE
owner=${DB_OWNER:-$PGUSER}
new=${live}_restoring
files=$STORAGE_DIR/.restoring
[ "$mode" = replace ] || files=$(mktemp -d)

sql() { psql -X -q -v ON_ERROR_STOP=1 -v live="$live" -v new="$new" -v owner="$owner" -d postgres; }
query() { psql -X -q -At -v ON_ERROR_STOP=1 -d "$new" -c "$1"; }

exec 8>"$BACKUP_DIR/.lock"
flock -w 3600 8 || fail "a backup is still running"
clean() { rm -rf "$files"; sql <<<'DROP DATABASE IF EXISTS :"new" WITH (FORCE);' 2>/dev/null || true; }
trap 'clean; clean_keys' EXIT

say "Loading $(basename "$backup")"
clean
mkdir -p "$files"
sql <<<'CREATE DATABASE :"new" OWNER :"owner" TEMPLATE template0;'
decrypt "$backup/database.gpg" | { pg_restore --exit-on-error -d "$new" && cat > /dev/null; } || fail "the database could not be loaded. Is BACKUP_KEY the one used for this backup?"
decrypt "$backup/files.gpg" | { tar -C "$files" -xpzf - && cat > /dev/null; } || fail "the files could not be unpacked"

say "Checking"
records=$(query 'SELECT count(*) FROM "AuditLog"')
last=$(query "SELECT coalesce(to_char(max(\"at\"), 'YYYY-MM-DD HH24:MI \"UTC\"'), 'none') FROM \"AuditLog\"")
total=$(query 'SELECT count(*) FROM "StoredFile"')
damaged=$(query "SELECT \"sha256\" || '  ' || \"storedName\" FROM \"StoredFile\"" | (cd "$files"; sha256sum --check --quiet - 2>/dev/null || true) | wc -l)
say "Audit records: $records. Last one: $last. Uploaded files: $total, missing or damaged: $damaged"

if [ "$mode" = check ]; then
  [ "$damaged" -eq 0 ] || fail "$damaged uploaded files are missing or damaged in this backup"
  say "This backup is good. The live portal was not changed."
  exit 0
fi

say "Putting it in place"
sql <<'SQL'
DROP DATABASE IF EXISTS :"live" WITH (FORCE);
ALTER DATABASE :"new" RENAME TO :"live";
SQL
find "$STORAGE_DIR" -mindepth 1 -maxdepth 1 ! -name .restoring -exec rm -rf {} +
find "$files" -mindepth 1 -maxdepth 1 -exec mv -t "$STORAGE_DIR" {} +
say "Restored $(basename "$backup")"
