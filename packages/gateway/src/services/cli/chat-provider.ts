/**
 * CLI Chat Provider
 *
 * Chats through an installed command-line program (Claude Code, Codex, Gemini), so that the owner
 * can use a subscription instead of an API key.
 *
 * Each answer starts the program once. It reads the whole conversation from its standard input,
 * calls the tools of OwnPilot over MCP as often as it needs, and ends. Every tool call goes back
 * through the checks of the turn that started it (`turns.ts`).
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import type { IProvider, ProviderHealthResult } from '@ownpilot/core/agent';
import type {
  CompletionRequest,
  CompletionResponse,
  StreamChunk,
  Message,
} from '@ownpilot/core/agent';
import type { AIProvider } from '@ownpilot/core/costs';
import { getErrorMessage } from '@ownpilot/core/services';
import type { Result } from '@ownpilot/core/types';
import { ok, err } from '@ownpilot/core/types';
import { InternalError } from '@ownpilot/core/types';
import { createSanitizedEnv, isBinaryInstalled } from '../binary-utils.js';
import { getLog } from '../log.js';
import { resolveCommand } from '../../utils/resolve-command.js';
import {
  type CliChatBinary,
  buildCliArgs,
  cliModel,
  createCliReader,
  inlineSystemPrompt,
  MCP_ENV,
  messagesToPrompt,
} from './chat-parsers.js';
import { startCliTurn } from './turns.js';

const log = getLog('CliChatProvider');

const IS_WIN = process.platform === 'win32';

/** Long enough for several tools, and for the owner to answer when one needs a yes. */
const DEFAULT_TIMEOUT_MS = 10 * 60_000;
/** The end of what the program wrote to stderr is enough to say why it failed. */
const MAX_STDERR = 2000;

// =============================================================================
// Types
// =============================================================================

export type { CliChatBinary } from './chat-parsers.js';

/** Grace period between SIGTERM and SIGKILL when stopping a CLI (POSIX). */
const KILL_GRACE_MS = 5000;

/**
 * Stop a CLI process on cancel / timeout.
 *
 * - Windows: the CLI is spawned through cmd.exe, so
 *   `proc.kill()` only terminates cmd.exe and leaves the CLI itself running
 *   (still holding the stdout pipe, so the stream/completion never ends).
 *   Kill the whole process tree instead.
 * - POSIX: SIGTERM, then SIGKILL if still alive after the grace period.
 *   `proc.killed` turns true as soon as SIGTERM is *sent*, so liveness is
 *   judged by exitCode/signalCode.
 */
function stopCliProcess(proc: ChildProcess): void {
  const alive = () => proc.exitCode === null && proc.signalCode === null;
  if (!alive()) return;
  const killDirect = (signal?: NodeJS.Signals) => {
    try {
      proc.kill(signal);
    } catch {
      // already gone
    }
  };

  if (IS_WIN && proc.pid !== undefined) {
    try {
      const killer = spawn('taskkill', ['/pid', String(proc.pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore',
      });
      killer.on('error', () => killDirect());
      killer.on('exit', (code) => {
        if (code !== 0 && alive()) killDirect();
      });
    } catch {
      killDirect();
    }
    return;
  }

  killDirect('SIGTERM');
  // unref so this fallback timer doesn't hold the event loop after SIGTERM
  // successfully exits the process.
  setTimeout(() => {
    if (alive()) killDirect('SIGKILL');
  }, KILL_GRACE_MS).unref?.();
}

interface CliChatProviderConfig {
  /** CLI binary name */
  binary: CliChatBinary;
  /** Model to use; without it the program takes its own */
  model?: string;
  /** Path to custom CLI settings.json file (e.g. ~/.claude/kimi.json) */
  settingsFile?: string;
  /** API key (optional — CLIs support login-based auth) */
  apiKey?: string;
  /** Milliseconds that one answer may take */
  timeout?: number;
  /** The tools of OwnPilot; without them the program can only talk. */
  mcp?: { url: string; token: string };
  /** Working directory of the program: the workspace of OwnPilot */
  cwd?: string;
}

/** CLI provider definition with metadata */
interface CliChatProviderDefinition {
  id: string;
  binary: CliChatBinary;
  displayName: string;
  description: string;
  /** Provider type for core system mapping */
  coreProvider: AIProvider;
  /** Default models available via CLI */
  models: string[];
  /** Default model */
  defaultModel: string;
  /** Whether the CLI binary is installed */
  installed: boolean;
  /** Whether the CLI is authenticated (has valid session) */
  authenticated: boolean;
}

// =============================================================================
// CLI Definitions
// =============================================================================

const CLI_DEFINITIONS: Record<
  CliChatBinary,
  Omit<CliChatProviderDefinition, 'installed' | 'authenticated'>
> = {
  claude: {
    id: 'cli-claude',
    binary: 'claude',
    displayName: 'Claude (CLI)',
    description:
      'Use Claude via the Claude Code CLI. Requires Claude Max/Pro subscription or API key.',
    coreProvider: 'anthropic',
    models: ['cli-default'],
    defaultModel: '',
  },
  codex: {
    id: 'cli-codex',
    binary: 'codex',
    displayName: 'Codex (CLI)',
    description:
      'Use OpenAI models via the Codex CLI. Requires ChatGPT Pro/Plus subscription or API key.',
    coreProvider: 'openai',
    models: ['cli-default'],
    defaultModel: '',
  },
  gemini: {
    id: 'cli-gemini',
    binary: 'gemini',
    displayName: 'Gemini (CLI)',
    description: 'Use Gemini models via the Gemini CLI. Requires Google account login or API key.',
    coreProvider: 'google',
    models: ['cli-default'],
    defaultModel: '',
  },
};

// =============================================================================
// Provider Implementation
// =============================================================================

export class CliChatProvider implements IProvider {
  readonly type: AIProvider;
  private readonly config: CliChatProviderConfig;
  private readonly definition: (typeof CLI_DEFINITIONS)[CliChatBinary];
  /** Of the answer that runs now; aborted by `cancel()`. */
  private running: AbortController | null = null;

  constructor(config: CliChatProviderConfig) {
    this.config = config;
    this.definition = CLI_DEFINITIONS[config.binary];
    this.type = this.definition.coreProvider;
  }

  isReady(): boolean {
    return isBinaryInstalled(this.config.binary);
  }

  async healthCheck(): Promise<Result<ProviderHealthResult, InternalError>> {
    const installed = this.isReady();
    return ok({
      providerId: this.type,
      status: installed ? 'ok' : 'unavailable',
      ...(installed
        ? { latencyMs: 0 }
        : { error: `CLI binary '${this.config.binary}' not installed` }),
      checkedAt: new Date(),
    });
  }

  /** Nothing to record: the program does its own accounting. */
  async recordMetric(): Promise<void> {}

  async complete(request: CompletionRequest): Promise<Result<CompletionResponse, InternalError>> {
    let content = '';
    let usage: CompletionResponse['usage'];
    for await (const chunk of this.stream(request)) {
      if (!chunk.ok) return chunk;
      content += chunk.value.content ?? '';
      usage = chunk.value.usage ?? usage;
    }
    return ok({
      id: `cli-${this.config.binary}-${Date.now()}`,
      content,
      finishReason: 'stop',
      model: this.modelOf(request) ?? `cli-${this.config.binary}`,
      createdAt: new Date(),
      usage,
    });
  }

  async *stream(
    request: CompletionRequest
  ): AsyncGenerator<Result<StreamChunk, InternalError>, void, unknown> {
    const { binary } = this.config;
    const id = `cli-${binary}-${Date.now()}`;
    const reader = createCliReader(binary);
    const abort = new AbortController();
    this.running = abort;
    const turn = startCliTurn(request.toolHooks);
    let files: string | undefined;

    try {
      const { prompt, systemPrompt } = messagesToPrompt(request.messages);
      let systemPromptFile: string | undefined;
      if (binary === 'claude' && systemPrompt) {
        // Too long for a command line on Windows, and it may hold what we know about the owner.
        files = await mkdtemp(join(tmpdir(), 'ownpilot-'));
        systemPromptFile = join(files, 'system-prompt.md');
        await writeFile(systemPromptFile, systemPrompt, { mode: 0o600 });
      }
      const output = this.run(
        buildCliArgs(binary, {
          model: this.modelOf(request),
          mcpUrl: this.config.mcp?.url,
          systemPromptFile,
          settingsFile: this.config.settingsFile,
        }),
        binary === 'claude' ? prompt : inlineSystemPrompt(prompt, systemPrompt),
        turn.id,
        abort.signal
      );

      let hasAnswer = false;
      let exit: CliExit | undefined;
      for await (const line of output) {
        if (typeof line !== 'string') {
          exit = line;
          continue;
        }
        const content = reader.read(line);
        if (!content) continue;
        hasAnswer = true;
        yield ok({ id, content, done: false });
      }
      const rest = reader.finish?.();
      if (rest) {
        hasAnswer = true;
        yield ok({ id, content: rest, done: false });
      }

      // An answer that is already there counts, also when the program ends badly after it.
      const failure =
        exit?.failure ??
        reader.error ??
        (exit?.code !== 0 && !hasAnswer
          ? exit?.stderr || `it ended with code ${exit?.code ?? 'unknown'}`
          : undefined);
      if (failure) throw new Error(failure);

      yield ok({ id, done: true, finishReason: 'stop', usage: reader.usage });
    } catch (error) {
      const message = `${this.definition.displayName}: ${getErrorMessage(error)}`;
      log.error(message);
      yield err(new InternalError(message));
    } finally {
      // The reader of this stream may have left before the end.
      abort.abort();
      turn.end();
      if (this.running === abort) this.running = null;
      if (files) await rm(files, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  countTokens(messages: readonly Message[]): number {
    let totalChars = 0;
    for (const msg of messages) {
      if (typeof msg.content === 'string') {
        totalChars += msg.content.length;
      } else {
        for (const part of msg.content) {
          if (part.type === 'text') totalChars += part.text.length;
        }
      }
    }
    return Math.ceil(totalChars / 4);
  }

  async getModels(): Promise<Result<string[], InternalError>> {
    return ok([...this.definition.models]);
  }

  /** Ends the program; it may not call a tool after that. */
  cancel(): void {
    this.running?.abort();
  }

  private modelOf(request: CompletionRequest): string | undefined {
    return cliModel(request.model.model) ?? cliModel(this.config.model);
  }

  /** Runs the program: gives each line of its output, and last how it ended. */
  private async *run(
    args: string[],
    input: string,
    turnId: string,
    signal: AbortSignal
  ): AsyncGenerator<string | CliExit, void, unknown> {
    if (signal.aborted) throw new Error('the request was cancelled');
    const { binary, mcp, apiKey, cwd, timeout = DEFAULT_TIMEOUT_MS } = this.config;
    const env = createSanitizedEnv(AGENT_OF[binary], apiKey);
    if (mcp) {
      env[MCP_ENV.url] = mcp.url;
      env[MCP_ENV.token] = mcp.token;
      env[MCP_ENV.turn] = turnId;
    }
    // Gemini ignores the settings of a folder that the owner has not trusted by hand.
    if (binary === 'gemini') env.GEMINI_CLI_TRUST_WORKSPACE = 'true';

    const options = {
      env,
      // Not the folder of the gateway, which has instructions for coding agents.
      cwd: cwd ?? tmpdir(),
      stdio: ['pipe', 'pipe', 'pipe'] as ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      // `resolveCommand` has quoted them.
      windowsVerbatimArguments: IS_WIN,
    };
    const command = resolveCommand(binary, args);
    const proc = spawn(command.file, command.args, options);

    let failure: string | undefined;
    const stop = (reason: string) => {
      failure ??= reason;
      stopCliProcess(proc);
    };
    const onAbort = () => stop('the request was cancelled');
    signal.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(
      () => stop(`no answer after ${Math.round(timeout / 1000)} seconds`),
      timeout
    );

    let stderr = '';
    proc.stderr.setEncoding('utf8').on('data', (text: string) => {
      stderr = (stderr + text).slice(-MAX_STDERR);
    });
    const ended = new Promise<number | null>((resolve) => {
      proc.on('error', (error) => {
        failure ??= error.message;
        resolve(null);
      });
      proc.on('close', resolve);
    });

    // A program that ends early closes its input; why it ended is what counts.
    proc.stdin.on('error', () => undefined);
    // Without the end of the input Codex and Claude wait for more.
    proc.stdin.end(input);

    try {
      yield* createInterface({ input: proc.stdout.setEncoding('utf8'), crlfDelay: Infinity });
      const code = await ended;
      yield { code, stderr: stderr.trim(), failure };
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      stopCliProcess(proc);
    }
  }
}

interface CliExit {
  code: number | null;
  stderr: string;
  /** Why the gateway ended the program, or could not start it */
  failure?: string;
}

/** The names of the programs in `createSanitizedEnv` */
const AGENT_OF: Record<CliChatBinary, string> = {
  claude: 'claude-code',
  codex: 'codex',
  gemini: 'gemini-cli',
};

// =============================================================================
// Discovery & Factory
// =============================================================================

/**
 * Detect which CLI chat providers are installed and available.
 */
export function detectCliChatProviders(): CliChatProviderDefinition[] {
  const results: CliChatProviderDefinition[] = [];

  for (const [binary, def] of Object.entries(CLI_DEFINITIONS)) {
    const installed = isBinaryInstalled(binary);
    results.push({
      ...def,
      installed,
      // Auth check is expensive (spawns CLI) — we optimistically assume authenticated
      // if installed. The actual auth check happens on first use.
      authenticated: installed,
    });
  }

  return results;
}

/**
 * Create a CliChatProvider instance for a specific CLI binary.
 */
export function createCliChatProvider(config: CliChatProviderConfig): CliChatProvider {
  return new CliChatProvider(config);
}

/**
 * Check if a provider ID is a CLI chat provider.
 */
export function isCliChatProvider(providerId: string): boolean {
  return providerId.startsWith('cli-');
}

/**
 * Get the CLI binary for a CLI chat provider ID.
 */
export function getCliBinaryFromProviderId(providerId: string): CliChatBinary | null {
  const binaryMap: Record<string, CliChatBinary> = {
    'cli-claude': 'claude',
    'cli-codex': 'codex',
    'cli-gemini': 'gemini',
  };
  return binaryMap[providerId] ?? null;
}

/**
 * Get provider definition by ID.
 */
export function getCliChatProviderDefinition(providerId: string): CliChatProviderDefinition | null {
  const binary = getCliBinaryFromProviderId(providerId);
  if (!binary) return null;
  const def = CLI_DEFINITIONS[binary];
  return {
    ...def,
    installed: isBinaryInstalled(binary),
    authenticated: isBinaryInstalled(binary),
  };
}
