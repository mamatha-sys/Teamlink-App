# shellcheck shell=bash
# Shared by the backup scripts. The database is chosen by the usual PG* variables.
set -euo pipefail
umask 077
: "${PGDATABASE:?}" "${STORAGE_DIR:?}" "${BACKUP_DIR:?}" "${BACKUP_KEY:?}"

GNUPGHOME=$(mktemp -d)
export GNUPGHOME
clean_keys() { gpgconf --kill all 2>/dev/null || true; rm -rf "$GNUPGHOME"; }
trap clean_keys EXIT

say() { echo "$(date '+%F %T') $*" >&2; }
fail() { say "FAILED: $*"; exit 1; }

gpg_key() { gpg --batch --quiet --no-symkey-cache --pinentry-mode loopback --passphrase-fd 9 "$@" 9<<<"$BACKUP_KEY"; }
encrypt() { gpg_key --symmetric --cipher-algo AES256 --compress-algo none; }
decrypt() { gpg_key --decrypt "$1"; }

# Turns "latest" or a folder name into the folder.
find_backup() {
  local name=$1
  [ "$name" != latest ] || name=$(find "$BACKUP_DIR" -mindepth 1 -maxdepth 1 -type d -name 'teamlink-*' -printf '%f\n' | sort | tail -1)
  [[ $name =~ ^teamlink-[0-9]{8}-[0-9]{6}$ && -d $BACKUP_DIR/$name ]] || fail "there is no backup called '${name:-latest}' in the backup folder"
  echo "$BACKUP_DIR/$name"
}
