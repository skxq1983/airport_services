#!/bin/sh
set -eu
# Runs on the first startup of a new MySQL volume.
export MYSQL_PWD="$MYSQL_ROOT_PASSWORD"
db() { mysql --default-character-set=utf8mb4 --protocol=socket -uroot airport "$@"; }
for password in "$INGEST_DB_PASSWORD" "$ENGINE_DB_PASSWORD" "$WEB_DB_PASSWORD"; do
  case "$password" in ''|*[!a-zA-Z0-9]*) echo 'Use the generated alphanumeric service passwords' >&2; exit 1;; esac
done
db < /schema/ingest/ingest.sql
db < /schema/ingest/migrations/002_delivery_operations.sql
db < /schema/engine/engine.sql
db < /schema/engine/migrations/002_transfer_window.sql
db < /schema/engine/migrations/003_reference_steward.sql
db <<SQL
CREATE USER 'ingest_svc'@'%' IDENTIFIED BY '$INGEST_DB_PASSWORD';
CREATE USER 'engine_svc'@'%' IDENTIFIED BY '$ENGINE_DB_PASSWORD';
CREATE USER 'web_svc'@'%' IDENTIFIED BY '$WEB_DB_PASSWORD';
SQL
db < /schema/grants.sql
if [ "${DEMO_DATA:-0}" = 1 ]; then db < /schema/engine/demo.sql; db < /schema/engine/demo-steward.sql; fi
