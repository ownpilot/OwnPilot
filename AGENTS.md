# OwnPilot

Privacy-first personal AI assistant platform. TypeScript monorepo with Turborepo.

## Architecture

```
packages/
  core/      - Agent engine, tools, plugins, events, sandbox, privacy
  gateway/   - Hono HTTP API server, routes, services, DB, channels, triggers, WebSocket
  ui/        - React + Vite + Tailwind frontend (code-split)
  cli/       - Commander.js CLI (start, config, channel, skill, claw and more)
```

## Key Patterns

- **Response helpers**: `apiResponse(c, data, status?)` and `apiError(c, message, code, status)` in `packages/gateway/src/routes/helpers.ts`
- **Error codes**: `ERROR_CODES` constants in `packages/gateway/src/routes/helpers.ts`
- **Pagination**: `parsePagination(c)` and `paginatedResponse(c, items, total, page, limit)` helpers
- **Event system**: EventBus, HookBus, ScopedBus in `packages/core/src/events/`
- **Plugin system**: PluginRegistry in `packages/core/src/plugins/`
- **User Extensions**: Native tool bundles (JS code, triggers, services) in `packages/gateway/src/services/extension/service.ts`. DB table: `user_extensions`. API: `/extensions`
- **Skills (AgentSkills.io)**: Open standard SKILL.md format for agent instructions. Parser: `packages/gateway/src/services/skill/agentskills-parser.ts`. Format field: `'ownpilot' | 'agentskills'`
- **Edge/IoT**: MQTT broker (Mosquitto) integration for edge device management. Types: `packages/core/src/edge/`. Service: `packages/gateway/src/services/edge/service.ts`. Routes: `/api/v1/edge`
- **Channels**: The channel service and the plugins (Telegram, WhatsApp, Discord, Slack, Matrix, email, SMS, web chat) live under `packages/gateway/src/channels/`
- **Reference documents**: `docs/TOOLS.md`, `docs/API_ROUTES.md` and `docs/DATABASE.md` are written from the code. After a change of a tool, a route or a table run `pnpm docs:reference`
- **More patterns**: `CLAUDE.md` has the rules for each part of the code. Read the lines about the part that you change
- **Test framework**: Vitest across all packages. The suite is large and changes frequently; use `node scripts/report-code-health.mjs` for current test-file counts and `pnpm run test` for authoritative pass counts.

## Commands

```bash
pnpm install          # Install dependencies
pnpm run test         # Run all tests (turbo)
pnpm run build        # Build all packages
pnpm run dev          # Dev mode with hot reload
pnpm run lint         # ESLint check
pnpm run lint:fix     # ESLint auto-fix
pnpm run format       # Prettier format
pnpm run typecheck    # TypeScript type checking
```

## Tech Stack

Node.js, pnpm, TypeScript, Hono, PostgreSQL, React, Vite, Tailwind CSS, Vitest, Turborepo, ESLint (flat config) and Prettier. The versions are in the `package.json` files and in `pnpm-workspace.yaml`.

## Database

PostgreSQL via pg adapter. Repositories in `packages/gateway/src/db/repositories/`. Adapter in `packages/gateway/src/db/adapters/`. The tables come from `packages/gateway/src/db/schema/*.ts` only, not from the migration files.

## Conventions

- Barrel exports via `index.ts` in each module
- Route files return Hono app instances
- All API responses use `apiResponse`/`apiError` helpers (standardized)
- Tests colocated with source (`*.test.ts`)
- Unused variables prefixed with `_` (ESLint convention)
- Write all documentation, review reports, headings, and examples in English.
