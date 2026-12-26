#!/usr/bin/env bash
# Runs in the backup container: one backup every day at BACKUP_TIME (India time).
# After a failure it tries again every 30 minutes.
set -uo pipefail
time=${BACKUP_TIME:-02:30}
run() { until bash "$(dirname "$0")/backup.sh"; do echo "Trying again in 30 minutes"; sleep 1800; done; }

# The server was off at backup time, or this is the first day.
[ -n "$(find "$BACKUP_DIR" -mindepth 1 -maxdepth 1 -name 'teamlink-*' -mmin -1440)" ] || run
while true; do
  now=$(date +%s)
  next=$(date -d "today $time" +%s) || exit 1
  [ "$next" -gt "$now" ] || next=$(date -d "tomorrow $time" +%s)
  sleep $((next - now))
  run
done
