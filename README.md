# OwnPilot

> A personal AI assistant that runs on your own computer or server. It talks to you in the browser and in your messengers, knows your tasks, notes and goals, and does work for you on its own.

<p align="center">
  <img src="ownpilot_.jpeg" alt="OwnPilot" width="100%" />
</p>

<p align="center">
  <a href="https://github.com/ownpilot/ownpilot/actions/workflows/ci.yml"><img src="https://github.com/ownpilot/ownpilot/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="https://github.com/ownpilot/ownpilot/releases/latest"><img src="https://img.shields.io/github/v/release/ownpilot/ownpilot" alt="Latest release" /></a>
  <a href="https://ghcr.io/ownpilot/ownpilot"><img src="https://img.shields.io/badge/ghcr.io-ownpilot-blue?logo=docker" alt="Docker image" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue.svg" alt="License: MIT" /></a>
</p>

[Quick start](#quick-start) · [What it does](#what-it-does) · [Safety](#safety) · [Configuration](#configuration) · [Documentation](#documentation) · [Changelog](CHANGELOG.md)

## Quick start

You need Docker and an API key of an AI provider, or a local model.

```bash
git clone https://github.com/ownpilot/ownpilot.git
cd ownpilot

# The one setting that is needed: a password for the database
cp .env.example .env
echo "POSTGRES_PASSWORD=$(openssl rand -hex 24)" >> .env

docker compose --profile postgres up -d
```

1. Open **http://localhost:8080**. The first visit asks for a new password and for the setup code from the log: `docker logs ownpilot 2>&1 | grep "setup code"`
2. Enter the API key of your provider under **Settings**, and write your first message.

To run it from source, to use the finished image, or when something does not work: see the [setup guide](SETUP.md).

**Coming from 0.9 or earlier?** The database has to be moved to PostgreSQL 18 once. [This is how](docs/DATABASE.md#113-from-postgresql-16-to-18).

## What it does

**Chat with any model.** OpenAI, Anthropic, Google and everything that speaks the OpenAI API, also local models of Ollama or LM Studio. Models, prices and limits come from the catalog of [models.dev](https://models.dev). You set a model for each kind of work, one to fall back on, and a budget.

**ChatGPT sign-in.** Install a current OpenAI Codex CLI with `app-server` support on the gateway host (inside the container if using Docker). Open **API Keys → OAuth Sign-in** and choose **Continue with ChatGPT** on the same machine or **Use device code** for a remote gateway. Open the link, approve, and wait for Connected. Select **ChatGPT → ChatGPT (plan default)** for chat or other LLM tasks. Codex stores and refreshes the login under its own `~/.ownpilot/chatgpt` profile; protect that directory and persist it across container restarts. Use **Check login** to recover status and **Sign out of ChatGPT** to disconnect. Plan access and device login depend on account and workspace policy. This is separate from OpenAI API keys; it does not authorize standalone speech, image generation or embedding APIs.

**Long chats.** Open the context bar to see context pressure and live prompt-cache reuse. The hit rate divides cached input by total input across calls that reported reads, including tool rounds. A reported zero is a miss; missing data is unknown. Writes are separate. Counters reset on restart or session eviction. The model provider controls cache retention; OwnPilot keeps the prompt prefix stable and compacts history under pressure.

**Your things in one place.** Tasks, notes, calendar, contacts, bookmarks, expenses, habits, goals, and tables of your own. The assistant reads and changes them, and it remembers what matters about you. It can also read your Google Calendar, or another one with an iCal address.

**Where you are.** Web, Telegram, WhatsApp, Discord, Slack, Matrix, email and SMS. Each channel is linked to you with a pairing key; nobody else gets an answer. Voice messages and files such as PDFs work as well.

**Tools.** The assistant works with files, the web, email, images, speech, git, a browser and [much more](docs/TOOLS.md). More come from MCP servers, extensions, skills in the open `SKILL.md` format, apps through Composio, and tools that the assistant writes itself. The model gets four small tools and finds the others with them, so the number of tools does not make a request larger.

**Work without you.**

|               |                                                                                           |
| ------------- | ----------------------------------------------------------------------------------------- |
| **Triggers**  | run something on a schedule, after an event, under a condition or by webhook              |
| **Workflows** | join tools, AI and approvals into an automation, in an editor or by chat                  |
| **Claws**     | work on a larger task in cycles, each with a workspace of its own                         |
| **Profiles**  | give a chat or a claw a name, a role, a mission and limits of its own                     |
| **Pulse**     | looks at your data now and then and acts on what it finds. It is off until you turn it on |

**For developers.** It runs Claude Code, Codex and Gemini CLI for you, offers its tools as an MCP server and has a [REST API](docs/API_ROUTES.md).

## Safety

- **It asks before it acts.** Before the assistant sends an email, deletes a file, changes a setting, installs a package or writes to GitHub, it shows what would run and waits for your yes, in the web chat and on Telegram. Where it cannot ask, it does not do it. Claws work alone, so they have limits of their own, which you set for each. You decide under **Autonomy** what needs a yes and what is blocked.
- **Code execution is off** until you allow it, for each language on its own. It runs in a Docker container without network, or on the computer itself if you choose that.
- **Your data stays in your database.** What you write goes to the AI provider that you chose, and to the services that a tool uses. With a local model it stays with you.
- **API keys, database-backed logins and service settings are encrypted** in the database. ChatGPT uses the separate Codex profile described above. Everything else there, also conversations and memories, is plain text: encrypt the disk if you need more.
- **The web interface asks for a password**, and programs need an API key or a JWT. Only a server that listens on `localhost` alone, as from source, works without a password until you set one.

Read [SECURITY.md](SECURITY.md) before you make it reachable from the internet, and to report a vulnerability.

## Configuration

Keys of AI providers, channels and services are entered in the web interface, or on the command line with `ownpilot config set <key>`. Ports, database, authentication and limits are environment variables; [`.env.example`](.env.example) explains each of them. What is set in the web interface wins over the environment.

**Backups:** `System → Database` writes one, once `ADMIN_API_KEY` is set in `.env` to a long random text. Keep the file `credentials/data-encryption.key` of the data directory with it, or your `OWNPILOT_ENCRYPTION_KEY`. Without the key, API keys and logins have to be entered again.

## Development

```bash
pnpm install
cp .env.example .env
pnpm db:up      # PostgreSQL in Docker
pnpm build
pnpm dev        # API on :8080, web interface on http://localhost:8199
```

| Package                                | What it has                                                 |
| -------------------------------------- | ----------------------------------------------------------- |
| [`packages/core`](packages/core)       | agent engine, AI providers, tools, plugins, events, sandbox |
| [`packages/gateway`](packages/gateway) | HTTP and WebSocket server, database, channels, automation   |
| [`packages/ui`](packages/ui)           | web interface                                               |
| [`packages/cli`](packages/cli)         | the `ownpilot` command                                      |

The website, [ownpilot.dev](https://ownpilot.dev), has a [repository of its own](https://github.com/ownpilot/ownpilot-site).

TypeScript, Hono, PostgreSQL with pgvector, React, Vite, Tailwind CSS and Vitest. [CONTRIBUTING.md](CONTRIBUTING.md) has the rules for code, tests, pull requests and releases.

## Documentation

|                                      |                                                  |
| ------------------------------------ | ------------------------------------------------ |
| [Setup guide](SETUP.md)              | Docker, from source, problems                    |
| [AI providers](docs/PROVIDERS.md)    | connect one, local models, costs                 |
| [Automation](docs/AUTOMATION.md)     | triggers, workflows, claws, souls, coding agents |
| [Extend it](docs/EXTENSIONS.md)      | MCP, skills, extensions, tools of your own       |
| [Architecture](docs/architecture.md) | how the parts work together                      |
| [Tools](docs/TOOLS.md)               | every tool, and which ones ask first             |
| [API](docs/API_ROUTES.md)            | every endpoint                                   |
| [Database](docs/DATABASE.md)         | tables, updates, backups                         |
| [Decisions](docs/ADR)                | why some things are as they are                  |
| [Archive](docs/archive)              | old reports and plans                            |

## License

[MIT](LICENSE)
