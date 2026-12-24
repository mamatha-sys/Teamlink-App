#!/usr/bin/env bash
# Runs once, when the database is first created. The portal's own login is not an
# administrator of the database server.
set -euo pipefail
psql -v ON_ERROR_STOP=1 -v password="$PORTAL_DB_PASSWORD" --username postgres <<'SQL'
CREATE ROLE teamlink LOGIN PASSWORD :'password';
CREATE DATABASE teamlink_referral OWNER teamlink;
SQL
