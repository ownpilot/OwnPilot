<!-- Written by packages/gateway/src/docs-reference.test.ts. Do not edit it: run `pnpm docs:reference`. -->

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

## Outside of /api

- `GET /api/v1`
- `GET /docs`
- `GET /health`
- `GET /health/live`
- `GET /health/ready`
- `GET /health/sandbox`
- `POST /health/sandbox/pull-images`
- `POST /health/sandbox/reset`
- `GET /health/tool-dependencies`
- `GET /openapi.json`
- `POST /webhooks/email/inbound`
- `POST /webhooks/slack/events`
- `POST /webhooks/sms`
- `POST /webhooks/telegram/:secret`
- `POST /webhooks/trigger/:triggerId`
- `POST /webhooks/workflow/:path`

## agent-command

- `GET /api/v1/agent-command/activity`
- `GET /api/v1/agent-command/analytics`
- `POST /api/v1/agent-command/command`
- `POST /api/v1/agent-command/execute`
- `POST /api/v1/agent-command/mission`
- `GET /api/v1/agent-command/overview`
- `GET /api/v1/agent-command/status`
- `POST /api/v1/agent-command/tools/batch-update`

## agent-messages

- `GET /api/v1/agent-messages`
- `POST /api/v1/agent-messages`
- `GET /api/v1/agent-messages/agent/:id`
- `GET /api/v1/agent-messages/crew/:id`
- `GET /api/v1/agent-messages/thread/:id`

## agents

- `GET /api/v1/agents`
- `POST /api/v1/agents`
- `DELETE /api/v1/agents/:id`
- `GET /api/v1/agents/:id`
- `PATCH /api/v1/agents/:id`
- `POST /api/v1/agents/:id/reset`
- `GET /api/v1/agents/profiles`
- `POST /api/v1/agents/resync`

## artifacts

- `GET /api/v1/artifacts`
- `POST /api/v1/artifacts`
- `DELETE /api/v1/artifacts/:id`
- `GET /api/v1/artifacts/:id`
- `PATCH /api/v1/artifacts/:id`
- `POST /api/v1/artifacts/:id/pin`
- `POST /api/v1/artifacts/:id/refresh`
- `GET /api/v1/artifacts/:id/versions`

## audit

- `GET /api/v1/audit`
- `GET /api/v1/audit/errors`
- `GET /api/v1/audit/request/:requestId`
- `GET /api/v1/audit/sessions`
- `GET /api/v1/audit/stats`
- `GET /api/v1/audit/tools`

## auth

- `POST /api/v1/auth/login`
- `POST /api/v1/auth/logout`
- `DELETE /api/v1/auth/password`
- `POST /api/v1/auth/password`
- `GET /api/v1/auth/sessions`
- `GET /api/v1/auth/status`

## autonomy

- `GET /api/v1/autonomy/approvals`
- `DELETE /api/v1/autonomy/approvals/:id`
- `GET /api/v1/autonomy/approvals/:id`
- `POST /api/v1/autonomy/approvals/:id/approve`
- `POST /api/v1/autonomy/approvals/:id/decide`
- `POST /api/v1/autonomy/approvals/:id/reject`
- `POST /api/v1/autonomy/approvals/request`
- `POST /api/v1/autonomy/assess`
- `GET /api/v1/autonomy/budget`
- `PATCH /api/v1/autonomy/budget`
- `GET /api/v1/autonomy/config`
- `PATCH /api/v1/autonomy/config`
- `POST /api/v1/autonomy/config/reset`
- `POST /api/v1/autonomy/level`
- `GET /api/v1/autonomy/levels`
- `GET /api/v1/autonomy/pulse/directives`
- `PUT /api/v1/autonomy/pulse/directives`
- `GET /api/v1/autonomy/pulse/history`
- `POST /api/v1/autonomy/pulse/run`
- `PATCH /api/v1/autonomy/pulse/settings`
- `POST /api/v1/autonomy/pulse/start`
- `GET /api/v1/autonomy/pulse/stats`
- `GET /api/v1/autonomy/pulse/status`
- `POST /api/v1/autonomy/pulse/stop`
- `DELETE /api/v1/autonomy/remembered`
- `DELETE /api/v1/autonomy/tools/:tool`
- `POST /api/v1/autonomy/tools/allow`
- `POST /api/v1/autonomy/tools/block`

## bookmarks

- `GET /api/v1/bookmarks`
- `POST /api/v1/bookmarks`
- `DELETE /api/v1/bookmarks/:id`
- `GET /api/v1/bookmarks/:id`
- `PATCH /api/v1/bookmarks/:id`
- `POST /api/v1/bookmarks/:id/favorite`
- `GET /api/v1/bookmarks/categories`
- `GET /api/v1/bookmarks/favorites`
- `GET /api/v1/bookmarks/recent`

## bridges

- `GET /api/v1/bridges`
- `POST /api/v1/bridges`
- `DELETE /api/v1/bridges/:id`
- `GET /api/v1/bridges/:id`
- `PATCH /api/v1/bridges/:id`

## browser

- `POST /api/v1/browser/action`
- `GET /api/v1/browser/config`
- `POST /api/v1/browser/navigate`
- `POST /api/v1/browser/screenshot`
- `DELETE /api/v1/browser/session`
- `GET /api/v1/browser/workflows`
- `POST /api/v1/browser/workflows`
- `DELETE /api/v1/browser/workflows/:id`
- `GET /api/v1/browser/workflows/:id`
- `PATCH /api/v1/browser/workflows/:id`

## calendar

- `GET /api/v1/calendar`
- `POST /api/v1/calendar`
- `DELETE /api/v1/calendar/:id`
- `GET /api/v1/calendar/:id`
- `PATCH /api/v1/calendar/:id`
- `GET /api/v1/calendar/categories`
- `GET /api/v1/calendar/today`
- `GET /api/v1/calendar/upcoming`

## canvas

- `GET /api/v1/canvas`
- `DELETE /api/v1/canvas/:canvasId`
- `GET /api/v1/canvas/:canvasId/elements`
- `POST /api/v1/canvas/:canvasId/elements`
- `DELETE /api/v1/canvas/:canvasId/elements/:id`
- `PATCH /api/v1/canvas/:canvasId/elements/:id`
- `POST /api/v1/canvas/:canvasId/elements/:id/move`

## captures

- `GET /api/v1/captures`
- `POST /api/v1/captures`
- `DELETE /api/v1/captures/:id`
- `GET /api/v1/captures/:id`
- `POST /api/v1/captures/:id/process`
- `GET /api/v1/captures/inbox`
- `GET /api/v1/captures/stats`

## channels

- `GET /api/v1/channels`
- `GET /api/v1/channels/:id`
- `GET /api/v1/channels/:id/chats`
- `POST /api/v1/channels/:id/connect`
- `POST /api/v1/channels/:id/disconnect`
- `GET /api/v1/channels/:id/groups`
- `GET /api/v1/channels/:id/groups/:groupJid`
- `POST /api/v1/channels/:id/logout`
- `GET /api/v1/channels/:id/messages`
- `GET /api/v1/channels/:id/qr`
- `POST /api/v1/channels/:id/reconnect`
- `POST /api/v1/channels/:id/reply`
- `POST /api/v1/channels/:id/revoke-owner`
- `POST /api/v1/channels/:id/send`
- `POST /api/v1/channels/:id/setup`
- `GET /api/v1/channels/:id/stats`
- `GET /api/v1/channels/:id/users`
- `GET /api/v1/channels/auth/users`
- `DELETE /api/v1/channels/auth/users/:id`
- `POST /api/v1/channels/auth/users/:id/block`
- `POST /api/v1/channels/auth/users/:id/unblock`
- `DELETE /api/v1/channels/messages`
- `POST /api/v1/channels/messages/:messageId/read`
- `GET /api/v1/channels/messages/inbox`
- `GET /api/v1/channels/pairing`
- `GET /api/v1/channels/status`

## chat

- `POST /api/v1/chat`
- `POST /api/v1/chat/channel-send`
- `POST /api/v1/chat/compact`
- `GET /api/v1/chat/context-detail`
- `DELETE /api/v1/chat/conversations/:id`
- `GET /api/v1/chat/conversations/:id`
- `GET /api/v1/chat/fetch-url`
- `POST /api/v1/chat/generate`
- `GET /api/v1/chat/history`
- `DELETE /api/v1/chat/history/:id`
- `GET /api/v1/chat/history/:id`
- `PATCH /api/v1/chat/history/:id`
- `PATCH /api/v1/chat/history/:id/archive`
- `POST /api/v1/chat/history/:id/channel-reply`
- `GET /api/v1/chat/history/:id/unified`
- `POST /api/v1/chat/history/bulk-archive`
- `POST /api/v1/chat/history/bulk-delete`
- `DELETE /api/v1/chat/logs`
- `GET /api/v1/chat/logs`
- `GET /api/v1/chat/logs/:id`
- `GET /api/v1/chat/logs/stats`
- `POST /api/v1/chat/reset-context`
- `POST /api/v1/chat/search`

## claws

- `GET /api/v1/claws`
- `POST /api/v1/claws`
- `DELETE /api/v1/claws/:id`
- `GET /api/v1/claws/:id`
- `PUT /api/v1/claws/:id`
- `POST /api/v1/claws/:id/apply-recommendations`
- `POST /api/v1/claws/:id/approve-escalation`
- `GET /api/v1/claws/:id/audit`
- `POST /api/v1/claws/:id/deny-escalation`
- `GET /api/v1/claws/:id/doctor`
- `GET /api/v1/claws/:id/eval`
- `POST /api/v1/claws/:id/execute`
- `GET /api/v1/claws/:id/history`
- `POST /api/v1/claws/:id/message`
- `POST /api/v1/claws/:id/next-intent`
- `POST /api/v1/claws/:id/pause`
- `PUT /api/v1/claws/:id/plan`
- `POST /api/v1/claws/:id/reset-failures`
- `POST /api/v1/claws/:id/resume`
- `POST /api/v1/claws/:id/start`
- `POST /api/v1/claws/:id/steer`
- `POST /api/v1/claws/:id/stop`
- `PATCH /api/v1/claws/:id/tasks/:taskId`
- `POST /api/v1/claws/:id/tasks/:taskId/split`
- `GET /api/v1/claws/:id/trajectory`
- `GET /api/v1/claws/fleet/eval`
- `GET /api/v1/claws/health`
- `GET /api/v1/claws/presets`
- `GET /api/v1/claws/recommendations`
- `POST /api/v1/claws/recommendations/apply`
- `GET /api/v1/claws/stats`
- `GET /api/v1/claws/tasks`

## cli-chat

- `GET /api/v1/cli-chat/models/:id`
- `GET /api/v1/cli-chat/providers`
- `GET /api/v1/cli-chat/providers/:id`
- `POST /api/v1/cli-chat/test/:id`

## cli-providers

- `GET /api/v1/cli-providers`
- `POST /api/v1/cli-providers`
- `DELETE /api/v1/cli-providers/:id`
- `PUT /api/v1/cli-providers/:id`
- `POST /api/v1/cli-providers/:id/test`

## cli-tools

- `GET /api/v1/cli-tools`
- `POST /api/v1/cli-tools/:name/install`
- `POST /api/v1/cli-tools/custom`
- `DELETE /api/v1/cli-tools/custom/:name`
- `GET /api/v1/cli-tools/policies`
- `PUT /api/v1/cli-tools/policies/:toolName`
- `POST /api/v1/cli-tools/policies/batch`
- `POST /api/v1/cli-tools/refresh`

## coding-agents

- `GET /api/v1/coding-agents/orchestrate`
- `POST /api/v1/coding-agents/orchestrate`
- `DELETE /api/v1/coding-agents/orchestrate/:id`
- `GET /api/v1/coding-agents/orchestrate/:id`
- `POST /api/v1/coding-agents/orchestrate/:id/cancel`
- `POST /api/v1/coding-agents/orchestrate/:id/continue`
- `GET /api/v1/coding-agents/permissions`
- `DELETE /api/v1/coding-agents/permissions/:providerRef`
- `GET /api/v1/coding-agents/permissions/:providerRef`
- `PUT /api/v1/coding-agents/permissions/:providerRef`
- `GET /api/v1/coding-agents/results`
- `GET /api/v1/coding-agents/results/:id`
- `POST /api/v1/coding-agents/run`
- `GET /api/v1/coding-agents/sessions`
- `POST /api/v1/coding-agents/sessions`
- `DELETE /api/v1/coding-agents/sessions/:id`
- `GET /api/v1/coding-agents/sessions/:id`
- `GET /api/v1/coding-agents/sessions/:id/acp`
- `POST /api/v1/coding-agents/sessions/:id/acp/cancel`
- `POST /api/v1/coding-agents/sessions/:id/acp/prompt`
- `POST /api/v1/coding-agents/sessions/:id/input`
- `GET /api/v1/coding-agents/sessions/:id/output`
- `POST /api/v1/coding-agents/sessions/:id/resize`
- `GET /api/v1/coding-agents/skills/:providerRef`
- `POST /api/v1/coding-agents/skills/:providerRef`
- `DELETE /api/v1/coding-agents/skills/:providerRef/:id`
- `PUT /api/v1/coding-agents/skills/:providerRef/:id`
- `GET /api/v1/coding-agents/status`
- `GET /api/v1/coding-agents/subscriptions`
- `DELETE /api/v1/coding-agents/subscriptions/:providerRef`
- `GET /api/v1/coding-agents/subscriptions/:providerRef`
- `PUT /api/v1/coding-agents/subscriptions/:providerRef`
- `POST /api/v1/coding-agents/test`

## composio

- `GET /api/v1/composio/actions/search`
- `GET /api/v1/composio/apps`
- `GET /api/v1/composio/callback`
- `GET /api/v1/composio/connections`
- `POST /api/v1/composio/connections`
- `DELETE /api/v1/composio/connections/:id`
- `GET /api/v1/composio/connections/:id`
- `POST /api/v1/composio/connections/:id/refresh`
- `GET /api/v1/composio/status`

## config-services

- `GET /api/v1/config-services`
- `POST /api/v1/config-services`
- `DELETE /api/v1/config-services/:name`
- `GET /api/v1/config-services/:name`
- `PUT /api/v1/config-services/:name`
- `GET /api/v1/config-services/:name/entries`
- `POST /api/v1/config-services/:name/entries`
- `DELETE /api/v1/config-services/:name/entries/:entryId`
- `PUT /api/v1/config-services/:name/entries/:entryId`
- `PUT /api/v1/config-services/:name/entries/:entryId/default`
- `GET /api/v1/config-services/categories`
- `GET /api/v1/config-services/needed`
- `GET /api/v1/config-services/stats`

## contacts

- `GET /api/v1/contacts`
- `POST /api/v1/contacts`
- `DELETE /api/v1/contacts/:id`
- `GET /api/v1/contacts/:id`
- `PATCH /api/v1/contacts/:id`
- `POST /api/v1/contacts/:id/favorite`
- `GET /api/v1/contacts/birthdays`
- `GET /api/v1/contacts/companies`
- `GET /api/v1/contacts/favorites`
- `GET /api/v1/contacts/recent`
- `GET /api/v1/contacts/relationships`

## costs

- `GET /api/v1/costs`
- `GET /api/v1/costs/breakdown`
- `GET /api/v1/costs/budget`
- `POST /api/v1/costs/budget`
- `POST /api/v1/costs/estimate`
- `GET /api/v1/costs/expensive`
- `GET /api/v1/costs/export`
- `GET /api/v1/costs/history`
- `GET /api/v1/costs/models`
- `POST /api/v1/costs/record`
- `GET /api/v1/costs/subscriptions`
- `GET /api/v1/costs/usage`

## crews

- `GET /api/v1/crews`
- `DELETE /api/v1/crews/:id`
- `GET /api/v1/crews/:id`
- `POST /api/v1/crews/:id/delegate`
- `GET /api/v1/crews/:id/memory`
- `DELETE /api/v1/crews/:id/memory/:memoryId`
- `POST /api/v1/crews/:id/message`
- `POST /api/v1/crews/:id/pause`
- `POST /api/v1/crews/:id/resume`
- `GET /api/v1/crews/:id/status`
- `POST /api/v1/crews/:id/sync`
- `GET /api/v1/crews/:id/tasks`
- `POST /api/v1/crews/deploy`
- `GET /api/v1/crews/health`
- `GET /api/v1/crews/stats`
- `GET /api/v1/crews/templates`
- `GET /api/v1/crews/templates/:id`

## custom-data

- `DELETE /api/v1/custom-data/records/:id`
- `GET /api/v1/custom-data/records/:id`
- `PUT /api/v1/custom-data/records/:id`
- `GET /api/v1/custom-data/tables`
- `POST /api/v1/custom-data/tables`
- `DELETE /api/v1/custom-data/tables/:table`
- `GET /api/v1/custom-data/tables/:table`
- `PUT /api/v1/custom-data/tables/:table`
- `GET /api/v1/custom-data/tables/:table/records`
- `POST /api/v1/custom-data/tables/:table/records`
- `GET /api/v1/custom-data/tables/:table/search`
- `GET /api/v1/custom-data/tables/by-plugin/:pluginId`

## custom-tools

- `GET /api/v1/custom-tools`
- `POST /api/v1/custom-tools`
- `DELETE /api/v1/custom-tools/:id`
- `GET /api/v1/custom-tools/:id`
- `PATCH /api/v1/custom-tools/:id`
- `POST /api/v1/custom-tools/:id/approve`
- `POST /api/v1/custom-tools/:id/disable`
- `POST /api/v1/custom-tools/:id/enable`
- `POST /api/v1/custom-tools/:id/execute`
- `GET /api/v1/custom-tools/:id/executions`
- `POST /api/v1/custom-tools/:id/reject`
- `PATCH /api/v1/custom-tools/:id/workflow-usable`
- `GET /api/v1/custom-tools/active/definitions`
- `POST /api/v1/custom-tools/llm-review`
- `GET /api/v1/custom-tools/pending`
- `GET /api/v1/custom-tools/stats`
- `GET /api/v1/custom-tools/templates`
- `POST /api/v1/custom-tools/templates/:templateId/create`
- `POST /api/v1/custom-tools/test`
- `POST /api/v1/custom-tools/validate`

## dashboard

- `GET /api/v1/dashboard/briefing`
- `DELETE /api/v1/dashboard/briefing/cache`
- `POST /api/v1/dashboard/briefing/refresh`
- `POST /api/v1/dashboard/briefing/stream`
- `GET /api/v1/dashboard/data`
- `GET /api/v1/dashboard/timeline`

## db

- `POST /api/v1/db/backup`
- `DELETE /api/v1/db/backup/:filename`
- `GET /api/v1/db/backups`
- `GET /api/v1/db/backups/:filename/download`
- `GET /api/v1/db/export`
- `GET /api/v1/db/export/csv`
- `GET /api/v1/db/export/csv/:table`
- `POST /api/v1/db/export/save`
- `POST /api/v1/db/import`
- `POST /api/v1/db/import/csv/:table`
- `POST /api/v1/db/maintenance`
- `POST /api/v1/db/migrate`
- `POST /api/v1/db/migrate-schema`
- `GET /api/v1/db/operation/status`
- `POST /api/v1/db/restore`
- `GET /api/v1/db/stats`
- `GET /api/v1/db/status`

## debug

- `DELETE /api/v1/debug`
- `GET /api/v1/debug`
- `GET /api/v1/debug/circuit-breakers`
- `POST /api/v1/debug/circuit-breakers/reset`
- `GET /api/v1/debug/errors`
- `GET /api/v1/debug/recent`
- `GET /api/v1/debug/requests`
- `GET /api/v1/debug/sandbox`
- `POST /api/v1/debug/toggle`
- `GET /api/v1/debug/tools`

## edge

- `GET /api/v1/edge`
- `POST /api/v1/edge`
- `DELETE /api/v1/edge/:id`
- `GET /api/v1/edge/:id`
- `PATCH /api/v1/edge/:id`
- `POST /api/v1/edge/:id/command`
- `GET /api/v1/edge/:id/commands`
- `GET /api/v1/edge/:id/telemetry`
- `GET /api/v1/edge/:id/telemetry/:sensorId`
- `GET /api/v1/edge/mqtt/status`

## execution-permissions

- `GET /api/v1/execution-permissions`
- `PUT /api/v1/execution-permissions`
- `POST /api/v1/execution-permissions/approvals/:id/resolve`
- `POST /api/v1/execution-permissions/reset`
- `GET /api/v1/execution-permissions/test`

## expenses

- `GET /api/v1/expenses`
- `POST /api/v1/expenses`
- `DELETE /api/v1/expenses/:id`
- `GET /api/v1/expenses/:id`
- `PUT /api/v1/expenses/:id`
- `GET /api/v1/expenses/monthly`
- `GET /api/v1/expenses/summary`

## extensions

- `GET /api/v1/extensions`
- `POST /api/v1/extensions`
- `DELETE /api/v1/extensions/:id`
- `GET /api/v1/extensions/:id`
- `PATCH /api/v1/extensions/:id`
- `POST /api/v1/extensions/:id/audit`
- `POST /api/v1/extensions/:id/disable`
- `POST /api/v1/extensions/:id/enable`
- `POST /api/v1/extensions/:id/eval/grade`
- `POST /api/v1/extensions/:id/eval/optimize-description`
- `POST /api/v1/extensions/:id/eval/run`
- `GET /api/v1/extensions/:id/files`
- `DELETE /api/v1/extensions/:id/files/:path{.+}`
- `GET /api/v1/extensions/:id/files/:path{.+}`
- `PUT /api/v1/extensions/:id/files/:path{.+}`
- `GET /api/v1/extensions/:id/package`
- `POST /api/v1/extensions/:id/recover`
- `POST /api/v1/extensions/:id/reload`
- `POST /api/v1/extensions/:id/remove`
- `POST /api/v1/extensions/:id/uninstall`
- `POST /api/v1/extensions/audit-manifest`
- `GET /api/v1/extensions/gate-status`
- `POST /api/v1/extensions/generate`
- `POST /api/v1/extensions/generate-skill`
- `POST /api/v1/extensions/install`
- `POST /api/v1/extensions/scan`
- `POST /api/v1/extensions/upload`

## file-workspaces

- `GET /api/v1/file-workspaces`
- `POST /api/v1/file-workspaces`
- `DELETE /api/v1/file-workspaces/:id`
- `GET /api/v1/file-workspaces/:id`
- `GET /api/v1/file-workspaces/:id/download`
- `DELETE /api/v1/file-workspaces/:id/file/*`
- `GET /api/v1/file-workspaces/:id/file/*`
- `PUT /api/v1/file-workspaces/:id/file/*`
- `GET /api/v1/file-workspaces/:id/files`
- `POST /api/v1/file-workspaces/cleanup`
- `POST /api/v1/file-workspaces/session/:sessionId`

## goals

- `GET /api/v1/goals`
- `POST /api/v1/goals`
- `DELETE /api/v1/goals/:goalId/steps/:stepId`
- `PATCH /api/v1/goals/:goalId/steps/:stepId`
- `POST /api/v1/goals/:goalId/steps/:stepId/complete`
- `DELETE /api/v1/goals/:id`
- `GET /api/v1/goals/:id`
- `PATCH /api/v1/goals/:id`
- `GET /api/v1/goals/:id/steps`
- `POST /api/v1/goals/:id/steps`
- `GET /api/v1/goals/next-actions`
- `GET /api/v1/goals/stats`
- `GET /api/v1/goals/upcoming`

## habits

- `GET /api/v1/habits`
- `POST /api/v1/habits`
- `DELETE /api/v1/habits/:id`
- `GET /api/v1/habits/:id`
- `PATCH /api/v1/habits/:id`
- `POST /api/v1/habits/:id/archive`
- `POST /api/v1/habits/:id/log`
- `GET /api/v1/habits/:id/logs`
- `GET /api/v1/habits/categories`
- `GET /api/v1/habits/today`

## health

- `GET /api/v1/health`
- `GET /api/v1/health/live`
- `GET /api/v1/health/ready`
- `GET /api/v1/health/sandbox`
- `POST /api/v1/health/sandbox/pull-images`
- `POST /api/v1/health/sandbox/reset`
- `GET /api/v1/health/tool-dependencies`

## heartbeat-logs

- `GET /api/v1/heartbeat-logs`
- `GET /api/v1/heartbeat-logs/agent/:id`
- `GET /api/v1/heartbeat-logs/stats`

## heartbeats

- `GET /api/v1/heartbeats`
- `POST /api/v1/heartbeats`
- `DELETE /api/v1/heartbeats/:id`
- `GET /api/v1/heartbeats/:id`
- `PATCH /api/v1/heartbeats/:id`
- `POST /api/v1/heartbeats/:id/disable`
- `POST /api/v1/heartbeats/:id/enable`
- `GET /api/v1/heartbeats/export`
- `POST /api/v1/heartbeats/import`

## local-providers

- `GET /api/v1/local-providers`
- `POST /api/v1/local-providers`
- `DELETE /api/v1/local-providers/:id`
- `GET /api/v1/local-providers/:id`
- `PUT /api/v1/local-providers/:id`
- `POST /api/v1/local-providers/:id/discover`
- `GET /api/v1/local-providers/:id/models`
- `PATCH /api/v1/local-providers/:id/models/:modelId/toggle`
- `PATCH /api/v1/local-providers/:id/set-default`
- `PATCH /api/v1/local-providers/:id/toggle`
- `GET /api/v1/local-providers/templates`

## mcp

- `GET /api/v1/mcp`
- `POST /api/v1/mcp`
- `DELETE /api/v1/mcp/:id`
- `GET /api/v1/mcp/:id`
- `PUT /api/v1/mcp/:id`
- `POST /api/v1/mcp/:id/connect`
- `POST /api/v1/mcp/:id/disconnect`
- `PATCH /api/v1/mcp/:id/tool-settings`
- `GET /api/v1/mcp/:id/tools`
- `GET /api/v1/mcp/presets`
- `POST /api/v1/mcp/presets/:id/install`
- `GET /api/v1/mcp/serve/info`
- `POST /api/v1/mcp/tool-call`

## memories

- `GET /api/v1/memories`
- `POST /api/v1/memories`
- `DELETE /api/v1/memories/:id`
- `GET /api/v1/memories/:id`
- `PATCH /api/v1/memories/:id`
- `POST /api/v1/memories/:id/boost`
- `POST /api/v1/memories/backfill-embeddings`
- `POST /api/v1/memories/cleanup`
- `POST /api/v1/memories/decay`
- `GET /api/v1/memories/embedding-stats`
- `GET /api/v1/memories/search`
- `GET /api/v1/memories/stats`

## metrics

- `GET /api/v1/metrics`

## model-configs

- `GET /api/v1/model-configs`
- `POST /api/v1/model-configs`
- `GET /api/v1/model-configs/:provider`
- `DELETE /api/v1/model-configs/:provider/:model`
- `GET /api/v1/model-configs/:provider/:model`
- `PUT /api/v1/model-configs/:provider/:model`
- `PATCH /api/v1/model-configs/:provider/:model/toggle`
- `GET /api/v1/model-configs/capabilities/list`
- `POST /api/v1/model-configs/providers`
- `DELETE /api/v1/model-configs/providers/:id`
- `GET /api/v1/model-configs/providers/:id`
- `PUT /api/v1/model-configs/providers/:id`
- `POST /api/v1/model-configs/providers/:id/discover-models`
- `PATCH /api/v1/model-configs/providers/:id/toggle`
- `GET /api/v1/model-configs/providers/available`
- `GET /api/v1/model-configs/providers/list`
- `POST /api/v1/model-configs/sync`
- `POST /api/v1/model-configs/sync/apply`
- `DELETE /api/v1/model-configs/sync/provider/:id`
- `POST /api/v1/model-configs/sync/reset`

## model-routing

- `GET /api/v1/model-routing`
- `DELETE /api/v1/model-routing/:process`
- `GET /api/v1/model-routing/:process`
- `PUT /api/v1/model-routing/:process`
- `GET /api/v1/model-routing/channels`
- `DELETE /api/v1/model-routing/channels/:pluginId`
- `GET /api/v1/model-routing/channels/:pluginId`
- `PUT /api/v1/model-routing/channels/:pluginId`

## models

- `GET /api/v1/models`
- `GET /api/v1/models/:provider`
- `GET /api/v1/models/catalog/all`
- `POST /api/v1/models/sync`
- `GET /api/v1/models/sync/providers`

## notes

- `GET /api/v1/notes`
- `POST /api/v1/notes`
- `DELETE /api/v1/notes/:id`
- `GET /api/v1/notes/:id`
- `PATCH /api/v1/notes/:id`
- `POST /api/v1/notes/:id/archive`
- `POST /api/v1/notes/:id/pin`
- `POST /api/v1/notes/:id/unarchive`
- `GET /api/v1/notes/archived`
- `GET /api/v1/notes/categories`
- `GET /api/v1/notes/pinned`

## notifications

- `POST /api/v1/notifications/broadcast`
- `POST /api/v1/notifications/channel`
- `GET /api/v1/notifications/preferences/:userId`
- `PUT /api/v1/notifications/preferences/:userId`
- `POST /api/v1/notifications/send`

## plugins

- `GET /api/v1/plugins`
- `DELETE /api/v1/plugins/:id`
- `GET /api/v1/plugins/:id`
- `PUT /api/v1/plugins/:id/config`
- `POST /api/v1/plugins/:id/disable`
- `POST /api/v1/plugins/:id/enable`
- `POST /api/v1/plugins/:id/permissions`
- `GET /api/v1/plugins/:id/required-services`
- `GET /api/v1/plugins/:id/settings`
- `PUT /api/v1/plugins/:id/settings`
- `GET /api/v1/plugins/meta/capabilities`
- `GET /api/v1/plugins/meta/permissions`
- `GET /api/v1/plugins/stats`
- `GET /api/v1/plugins/tools`

## pomodoro

- `GET /api/v1/pomodoro/session`
- `POST /api/v1/pomodoro/session/:id/complete`
- `POST /api/v1/pomodoro/session/:id/interrupt`
- `POST /api/v1/pomodoro/session/start`
- `GET /api/v1/pomodoro/sessions`
- `GET /api/v1/pomodoro/settings`
- `PATCH /api/v1/pomodoro/settings`
- `GET /api/v1/pomodoro/stats`
- `GET /api/v1/pomodoro/stats/daily/:date`

## profile

- `GET /api/v1/profile`
- `GET /api/v1/profile/categories`
- `GET /api/v1/profile/category/:category`
- `DELETE /api/v1/profile/data`
- `POST /api/v1/profile/data`
- `GET /api/v1/profile/export`
- `POST /api/v1/profile/import`
- `GET /api/v1/profile/inferred`
- `POST /api/v1/profile/inferred/confirm`
- `POST /api/v1/profile/quick`
- `GET /api/v1/profile/search`
- `GET /api/v1/profile/summary`

## provider-auth

- `DELETE /api/v1/provider-auth/config/:provider`
- `GET /api/v1/provider-auth/config/:provider`
- `PUT /api/v1/provider-auth/config/:provider`
- `POST /api/v1/provider-auth/oauth/device/poll`
- `POST /api/v1/provider-auth/oauth/device/start`
- `GET /api/v1/provider-auth/providers`
- `POST /api/v1/provider-auth/signout`

## providers

- `GET /api/v1/providers`
- `GET /api/v1/providers/:id`
- `DELETE /api/v1/providers/:id/config`
- `GET /api/v1/providers/:id/config`
- `PUT /api/v1/providers/:id/config`
- `GET /api/v1/providers/:id/models`
- `PATCH /api/v1/providers/:id/toggle`
- `GET /api/v1/providers/categories`
- `GET /api/v1/providers/overrides/all`

## pulse

- `GET /api/v1/pulse/claws`

## security

- `POST /api/v1/security/scan`
- `POST /api/v1/security/scan/cli-tools`
- `POST /api/v1/security/scan/custom-tool`
- `POST /api/v1/security/scan/custom-tools`
- `POST /api/v1/security/scan/extensions`
- `POST /api/v1/security/scan/trigger`
- `POST /api/v1/security/scan/triggers`
- `POST /api/v1/security/scan/workflow`
- `POST /api/v1/security/scan/workflows`

## settings

- `GET /api/v1/settings`
- `POST /api/v1/settings/api-keys`
- `DELETE /api/v1/settings/api-keys/:provider`
- `GET /api/v1/settings/coding-agents/allowed-dirs`
- `PUT /api/v1/settings/coding-agents/allowed-dirs`
- `GET /api/v1/settings/data-info`
- `POST /api/v1/settings/default-model`
- `POST /api/v1/settings/default-provider`
- `GET /api/v1/settings/max-llm-concurrency`
- `PUT /api/v1/settings/max-llm-concurrency`
- `GET /api/v1/settings/sandbox`
- `POST /api/v1/settings/sandbox`
- `POST /api/v1/settings/sandbox/disable`
- `POST /api/v1/settings/sandbox/enable`
- `GET /api/v1/settings/tool-groups`
- `PUT /api/v1/settings/tool-groups`

## skills

- `DELETE /api/v1/skills/:id`
- `POST /api/v1/skills/:id/remove`
- `POST /api/v1/skills/:id/uninstall`
- `POST /api/v1/skills/check-updates`
- `GET /api/v1/skills/featured`
- `POST /api/v1/skills/install-npm`
- `GET /api/v1/skills/npm/:name`
- `GET /api/v1/skills/permissions`
- `GET /api/v1/skills/permissions/:id`
- `POST /api/v1/skills/permissions/:id`
- `GET /api/v1/skills/search`

## souls

- `GET /api/v1/souls`
- `POST /api/v1/souls`
- `DELETE /api/v1/souls/:agentId`
- `GET /api/v1/souls/:agentId`
- `PUT /api/v1/souls/:agentId`
- `POST /api/v1/souls/:agentId/command`
- `POST /api/v1/souls/:agentId/feedback`
- `GET /api/v1/souls/:agentId/goals`
- `POST /api/v1/souls/:agentId/goals`
- `GET /api/v1/souls/:agentId/logs`
- `GET /api/v1/souls/:agentId/logs/:logId`
- `GET /api/v1/souls/:agentId/memories`
- `POST /api/v1/souls/:agentId/mission`
- `GET /api/v1/souls/:agentId/stats`
- `GET /api/v1/souls/:agentId/tasks`
- `POST /api/v1/souls/:agentId/test`
- `GET /api/v1/souls/:agentId/tools`
- `PUT /api/v1/souls/:agentId/tools`
- `GET /api/v1/souls/:agentId/versions`
- `GET /api/v1/souls/:agentId/versions/:v`
- `POST /api/v1/souls/deploy`
- `GET /api/v1/souls/health`
- `GET /api/v1/souls/stats`

## summary

- `GET /api/v1/summary`

## tasks

- `GET /api/v1/tasks`
- `POST /api/v1/tasks`
- `DELETE /api/v1/tasks/:id`
- `GET /api/v1/tasks/:id`
- `PATCH /api/v1/tasks/:id`
- `POST /api/v1/tasks/:id/complete`
- `GET /api/v1/tasks/categories`
- `GET /api/v1/tasks/overdue`
- `GET /api/v1/tasks/today`
- `GET /api/v1/tasks/upcoming`

## tools

- `GET /api/v1/tools`
- `GET /api/v1/tools/:name`
- `POST /api/v1/tools/:name/execute`
- `GET /api/v1/tools/:name/source`
- `POST /api/v1/tools/:name/stream`
- `POST /api/v1/tools/batch`
- `GET /api/v1/tools/meta/categories`
- `GET /api/v1/tools/meta/grouped`

## triggers

- `GET /api/v1/triggers`
- `POST /api/v1/triggers`
- `DELETE /api/v1/triggers/:id`
- `GET /api/v1/triggers/:id`
- `PATCH /api/v1/triggers/:id`
- `POST /api/v1/triggers/:id/disable`
- `POST /api/v1/triggers/:id/enable`
- `POST /api/v1/triggers/:id/fire`
- `GET /api/v1/triggers/:id/history`
- `POST /api/v1/triggers/cleanup`
- `GET /api/v1/triggers/due`
- `POST /api/v1/triggers/engine/start`
- `GET /api/v1/triggers/engine/status`
- `POST /api/v1/triggers/engine/stop`
- `POST /api/v1/triggers/from-natural-language`
- `GET /api/v1/triggers/history`
- `GET /api/v1/triggers/stats`

## tunnel

- `GET /api/v1/tunnel`
- `PUT /api/v1/tunnel/config`
- `POST /api/v1/tunnel/start`
- `POST /api/v1/tunnel/stop`
- `GET /api/v1/tunnel/url`

## voice

- `GET /api/v1/voice/config`
- `GET /api/v1/voice/diagnostics`
- `GET /api/v1/voice/status`
- `POST /api/v1/voice/synthesize`
- `POST /api/v1/voice/transcribe`
- `GET /api/v1/voice/voices`

## workflows

- `GET /api/v1/workflows`
- `POST /api/v1/workflows`
- `DELETE /api/v1/workflows/:id`
- `GET /api/v1/workflows/:id`
- `PATCH /api/v1/workflows/:id`
- `POST /api/v1/workflows/:id/cancel`
- `POST /api/v1/workflows/:id/clone`
- `POST /api/v1/workflows/:id/execute`
- `GET /api/v1/workflows/:id/logs`
- `POST /api/v1/workflows/:id/run`
- `GET /api/v1/workflows/:id/run/:logId`
- `GET /api/v1/workflows/:id/versions`
- `POST /api/v1/workflows/:id/versions/:version/restore`
- `GET /api/v1/workflows/active-tool-names`
- `POST /api/v1/workflows/approvals/:id/approve`
- `POST /api/v1/workflows/approvals/:id/reject`
- `GET /api/v1/workflows/approvals/all`
- `GET /api/v1/workflows/approvals/pending`
- `POST /api/v1/workflows/copilot`
- `GET /api/v1/workflows/logs/:logId`
- `POST /api/v1/workflows/logs/:logId/replay`
- `GET /api/v1/workflows/logs/recent`

## workspaces

- `GET /api/v1/workspaces`
- `POST /api/v1/workspaces`
- `DELETE /api/v1/workspaces/:id`
- `GET /api/v1/workspaces/:id`
- `PATCH /api/v1/workspaces/:id`
- `GET /api/v1/workspaces/:id/container/logs`
- `POST /api/v1/workspaces/:id/container/start`
- `GET /api/v1/workspaces/:id/container/status`
- `POST /api/v1/workspaces/:id/container/stop`
- `GET /api/v1/workspaces/:id/download`
- `POST /api/v1/workspaces/:id/execute`
- `GET /api/v1/workspaces/:id/executions`
- `GET /api/v1/workspaces/:id/files`
- `DELETE /api/v1/workspaces/:id/files/*`
- `GET /api/v1/workspaces/:id/files/*`
- `PUT /api/v1/workspaces/:id/files/*`
- `GET /api/v1/workspaces/:id/stats`
- `GET /api/v1/workspaces/system/status`
