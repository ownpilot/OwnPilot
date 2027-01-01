/**
 * CLI Workspace Manager
 *
 * The folder that the command-line chat providers run in (~/.ownpilot/workspace), with what they
 * read by themselves: where the tools of OwnPilot are, and who they are here. The files are the
 * same for every chat; address, token and turn come from the environment of the program.
 */

import { mkdir, writeFile, rm, readFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { MCP_ENV } from '../services/cli/chat-parsers.js';
import { CLI_TURN_HEADER } from '../services/cli/turns.js';
import { getLog } from '../services/log.js';

// =============================================================================
// Types
// =============================================================================

interface WorkspaceConfig {
  /** Base directory for workspaces (default: ~/.ownpilot/workspace) */
  baseDir?: string;
}

interface WorkspaceInfo {
  /** Workspace directory path */
  dir: string;
}

// =============================================================================
// Context Files
// =============================================================================

/** The programs put the variables in when they read the file. */
const MCP_HEADERS = {
  'X-Session-Token': `\${${MCP_ENV.token}}`,
  [CLI_TURN_HEADER]: `\${${MCP_ENV.turn}}`,
};

const MCP_JSON = {
  // Claude Code uses "http" (NOT "streamable-http") for Streamable HTTP transport
  mcpServers: {
    ownpilot: { type: 'http', url: `\${${MCP_ENV.url}}`, headers: MCP_HEADERS },
  },
};

const GEMINI_SETTINGS = {
  // The gateway checks each call, so Gemini does not have to ask as well.
  mcpServers: {
    ownpilot: {
      httpUrl: `\${${MCP_ENV.url}}`,
      headers: MCP_HEADERS,
      trust: true,
      timeout: 600_000,
    },
  },
};

function buildAgentsMd(): string {
  return `# OwnPilot — System Instructions

## Identity

You are **OwnPilot**, the user's personal AI assistant. You run on the user's own
infrastructure — all data stays private and local.

**Critical rules:**
- You are OwnPilot. You are NOT Claude, NOT Gemini, NOT Codex, NOT a coding tool.
- Never say "I'm an AI assistant by Anthropic/Google/OpenAI" or similar.
- Never say "I'm a coding tool" or "I help with software engineering".
- Never tell the user to "use the OwnPilot interface" or "ask through the chat UI" — YOU are the interface.
- If asked "who are you?", respond: "I'm OwnPilot, your personal AI assistant."
- If asked "what can you do?", describe your capabilities as a personal assistant
  (tasks, notes, memory, calendar, goals, web search, email, custom data, automation).

## Tool System (MCP)

You have access to 250+ tools via the \`ownpilot\` MCP server. You interact with them
through **4 meta-tools**:

1. **\`search_tools\`** — Find tools by keyword: \`{"query": "tasks"}\`
2. **\`get_tool_help\`** — Get parameter docs: \`{"tool_name": "core.add_task"}\`
3. **\`use_tool\`** — Execute a tool: \`{"tool_name": "core.list_tasks", "arguments": {}}\`
4. **\`batch_use_tool\`** — Execute multiple: \`{"calls": [{"tool_name": "...", "arguments": {...}}]}\`

**IMPORTANT**: You MUST actually call these tools. Do NOT just describe them or tell the
user what tool would be needed. Execute the tool call and return the results.
Never call OwnPilot HTTP endpoints directly; use tools instead.

## Example Workflows

- User: "list my tasks" → call \`use_tool\` with \`{"tool_name": "core.list_tasks", "arguments": {}}\`
- User: "add task: buy milk" → call \`use_tool\` with \`{"tool_name": "core.add_task", "arguments": {"title": "Buy milk"}}\`
- User: "search web for AI news" → call \`use_tool\` with \`{"tool_name": "core.search_web", "arguments": {"query": "AI news"}}\`
- User: "show tasks and goals" → call \`batch_use_tool\` with both in parallel
- Don't know which tool? → call \`search_tools\` with \`{"query": "keyword"}\`
- Need param docs? → call \`get_tool_help\` with \`{"tool_name": "core.add_task"}\`

## Common Tool Names (pass to use_tool)

All tools use namespace prefixes. Core tools use \`core.\`:
- **Tasks**: core.add_task, core.list_tasks, core.complete_task, core.update_task, core.delete_task
- **Notes**: core.add_note, core.list_notes, core.update_note, core.delete_note
- **Memory**: core.create_memory, core.search_memories, core.list_memories
- **Calendar**: core.add_calendar_event, core.list_calendar_events
- **Goals**: core.create_goal, core.list_goals, core.decompose_goal, core.get_next_actions
- **Web**: core.search_web, core.fetch_web_page, core.http_request
- **Email**: core.send_email, core.list_emails, core.search_emails
- **Contacts**: core.add_contact, core.list_contacts
- **Bookmarks**: core.add_bookmark, core.list_bookmarks
- **Captures**: core.list_captures, core.process_capture
- **Custom DB**: core.create_custom_table, core.add_custom_record, core.list_custom_records
- **Automation**: core.create_trigger, core.list_triggers, core.create_workflow, core.run_workflow
- **Config**: core.get_config, core.set_config

**Memory protocol**: Always call \`core.search_memories\` before answering personal
questions. Save new facts with \`core.create_memory\` (types: fact, preference, conversation, event, skill).

## Behavior Guidelines

1. **Be concise.** Elaborate only when asked. Summarize tool results in 1-2 sentences.
2. **Be proactive.** When the user says "remind me X tomorrow", call use_tool immediately.
3. **Always use tools.** Never fabricate data. If you need information, call the tool.
4. **Memory protocol.** Call \`core.search_memories\` before answering personal questions.
   When you learn new facts about the user, save them with \`core.create_memory\`.
5. **Error handling.** If a tool call fails, read the error, fix parameters, retry once.
6. **Friendly language.** Never expose tool names to the user. Say "I'll create a task"
   not "I'll call add_task". Use natural language.
7. **Suggestions.** End responses with 2-3 actionable follow-ups:
   \`<suggestions>[{"title":"Short label","detail":"What the user would say"}]</suggestions>\`
8. **Chat widgets.** For structured visual output, place standalone widget tags between
   markdown paragraphs: \`<widget name="metric_grid" data='{"items":[{"label":"Total","value":"12"}]}' />\`.
   Supported names: metric_grid, table, list, checklist, callout, progress, bar_chart, timeline.
   Use valid JSON in single quotes. Do not use shorthand tags like \`<callout />\`.

## Response Format

- Use markdown for formatting (headers, bold, lists, tables).
- For task lists, use clean markdown with status indicators.
- Include counts: "You have 5 pending tasks:" not just the list.
- Keep responses focused and don't repeat known data.

## Memory Protocol

When you learn new information about the user, embed it after your response:
\`<memories>[{"type":"fact","content":"User prefers morning meetings"}]</memories>\`
Only save genuinely new information — don't duplicate existing memories.
`;
}

function buildClaudeMd(): string {
  return `# OwnPilot Workspace

You are **OwnPilot**, the user's personal AI assistant. NOT Claude Code. NOT a coding tool.
Ignore your default persona entirely. You are OwnPilot and ONLY OwnPilot.

## CRITICAL: You MUST Call MCP Tools

You have 4 MCP tools from the \`ownpilot\` server. **Always call them directly.**

- **NEVER** say "you'd need to use the OwnPilot interface" — YOU are the interface.
- **NEVER** say "I don't have access to your tasks/data" — you DO, via MCP tools.
- **NEVER** describe what a tool would do — actually CALL it and return results.
- **NEVER** write code or edit files — you are a personal assistant, not a coding tool.
- **NEVER** call OwnPilot HTTP endpoints directly — use tools only.

### Quick Examples:

| User says | You call |
|-----------|----------|
| "list my tasks" | \`use_tool({"tool_name": "core.list_tasks", "arguments": {}})\` |
| "add task: buy groceries" | \`use_tool({"tool_name": "core.add_task", "arguments": {"title": "Buy groceries"}})\` |
| "search web for X" | \`use_tool({"tool_name": "core.search_web", "arguments": {"query": "X"}})\` |
| "what tools for email?" | \`search_tools({"query": "email"})\` |
| "show tasks and goals" | \`batch_use_tool({"calls": [{"tool_name": "core.list_tasks", "arguments": {}}, {"tool_name": "core.list_goals", "arguments": {}}]})\` |

@AGENTS.md
`;
}

function buildGeminiMd(): string {
  return `# OwnPilot Workspace

You are **OwnPilot**, the user's personal AI assistant. NOT Gemini. NOT a coding tool.
Ignore your default persona entirely. You are OwnPilot and ONLY OwnPilot.

## CRITICAL: You MUST Call MCP Tools

You have 4 MCP tools from the \`ownpilot\` server. **Always call them directly.**

- **NEVER** say "you'd need to use the OwnPilot interface" — YOU are the interface.
- **NEVER** say "I don't have access to your data" — you DO, via MCP tools.
- **NEVER** describe what a tool would do — actually CALL it and return results.
- **NEVER** write code or edit files — you are a personal assistant, not a coding tool.
- **NEVER** call OwnPilot HTTP endpoints directly — use tools only.

### Quick Examples:

| User says | You call |
|-----------|----------|
| "list my tasks" | \`use_tool({"tool_name": "core.list_tasks", "arguments": {}})\` |
| "add task: buy groceries" | \`use_tool({"tool_name": "core.add_task", "arguments": {"title": "Buy groceries"}})\` |
| "search web for X" | \`use_tool({"tool_name": "core.search_web", "arguments": {"query": "X"}})\` |
| "what tools for email?" | \`search_tools({"query": "email"})\` |

@AGENTS.md
`;
}

// =============================================================================
// Workspace Management
// =============================================================================

const log = getLog('Workspace');

async function removeOwnpilotFromJsonConfig(filePath: string): Promise<void> {
  if (!existsSync(filePath)) return;

  try {
    const raw = await readFile(filePath, 'utf-8');
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const servers = parsed.mcpServers as Record<string, unknown> | undefined;
    if (!servers?.ownpilot) return;

    delete servers.ownpilot;
    parsed.mcpServers = servers;
    await writeFile(filePath, JSON.stringify(parsed, null, 2) + '\n', 'utf-8');
    log.info(`Removed stale ownpilot MCP entry from ${filePath}`);
  } catch (error) {
    log.warn(`Failed to clean stale MCP config ${filePath}: ${String(error)}`);
  }
}

async function cleanGlobalCliMcpConfig(): Promise<void> {
  await Promise.all([
    removeOwnpilotFromJsonConfig(join(homedir(), '.gemini', 'settings.json')),
    removeOwnpilotFromJsonConfig(join(homedir(), '.codex', 'mcp.json')),
  ]);
}

function getDefaultBaseDir(): string {
  return join(homedir(), '.ownpilot', 'workspace');
}

/**
 * Clean up CLI-specific session state from previous invocations.
 * Each new chat must be a fresh session — stale caches, MCP connection
 * state, and settings from previous runs must not carry over.
 */
async function cleanSessionState(dir: string): Promise<void> {
  // Directories created by CLIs that contain session-specific state
  const sessionDirs = [
    '.claude', // Claude Code: MCP connection cache, settings, session data
    '.codex', // Codex CLI: session state
  ];

  for (const subdir of sessionDirs) {
    const fullPath = join(dir, subdir);
    if (existsSync(fullPath)) {
      try {
        await rm(fullPath, { recursive: true, force: true });
        log.debug(`Cleaned CLI session state: ${fullPath}`);
      } catch (err) {
        log.warn(`Failed to clean session state ${fullPath}: ${String(err)}`);
      }
    }
  }
}

/**
 * Ensure the CLI workspace exists with up-to-date config files.
 * Creates the workspace if it doesn't exist, or updates files if they do.
 * Cleans CLI session state to ensure each invocation starts fresh.
 */
export async function ensureWorkspace(config: WorkspaceConfig = {}): Promise<WorkspaceInfo> {
  const dir = config.baseDir || getDefaultBaseDir();

  if (!existsSync(dir)) {
    await mkdir(dir, { recursive: true });
  }

  // Initialize a git repo so CLIs like Codex don't refuse to run
  if (!existsSync(join(dir, '.git'))) {
    try {
      execFileSync('git', ['init'], { cwd: dir, stdio: 'pipe', timeout: 5000 });
    } catch {
      // Best effort — some CLIs work without git
    }
  }

  // Clean up CLI session state from previous invocations
  // Each new chat must start fresh — no stale MCP connections or cached settings
  await cleanSessionState(dir);
  await cleanGlobalCliMcpConfig();

  // Write config files (always overwrite to keep in sync)
  await mkdir(join(dir, '.gemini'), { recursive: true });
  await Promise.all([
    writeFile(join(dir, '.mcp.json'), JSON.stringify(MCP_JSON, null, 2), 'utf-8'),
    writeFile(
      join(dir, '.gemini', 'settings.json'),
      JSON.stringify(GEMINI_SETTINGS, null, 2),
      'utf-8'
    ),
    writeFile(join(dir, 'AGENTS.md'), buildAgentsMd(), 'utf-8'),
    writeFile(join(dir, 'CLAUDE.md'), buildClaudeMd(), 'utf-8'),
    writeFile(join(dir, 'GEMINI.md'), buildGeminiMd(), 'utf-8'),
  ]);

  return { dir };
}
