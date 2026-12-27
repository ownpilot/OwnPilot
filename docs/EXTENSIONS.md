# Extend OwnPilot

| Way                | What it is                                                                       |
| ------------------ | -------------------------------------------------------------------------------- |
| **MCP server**     | tools of another program. Add it under **Settings → MCP Servers**                |
| **Connected apps** | services such as Google or Notion, through [Composio](https://composio.dev)      |
| **Skill**          | instructions in a `SKILL.md`, which tell the assistant how to do something       |
| **Extension**      | tools in JavaScript, with instructions, triggers and settings                    |
| **Custom tool**    | one tool in JavaScript. You write it in the web interface, or the assistant does |

Install only what you trust, and look at the permissions. **Settings → Security Scanner** checks what is installed.

## Skills

A folder with a `SKILL.md` in the open format of [AgentSkills.io](https://agentskills.io):

```markdown
---
name: weekly-report
description: Writes the weekly report. Use it when the user asks for a report about the week.
---

1. Read the tasks that were completed this week.
2. …
```

The assistant sees the name and the description, and reads the rest when it needs it. So the description must say when the skill is of use. Nine examples come with OwnPilot, switched off (`packages/gateway/data/example-skills`).

Install one in the web interface, or with `ownpilot skill install <name or folder>` from npm or from disk. Scripts of a skill run only with `OWNPILOT_ENABLE_SKILL_SCRIPTS=true`.

## Extensions

A folder with an `extension.json`, in `extensions/` of the data directory:

```json
{
  "id": "shout",
  "name": "Shout",
  "version": "1.0.0",
  "description": "Writes a note in capital letters",
  "permissions": { "required": ["notes"], "optional": [] },
  "tools": [
    {
      "name": "shout_note",
      "description": "Save a note in capital letters",
      "parameters": {
        "type": "object",
        "properties": { "text": { "type": "string" } },
        "required": ["text"]
      },
      "code": "const content = args.text.toUpperCase(); return utils.callTool('add_note', { title: 'Shout', content });"
    }
  ]
}
```

It can also have a `system_prompt`, `triggers`, `required_services` (settings that the user fills in), `category`, `tags` and `icon`. The types are in `packages/gateway/src/services/extension/types.ts`.

The code runs in a sandbox. It reaches other tools only through `utils.callTool()`, and each of them needs a permission that the user has given:

`memories`, `goals`, `tasks`, `contacts`, `calendar`, `notes`, `custom-data`, `triggers`, `network`, `browser`, `config`, `expenses`, `bookmarks`, `habits`

`services/extension/permissions.ts` lists the tools of each permission. A tool that is not listed there cannot be called.

## Custom tools

The code gets `args`, returns the result, and has `utils` with helpers and `callTool()`. A tool that needs `fetch`, files, a shell and so on names it in `permissions`; one that you did not write yourself waits for your approval when it asks for a dangerous one.

With `OWNPILOT_STRICT_CALLTOOL=true` a custom tool may call only tools that read, or that it has a permission for.

## OwnPilot as an MCP server

Other programs, such as Claude Desktop, Claude Code or Cursor, can use the tools of OwnPilot at `http://localhost:8080/api/v1/mcp/serve` (Streamable HTTP), with an API key. `GET /api/v1/mcp/serve/info` has the configuration for each of them, ready to copy.
