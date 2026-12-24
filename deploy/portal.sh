#!/usr/bin/env bash
# Runs the portal on the server. See DEPLOY.md.
set -euo pipefail
umask 022 # the containers read these files as other users

usage() {
  cat <<'TEXT'
Use:  sudo ./portal.sh <command>

  status                     Is everything running? When was the last backup?
  start | stop | restart     Start, stop or restart the portal
  logs [app|caddy|backup|db|clamav]
                             Show the last messages
  admin "Full Name" name@company.com 9876543210
                             Make the first Super Admin

  backup                     Make a backup now
  backups                    List the backups
  check-backup [name]        Load a backup next to the live data and test it (default: the latest)
  restore <name>             Replace ALL live data with a backup

  update [version]           Back up, then move to the newest version
  rollback                   Go back to the version before the last update, keeping today's data
TEXT
}

say() { printf '\n== %s\n' "$*"; }
fail() { printf '\nFAILED: %s\n' "$*" >&2; exit 1; }

cd "$(dirname "$(readlink -f "$0")")"
read_state() { cat "state/$1" 2>/dev/null || true; }
write_state() { mkdir -p state; echo "$2" > "state/$1"; }

version=$(read_state version)
dc() { TL_VERSION=${version:?} docker compose --env-file settings/server.env -f compose.yaml "$@"; }

need_installed() { if [ -z "$version" ] || [ ! -f settings/server.env ]; then fail "the portal is not installed yet. Run ./install.sh"; fi; }
confirm() { # confirm WORD "question"
  local answer
  printf '\n%s\nType %s and press Enter to go on: ' "$2" "$1"
  read -r answer || true
  [ "$answer" = "$1" ] || fail "stopped, nothing was changed"
}

wait_healthy() { dc up -d --wait --wait-timeout 180 app; }
start_all() { wait_healthy && dc up -d --remove-orphans && dc restart caddy; }
make_backup() { dc run --rm -T backup bash /opt/backup/backup.sh "$@"; }
use_code() { git checkout -q --detach "$1"; }
# Also fetches security fixes for the database, the virus scanner and Caddy.
build() { dc --profile tools build --pull && dc pull --ignore-buildable; }

# Old versions fill the disk. The current and the previous one stay.
remove_old_versions() {
  local name tag
  for name in teamlink-app teamlink-migrate teamlink-backup; do
    for tag in $(docker images "$name" --format '{{.Tag}}'); do
      [ "$tag" = "$version" ] || [ "$tag" = "$(read_state previous)" ] || docker rmi "$name:$tag" >/dev/null 2>&1 || true
    done
  done
  docker builder prune -f --filter until=720h >/dev/null 2>&1 || true
}

restore_backup() { # app and scheduled backups must not touch the data meanwhile
  dc stop app backup
  dc run --rm -T backup bash /opt/backup/restore.sh replace "$1"
}

update() {
  local old=$version new target saved
  [ -z "$(git status --porcelain --untracked-files=no)" ] || fail "files of the portal were changed on this server. Undo that first: git status shows them"
  say "Getting the new version"
  git fetch --tags --prune origin
  target=$(git rev-parse --verify --quiet "${1:-origin/main}^{commit}") || fail "there is no version called $1"
  new=${target:0:12}
  if [ "$new" = "$old" ]; then
    say "There is no newer version than $old. Fetching security fixes for the parts it is built on"
    use_code "$target"
    build
    make_backup
    start_all
    return
  fi

  use_code "$target"
  version=$new
  build || { use_code "$old"; fail "the new version could not be built. The portal is still running on $old"; }

  say "Backing up. The portal is closed for a few minutes from now"
  version=$old
  dc stop app
  if ! saved=$(make_backup | tail -1) || [ -z "$saved" ]; then
    use_code "$old"; start_all
    fail "the backup did not work, so nothing was updated. The portal is running on $old"
  fi

  say "Starting $new"
  version=$new
  if dc run --rm -T migrate && wait_healthy; then
    write_state previous "$old"
    write_state version "$new"
    start_all
    remove_old_versions
    say "Updated from $old to $new. Backup made before the update: $saved"
    return
  fi

  dc logs --tail 40 app || true
  say "The new version did not start. Going back to $old with the backup $saved"
  version=$old
  use_code "$old"
  restore_backup "$saved" || fail "going back did not work either. The portal is closed. Your data is safe in $saved. Call your developer"
  start_all || fail "the old version did not start. The portal is closed. Your data is safe in $saved. Call your developer"
  fail "the update did not work. The portal is running on $old again, with all its data. Send the messages above to your developer"
}

rollback() {
  local now=$version old
  old=$(read_state previous)
  [ -n "$old" ] || fail "there is no earlier version to go back to"
  confirm ROLLBACK "This goes back from version $now to $old. Data entered since the update is kept."
  make_backup --keep-all
  use_code "$old"
  version=$old
  if start_all; then
    write_state version "$old"
    rm -f state/previous
    say "The portal is running on $old"
    return
  fi
  version=$now
  use_code "$now"
  start_all || true
  fail "the old version cannot work with today's data. The portal is back on $now"
}

restore() {
  [ -n "${1:-}" ] || fail "say which backup. ./portal.sh backups lists them"
  confirm RESTORE "This REPLACES everything in the portal with the backup $1. Anything entered after it is lost."
  dc up -d --wait db
  dc stop app backup
  if [ "${2:-}" != --no-safety-backup ]; then
    say "First, a backup of what is there now"
    make_backup --keep-all || { start_all; fail "the backup of today's data did not work, so nothing was changed. If today's data is already broken, add --no-safety-backup at the end of the command"; }
  fi
  restore_backup "$1" || { start_all || true; fail "the restore did not finish. Read the message above, then run ./portal.sh status"; }
  dc run --rm -T migrate # a backup from an older version gets today's tables
  start_all
  say "Restored $1"
}

status() {
  local folder
  dc ps -a --format 'table {{.Service}}\t{{.Status}}'
  folder=$(sed -n 's/^BACKUP_FOLDER=//p' settings/server.env)
  printf '\nVersion: %s\nLatest backup: %s\nDisk used: %s\n' "$version" "$(backups | tail -1)" "$(df -h --output=pcent "${folder:-/var/backups/teamlink}" 2>/dev/null | tail -1 | tr -d ' ')"
  if dc exec -T app node -e "fetch('http://127.0.0.1:4100/api/health').then(async (r) => { console.log(await r.text()); process.exit(r.ok ? 0 : 1); }, () => process.exit(1))"; then
    echo "The portal is working."
  else
    fail "the portal is NOT working. ./portal.sh logs app shows why"
  fi
}

backups() { dc exec -T backup sh -c "ls -1 /backups | grep '^teamlink-'" || echo "none yet"; }

main() {
  local command=${1:-help}
  [ $# -eq 0 ] || shift
  case $command in help|-h|--help) usage; return ;; esac
  [ "$(id -u)" = 0 ] || fail "put sudo in front of the command"
  need_installed
  exec 7>state/.lock
  case $command in update|rollback|restore|start|stop|restart) flock -n 7 || fail "another portal.sh command is still running" ;; esac
  case $command in
    status) status ;;
    start) start_all ;;
    stop) dc stop ;;
    restart) dc stop app; start_all ;;
    logs) dc logs --tail 200 "${1:-app}" ;;
    admin) dc exec -T app node scripts/create-admin.js "$@" ;;
    backup) make_backup ;;
    backups) backups ;;
    check-backup) dc run --rm -T backup bash /opt/backup/restore.sh check "${1:-latest}" ;;
    restore) restore "$@" ;;
    update) update "$@" ;;
    rollback) rollback ;;
    *) usage; exit 1 ;;
  esac
}

# Read completely before it runs, because "update" replaces this file. install.sh borrows the functions.
if [ "${BASH_SOURCE[0]}" = "$0" ]; then main "$@"; exit; fi
