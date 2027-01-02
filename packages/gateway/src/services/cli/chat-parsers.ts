/**
 * What the command-line programs (Claude Code, Codex, Gemini) are given, and how their output
 * is read.
 */

import type { Message, TokenUsage } from '@ownpilot/core/agent';
import { CLI_TURN_HEADER } from './turns.js';

export type CliChatBinary = 'claude' | 'codex' | 'gemini';

// =============================================================================
// Messages
// =============================================================================

/** The programs take one text, so the conversation becomes one. */
export function messagesToPrompt(messages: readonly Message[]): {
  prompt: string;
  systemPrompt: string;
} {
  const system: string[] = [];
  const turns: Array<{ role: 'User' | 'Assistant'; text: string }> = [];

  for (const { role, content } of messages) {
    const text =
      typeof content === 'string'
        ? content
        : content.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('\n');
    if (!text) continue;
    if (role === 'system') system.push(text);
    else if (role === 'user') turns.push({ role: 'User', text });
    else if (role === 'assistant') turns.push({ role: 'Assistant', text });
  }

  const history = turns.slice(0, -1).map(({ role, text }) => `${role}: ${text}`);
  return {
    prompt: [
      ...(history.length > 0
        ? [`<conversation_history>\n${history.join('\n\n')}\n</conversation_history>`]
        : []),
      turns.at(-1)?.text ?? '',
    ].join('\n\n'),
    systemPrompt: system.join('\n\n'),
  };
}

/** For a program that has no option for a system prompt. */
export function inlineSystemPrompt(prompt: string, systemPrompt: string): string {
  return systemPrompt ? `<system_prompt>\n${systemPrompt}\n</system_prompt>\n\n${prompt}` : prompt;
}

// =============================================================================
// Arguments
// =============================================================================

/** The environment of the program; the token stays out of its arguments and of files. */
export const MCP_ENV = {
  url: 'OWNPILOT_MCP_URL',
  token: 'OWNPILOT_MCP_TOKEN',
  turn: 'OWNPILOT_MCP_TURN',
} as const;

const MCP_TOOLS = ['search_tools', 'get_tool_help', 'use_tool', 'batch_use_tool'];

const CLI_MODEL_PATTERN = /^[a-zA-Z0-9._:/-]{1,128}$/;

interface CliArgs {
  model?: string;
  /** Address of the tools of OwnPilot; without it the program has no tools. */
  mcpUrl?: string;
  /** Claude: file with the system prompt */
  systemPromptFile?: string;
  /** Claude: a settings.json of the user */
  settingsFile?: string;
}

/** Without a model the program takes the one that the user has set there. */
export function cliModel(model?: string): string | undefined {
  if (!model || model === 'default' || model === 'cli-default') return undefined;
  return CLI_MODEL_PATTERN.test(model) ? model : undefined;
}

const CODEX_FEATURES_OFF = [
  'shell_tool',
  'unified_exec',
  'view_image',
  'multi_agent',
  'apps',
  'plugins',
];

/**
 * The prompt goes to the standard input. The programs run without their own tools (shell, files,
 * web), because nobody is asked about these; those of OwnPilot do the same and ask the owner.
 * MCP servers that the owner has set up in Codex stay, with the approvals that are set there.
 */
const ARGUMENTS: Record<CliChatBinary, (options: CliArgs) => string[]> = {
  claude: ({ model, mcpUrl, systemPromptFile, settingsFile }) => [
    '-p',
    ...['--output-format', 'stream-json', '--verbose', '--include-partial-messages'],
    '--no-session-persistence',
    ...['--tools', ''],
    '--strict-mcp-config',
    ...(mcpUrl
      ? [
          ...['--mcp-config', '.mcp.json'],
          ...['--allowedTools', MCP_TOOLS.map((name) => `mcp__ownpilot__${name}`).join(',')],
        ]
      : []),
    ...(systemPromptFile ? ['--system-prompt-file', systemPromptFile] : []),
    ...(model ? ['--model', model] : []),
    ...(settingsFile ? ['--settings', settingsFile] : []),
  ],
  codex: ({ model, mcpUrl }) => [
    ...['exec', '--json', '--ephemeral', '--skip-git-repo-check'],
    // The sandbox is for what a newer version may add.
    ...['--sandbox', 'read-only', '--web-search', 'disabled'],
    ...CODEX_FEATURES_OFF.flatMap((feature) => ['--disable', feature]),
    ...(mcpUrl
      ? [
          `mcp_servers.ownpilot.url=${JSON.stringify(mcpUrl)}`,
          `mcp_servers.ownpilot.env_http_headers={"X-Session-Token"="${MCP_ENV.token}","${CLI_TURN_HEADER}"="${MCP_ENV.turn}"}`,
          // Otherwise `exec` refuses each call, because it cannot ask. The gateway asks.
          'mcp_servers.ownpilot.default_tools_approval_mode="approve"',
          'mcp_servers.ownpilot.tool_timeout_sec=600',
        ].flatMap((setting) => ['-c', setting])
      : []),
    ...(model ? ['--model', model] : []),
  ],
  // Written from its documentation and not tried: without a terminal it refuses its own tools that
  // need a yes. The settings in the workspace name our server.
  gemini: ({ model }) => ['--output-format', 'json', ...(model ? ['--model', model] : [])],
};

export function buildCliArgs(binary: CliChatBinary, options: CliArgs): string[] {
  return ARGUMENTS[binary]({ ...options, model: cliModel(options.model) });
}

// =============================================================================
// Output
// =============================================================================

export interface CliReader {
  /** Takes a line of the output; gives the text that it adds to the answer. */
  read(line: string): string;
  /** Call it after the last line; gives text that is left. */
  finish?(): string;
  usage?: TokenUsage;
  /** What the program says went wrong */
  error?: string;
}

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const object = (value: unknown): Json => (isObject(value) ? value : {});
const count = (value: unknown): number => (typeof value === 'number' ? value : 0);

function parseLine(line: string): Json | undefined {
  try {
    const value: unknown = JSON.parse(line);
    return isObject(value) ? value : undefined;
  } catch {
    return undefined; // A notice between the events
  }
}

function tokenUsage(
  prompt: number,
  completion: number,
  cached: number,
  context?: number
): TokenUsage {
  return {
    promptTokens: prompt,
    completionTokens: completion,
    totalTokens: prompt + completion,
    ...(cached > 0 && { cachedTokens: cached }),
    ...(context && { contextTokens: context }),
  };
}

/** Claude counts the cached part of a prompt apart. */
const claudePrompt = (usage: Json): number =>
  count(usage.input_tokens) +
  count(usage.cache_read_input_tokens) +
  count(usage.cache_creation_input_tokens);

function claudeReader(): CliReader {
  let hasAnswer = false;
  /** A new message of the model starts a paragraph. */
  let isNewMessage = false;
  let hasDeltas = false;
  let context = 0;

  const add = (text: string): string => {
    if (!text) return '';
    const separator = isNewMessage && hasAnswer ? '\n\n' : '';
    isNewMessage = false;
    hasAnswer = true;
    return separator + text;
  };

  return {
    read(line) {
      const event = parseLine(line);
      if (!event) return '';
      switch (event.type) {
        case 'stream_event': {
          const inner = object(event.event);
          if (inner.type === 'message_start') {
            isNewMessage = true;
            hasDeltas = false;
            context = claudePrompt(object(object(inner.message).usage));
          }
          const delta = object(inner.delta);
          if (inner.type !== 'content_block_delta' || delta.type !== 'text_delta') return '';
          hasDeltas = true;
          return add(String(delta.text ?? ''));
        }
        case 'assistant': {
          const content = object(event.message).content;
          const text = (Array.isArray(content) ? content : [])
            .map(object)
            .filter((part) => part.type === 'text')
            .map((part) => String(part.text ?? ''))
            .join('');
          if (event.error) {
            this.error = text || String(event.error);
            return '';
          }
          return hasDeltas ? '' : add(text);
        }
        case 'result': {
          const usage = object(event.usage);
          this.usage = tokenUsage(
            claudePrompt(usage),
            count(usage.output_tokens),
            count(usage.cache_read_input_tokens),
            context
          );
          const result = typeof event.result === 'string' ? event.result : '';
          if (event.is_error) {
            const errors = Array.isArray(event.errors) ? event.errors.map(String).join('; ') : '';
            this.error = errors || result || this.error || String(event.subtype ?? 'unknown error');
            return '';
          }
          this.error = undefined;
          return hasAnswer ? '' : add(result);
        }
        default:
          return '';
      }
    },
  };
}

function codexReader(): CliReader {
  let hasAnswer = false;
  return {
    read(line) {
      const event = parseLine(line);
      if (!event) return '';
      const item = object(event.item);
      if (event.type === 'item.completed' && item.type === 'agent_message' && item.text) {
        const separator = hasAnswer ? '\n\n' : '';
        hasAnswer = true;
        return separator + String(item.text);
      }
      // `error` is also a lost connection that comes back, so a turn that completes clears it.
      if (event.type === 'error') this.error = String(event.message ?? 'unknown error');
      if (event.type === 'turn.failed') {
        this.error = String(object(event.error).message ?? this.error ?? 'unknown error');
      }
      if (event.type === 'turn.completed') {
        this.error = undefined;
        const usage = object(event.usage);
        this.usage = tokenUsage(
          count(usage.input_tokens),
          count(usage.output_tokens),
          count(usage.cached_input_tokens)
        );
      }
      return '';
    },
  };
}

/** Gemini writes one JSON object over many lines, with notices before it. */
function geminiReader(): CliReader {
  const lines: string[] = [];
  return {
    read(line) {
      lines.push(line);
      return '';
    },
    finish() {
      const output = lines.join('\n').trim();
      const start = lines.findIndex((line) => line.startsWith('{'));
      const answer = start < 0 ? undefined : parseLine(lines.slice(start).join('\n'));
      if (!answer) return output;
      if (answer.error) this.error = String(object(answer.error).message ?? 'unknown error');
      return String(answer.response ?? '');
    },
  };
}

const READERS: Record<CliChatBinary, () => CliReader> = {
  claude: claudeReader,
  codex: codexReader,
  gemini: geminiReader,
};

export function createCliReader(binary: CliChatBinary): CliReader {
  return READERS[binary]();
}
