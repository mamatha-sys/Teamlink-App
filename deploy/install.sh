#!/usr/bin/env bash
# First installation on an empty Ubuntu server. Safe to run again if it stops half way:
# answers and keys already saved in settings/ are kept.
set -euo pipefail
cd "$(dirname "$(readlink -f "$0")")"
# shellcheck source=portal.sh
source ./portal.sh

[ "$(id -u)" = 0 ] || fail "put sudo in front of the command"
[ -z "$version" ] || fail "the portal is already installed. To get a new version: ./portal.sh update"

ask() { # ask VARIABLE "question" pattern [default]
  local answer
  while true; do
    read -r -p "$2${4:+ [$4]}: " answer || fail "stopped"
    answer=${answer:-${4:-}}
    if [[ $answer =~ $3 ]]; then printf -v "$1" '%s' "$answer"; return; fi
    echo "   That does not look right. Please try again."
  done
}

check_name() { # the web address must already point at this server
  local found mine
  found=$(getent ahostsv4 "$1" | awk 'NR==1 {print $1}') || true
  mine=$(curl -4 -fsS -m 10 https://api.ipify.org 2>/dev/null || true)
  if [ -z "$found" ]; then echo "   WARNING: $1 does not point anywhere yet. HTTPS starts working once it does."
  elif [ -n "$mine" ] && [ "$found" != "$mine" ]; then echo "   WARNING: $1 points to $found, but this server is $mine."; fi
  if getent ahostsv6 "$1" | grep -qv '::ffff:'; then echo "   WARNING: $1 also has an AAAA (IPv6) record. Delete it: with it, visitors cannot be told apart."; fi
}

if ! docker compose version >/dev/null 2>&1; then
  say "Installing Docker"
  apt-get update
  apt-get install -y docker.io docker-compose-v2 docker-buildx
  systemctl enable --now docker
fi

mkdir -p state
mkdir -p -m 700 settings
if [ ! -f settings/server.env ] || [ ! -f settings/app.env ]; then
  if [ -f settings/server.env ] || [ -f settings/app.env ]; then
    fail "one of the two files in deploy/settings is missing. Put back both from your safe copy, or delete the one that is left"
  fi
  say "A few questions"
  portal_host='' staff_host='' acme_email='' company='' address='' phone='' email='' officer=''
  host='^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$'
  mail='^[^ @"'\''$]+@[^ @"'\''$]+\.[a-z]+$'
  plain='^[^"'\''$\\]*$'
  ask portal_host "Web address for partners and candidates, for example refer.company.com" "$host"
  while true; do
    ask staff_host "Separate web address for staff, for example staff-refer.company.com (Enter for none)" "$host|^$"
    [ "$staff_host" = "$portal_host" ] || break
    echo "   It must be different from the first address."
  done
  ask acme_email "Email for warnings about the HTTPS certificate" "$mail"
  ask company "Company name" "$plain" "Teamlink Consultants OPC Pvt Ltd"
  ask address "Company address" "$plain"
  ask phone "Company phone" "$plain"
  ask email "Company email" "$mail|^$"
  ask officer "Grievance officer, name and contact" "$plain"

  umask 077
  cat > settings/server.env.new <<TEXT
# Settings of the server. Keep a copy of this file and app.env in a safe place.
PORTAL_HOST=$portal_host
STAFF_HOST=$staff_host
# Optional, needs STAFF_HOST: office internet addresses that may open the staff pages, with spaces between.
STAFF_ALLOWED_IPS=
ACME_EMAIL=$acme_email
BACKUP_FOLDER=/var/backups/teamlink
# India time
BACKUP_TIME=02:30
BACKUP_KEEP_DAYS=30
# Without this key the backups cannot be opened.
BACKUP_KEY=$(openssl rand -hex 32)
PORTAL_DB_PASSWORD=$(openssl rand -hex 24)
ADMIN_DB_PASSWORD=$(openssl rand -hex 24)
TEXT
  cat > settings/app.env.new <<TEXT
# Settings of the portal. server/.env.example explains them and lists more you can add.
# Without DATA_KEY, PAN and bank account numbers cannot be read, not even from a backup.
DATA_KEY=$(openssl rand -base64 32)
COMPANY_NAME="$company"
COMPANY_ADDRESS="$address"
COMPANY_PHONE="$phone"
COMPANY_EMAIL=$email
GRIEVANCE_OFFICER="$officer"
TEXT
  mv settings/server.env.new settings/server.env
  mv settings/app.env.new settings/app.env
  umask 022
fi

setting() { sed -n "s/^$1=//p" settings/server.env; }
say "Checking the web addresses"
check_name "$(setting PORTAL_HOST)"
[ -z "$(setting STAFF_HOST)" ] || check_name "$(setting STAFF_HOST)"

folder=$(setting BACKUP_FOLDER)
mkdir -p "${folder:-/var/backups/teamlink}"
chmod 700 "${folder:-/var/backups/teamlink}"

version=$(git rev-parse HEAD | cut -c1-12)
say "Building the portal. This takes 5 to 15 minutes"
build
say "Making the database"
dc run --rm -T migrate
say "Starting"
start_all
write_state version "$version"

say "Installed: https://$(setting PORTAL_HOST)"
cat <<TEXT

DO THIS NOW: copy these two files to a safe place outside this server.
Without them your backups cannot be opened.
   $PWD/settings/server.env
   $PWD/settings/app.env

Then make the first Super Admin:
   sudo $PWD/portal.sh admin "Full Name" name@company.com 9876543210
TEXT
