# Database

PostgreSQL 18 with the extension `vector` (pgvector). The gateway creates the tables, adds missing columns when it starts, and makes the default agents and service definitions; there is no command to run.

## For developers

- The tables come from `packages/gateway/src/db/schema/*.ts` only. Every statement there must be safe to run again (`IF NOT EXISTS`). The files in `db/migrations/postgres/` are not what the gateway runs.
- Access goes through the repositories in `packages/gateway/src/db/repositories/`, with `?` or `$1` as placeholders. Nothing else writes SQL.
- Secret settings are listed in `SECRET_KEYS` (`db/repositories/settings/index.ts`) and secret columns in `db/secret-columns.ts`. They are stored encrypted.
- `plans`, `plan_steps` and `plan_history` are from versions up to 0.9 and no longer used. Their plans were copied into workflows.

## Backup

`System → Database` in the web interface writes, restores and downloads backups. Set `ADMIN_API_KEY` in `.env` to a long random text, restart OwnPilot, and enter it there. An `ADMIN_KEY` from before works as well.

- A restore replaces everything, or changes nothing when it fails. Restart OwnPilot after it, and log in with the password that the backup has.
- It uses `pg_dump` and `psql`. The Docker image has them; without Docker, install the client tools of PostgreSQL 18. A restore needs a server of version 17 or newer.
- The JSON export on the same page is not a complete backup. The file names the tables that it leaves out.

API keys and logins in it are encrypted: keep `credentials/data-encryption.key` of the data directory, or your `OWNPILOT_ENCRYPTION_KEY`, together with it.

<a id="113-from-postgresql-16-to-18"></a>

## From PostgreSQL 16 to 18

The compose files of OwnPilot 0.9.0 and earlier run PostgreSQL 16. PostgreSQL 18 cannot read its data: the container stops with `Error: in 18+, these Docker images are configured…`, and changes nothing. Move the data once:

1. Find the volume of the database with `docker volume ls`. It is usually `ownpilot_postgres-data`, or `ownpilot_ownpilot-postgres-data` for `docker-compose.db.yml`.
2. Put the name into `.env`: `POSTGRES_UPGRADE_VOLUME=ownpilot_postgres-data`
3. Stop OwnPilot and the database: `docker compose --profile postgres stop`, or `docker compose -f docker-compose.db.yml stop`
4. Run `docker compose -f docker-compose.upgrade.yml up`. It ends with "The database is on PostgreSQL 18 now".
5. Start OwnPilot as always.

The volume needs room for a second copy of the data. When a step fails, the old data is unchanged, and you can run it again.

**To go back**, use the compose file of before; PostgreSQL 16 still finds its data as it was at the update. **To free the space** when all is well, take a backup and delete everything in the volume but the folder `18`:

```bash
docker compose exec postgres sh -c 'cd /var/lib/postgresql && find . -mindepth 1 -maxdepth 1 ! -name 18 -exec rm -r {} +'
```

# Tables
