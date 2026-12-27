#!/bin/bash
# First half of the update to PostgreSQL 18: writes everything of the old server to a file.
# Runs in the image of PostgreSQL 16, see docker-compose.upgrade.yml. Changes no old data.
set -Eeuo pipefail
source /usr/local/bin/docker-entrypoint.sh

export PGDATA=/volume
if [ -s /volume/18/docker/PG_VERSION ]; then
  echo "This database is on PostgreSQL 18 already. There is nothing to do." >&2
  exit 1
fi
if [ ! -s /volume/PG_VERSION ]; then
  echo "There is no database of PostgreSQL 16 in this volume." >&2
  exit 1
fi
if [ -e /volume/postmaster.pid ]; then
  echo "The database is running, or it was not stopped cleanly. Stop it with 'docker stop' first." >&2
  exit 1
fi

docker_setup_env
docker_temp_server_start postgres
trap docker_temp_server_stop EXIT
pg_dumpall --username "$POSTGRES_USER" --file /volume/upgrade-to-18.sql.part
mv /volume/upgrade-to-18.sql.part /volume/upgrade-to-18.sql
echo "Saved the data of PostgreSQL $(cat /volume/PG_VERSION)."
