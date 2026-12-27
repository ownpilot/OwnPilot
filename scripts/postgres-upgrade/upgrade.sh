#!/bin/bash
# Second half: loads the file into a new server of PostgreSQL 18, next to the old data.
# The new data gets its final name only when all of it is loaded.
set -Eeuo pipefail
# A start of PostgreSQL 18 on the old data leaves this folder behind, owned by root.
if [ "$(id -u)" = 0 ]; then
  mkdir -p /volume/18
  chown postgres:postgres /volume/18
  exec gosu postgres bash "$0"
fi
source /usr/local/bin/docker-entrypoint.sh

export PGDATA=/volume/18/unfinished
rm -rf "$PGDATA"
# PostgreSQL 18 leaves an empty folder when it was started on the old data. Any content stops here.
if [ -d /volume/18/docker ]; then rmdir /volume/18/docker; fi
docker_setup_env
docker_create_db_directories
docker_init_database_dir
pg_setup_hba_conf postgres
docker_temp_server_start postgres
# The new server has the user already; the next line of the file sets the password.
{ grep -vxE "CREATE ROLE \"?${POSTGRES_USER}\"?;" /volume/upgrade-to-18.sql; } |
  psql --username "$POSTGRES_USER" --dbname postgres --quiet --set ON_ERROR_STOP=1 >/dev/null
vacuumdb --username "$POSTGRES_USER" --all --analyze-only --quiet
docker_temp_server_stop
mv --no-target-directory "$PGDATA" /volume/18/docker
rm /volume/upgrade-to-18.sql
echo "The database is on PostgreSQL 18 now. The old data is still in the volume."
