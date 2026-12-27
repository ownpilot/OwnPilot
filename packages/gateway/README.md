# @ownpilot/gateway

The server of OwnPilot: HTTP and WebSocket, database, channels, tools, and everything that runs without the user.

| Folder of `src/`                 | What it has                                     |
| -------------------------------- | ----------------------------------------------- |
| `boot.ts`, `boot/`               | the start of the server                         |
| `routes/`                        | the endpoints, one file or folder for each area |
| `middleware/`                    | login, limits, and the schemas of the requests  |
| `services/`                      | what the server does                            |
| `db/schema/`, `db/repositories/` | the tables, and the only place with SQL         |
| `tools/`                         | what the tools do                               |
| `channels/`                      | messengers                                      |
| `triggers/`, `autonomy/`         | schedules, Pulse, and what needs a yes          |

A new endpoint reads its body with `readBody(c, schema)` and answers with `apiResponse()` or `apiError()` from `routes/helpers.ts`. It has a test beside it. Then run `pnpm docs:reference`.

`/api/v1/health` and `/health` tell how the server is. See [Architecture](../../docs/architecture.md), [API](../../docs/API_ROUTES.md) and [Database](../../docs/DATABASE.md).
