# API

Every endpoint of the gateway. `/api/v2` has the same ones as `/api/v1`. A gateway from source shows them at `/docs`; elsewhere set `ENABLE_API_DOCS=true`.

**Authentication.** Send an API key as `Authorization: Bearer <key>` or `X-API-Key: <key>`, or a JWT as a bearer token. The web interface uses a session after the login with the password.

**Answers** have one shape:

```json
{ "success": true, "data": {}, "meta": { "requestId": "…", "timestamp": "…" } }
```

```json
{ "success": false, "error": { "code": "NOT_FOUND", "message": "…" }, "meta": {} }
```

The codes are in `ERROR_CODES` (`packages/gateway/src/routes/helpers.ts`). `POST /api/v1/chat` streams its answer as Server-Sent Events when `stream` is `true`.

**WebSocket:** `ws://localhost:8080/ws` sends what happens in the server. The events are in `packages/gateway/src/ws/`.

**MCP:** `/api/v1/mcp/serve` offers the tools to MCP clients over Streamable HTTP. It takes every method, so it is not in the list.
