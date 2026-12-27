# Setup

## With Docker

You need [Docker](https://docs.docker.com/get-docker/). Follow the [quick start](README.md#quick-start). After a change in `.env`, run the same `docker compose` command again.

**Update:** `git pull`, then `docker compose --profile postgres up -d --build`. Read the [changelog](CHANGELOG.md) first; "Before you update" says what you have to do.

**With a database of your own:** set `DATABASE_URL` in `.env` and leave `--profile postgres` out. The database needs the extension `vector` ([pgvector](https://github.com/pgvector/pgvector)).

**With devices over MQTT:** set `MQTT_BROKER_URL=mqtt://mosquitto:1883`, `MQTT_USERNAME` and a strong `MQTT_PASSWORD`, and add `--profile mqtt`.

**The finished image** is for amd64 and arm64:

```bash
docker run -d --name ownpilot -p 8080:8080 \
  -v ownpilot-data:/app/data \
  -e DATABASE_URL=postgresql://user:password@host:5432/ownpilot \
  ghcr.io/ownpilot/ownpilot:latest
```

Keep the volume: it has your files and the key that decrypts your API keys. `GET /health` tells whether the server is well.

## From source

You need [Node.js](https://nodejs.org) 22.22.2 or newer, [pnpm](https://pnpm.io/installation) 12.31 or newer, Git, and Docker for the database.

`./setup.sh` (Linux, macOS) or `.\setup.ps1` (Windows) asks what it needs to know and does everything. By hand:

```bash
git clone https://github.com/ownpilot/ownpilot.git
cd ownpilot
pnpm install
cp .env.example .env    # the defaults fit the database below
pnpm db:up              # PostgreSQL in Docker, on port 25432
pnpm build              # the first time, and after a change in packages/core
pnpm dev
```

Open **http://localhost:8199**. The gateway creates the tables when it starts.

To run it without the development server: `pnpm build`, then `node packages/cli/dist/index.js start`. It serves the web interface and the API on http://localhost:8080. `./start.sh --help` shows more ways to start.

## The command line

The command `ownpilot` is `node packages/cli/dist/index.js` after a build, and in the container:

```bash
docker exec -it ownpilot node packages/cli/dist/index.js config list
```

| Command                                                                  | What it does                                                                        |
| ------------------------------------------------------------------------ | ----------------------------------------------------------------------------------- |
| `start`                                                                  | starts the server                                                                   |
| `config set <key>`                                                       | stores an API key or a setting, for example `openai-api-key`; it asks for the value |
| `config list`, `config get <key>`, `config delete <key>`                 | show and remove them                                                                |
| `channel`, `skill`, `claw`, `soul`, `crew`, `heartbeat`, `msg`, `tunnel` | manage these; see `--help`                                                          |
| `acp-serve`                                                              | runs OwnPilot as an agent inside of an editor (ACP)                                 |

## Ports

| Port       | What                                                |
| ---------- | --------------------------------------------------- |
| 8080       | web interface, API and WebSocket (`PORT`)           |
| 8199       | web interface while developing (`UI_PORT`)          |
| 25432      | PostgreSQL, only on this computer (`POSTGRES_PORT`) |
| 1883, 9001 | MQTT, only on this computer, with `--profile mqtt`  |

## Problems

**The database does not start and speaks of "18+".** Its data is from PostgreSQL 16. [Move it once](docs/DATABASE.md#113-from-postgresql-16-to-18).

**The server cannot reach the database.** Look at `docker ps` and `docker logs ownpilot-postgres`; from source the container is `ownpilot-db`. `POSTGRES_PASSWORD` counts only at the first start of the database: a change in `.env` does not change it later.

**A port is in use.** Set another `PORT`, `UI_PORT` or `POSTGRES_PORT` in `.env`.

**Stored API keys cannot be read.** The key in `credentials/data-encryption.key` or `OWNPILOT_ENCRYPTION_KEY` is another one than before. Bring the old one back, or enter the API keys again.

**A model on your own computer or network is refused.** Addresses there are blocked at first: set `OWNPILOT_ALLOW_LOCAL_LLM_URL=true`. In a container `localhost` is the container itself; with Docker Desktop your computer is `host.docker.internal`.

**`pnpm install` fails on Windows.** An open editor can lock files in `node_modules`. Close it and try again.
