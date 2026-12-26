#!/usr/bin/env bash
# Makes one encrypted backup of the database and the uploaded files, reads it back,
# then deletes backups older than BACKUP_KEEP_DAYS, always keeping the newest 7.
# --keep-all deletes nothing. Prints the new backup's name.
source "$(dirname "$0")/common.sh"
keep=${BACKUP_KEEP_DAYS:-30}
[[ $keep =~ ^[1-9][0-9]*$ ]] || fail "BACKUP_KEEP_DAYS must be a number of days"

mkdir -p "$BACKUP_DIR"
exec 8>"$BACKUP_DIR/.lock"
flock -w 3600 8 || fail "another backup is still running"
find "$BACKUP_DIR" -mindepth 1 -maxdepth 1 -name '.partial-*' -exec rm -rf {} +

name=teamlink-$(date -u +%Y%m%d-%H%M%S)
work=$BACKUP_DIR/.partial-$name
mkdir "$work"

# The database goes first. A file is saved before the record that names it, so every
# file the database knows is there when the files are copied afterwards.
say "Copying the database"
pg_dump --format=custom | encrypt > "$work/database.gpg" || fail "the database could not be copied"

say "Copying the uploaded files"
# tar gives 1 when a file vanishes while it is being read (an upload that was refused).
{ tar -C "$STORAGE_DIR" --exclude='./.restoring' -czf - . || [ $? -eq 1 ]; } | encrypt > "$work/files.gpg" || fail "the files could not be copied"

# "cat" reads what the first tool leaves, so that decrypting always runs to the end
# and checks that nothing was changed or cut off.
say "Reading the backup back"
decrypt "$work/database.gpg" | { pg_restore --file=- && cat; } > /dev/null || fail "the database copy cannot be read back"
decrypt "$work/files.gpg" | { tar -tzf - && cat; } > /dev/null || fail "the files copy cannot be read back"

sync "$work"/*
mv "$work" "$BACKUP_DIR/$name"

[ "${1:-}" != --keep-all ] || keep=36500
oldest=teamlink-$(date -u -d "$keep days ago" +%Y%m%d-%H%M%S)
find "$BACKUP_DIR" -mindepth 1 -maxdepth 1 -type d -name 'teamlink-*' -printf '%f\n' | sort | head -n -7 | while read -r old; do
  if [[ $old < $oldest ]]; then rm -rf "${BACKUP_DIR:?}/$old"; say "Deleted $old (older than $keep days)"; fi
done
say "Backup $name is ready ($(du -sh "$BACKUP_DIR/$name" | cut -f1))"
echo "$name"
