#!/bin/sh
set -eu
psql --set ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
  --set owner=remote_migrator --set "owner_password=$PI_KIT_FIXTURE_MIGRATOR_PASSWORD" \
  --set runtime=remote_runtime --set "runtime_password=$PI_KIT_FIXTURE_RUNTIME_PASSWORD" \
  --file /fixtures/database-roles.sql
