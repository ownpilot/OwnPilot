/**
 * CLI Chat Provider Tests
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';
import { existsSync, readFileSync } from 'node:fs';
import { PassThrough } from 'node:stream';

// Mock binary-utils before importing the module
vi.mock('../binary-utils.js', () => ({
  isBinaryInstalled: vi.fn().mockReturnValue(true),
  getBinaryVersion: vi.fn().mockReturnValue('1.0.0'),
  createSanitizedEnv: vi.fn(() => ({ PATH: '/usr/bin' })),
}));

vi.mock('../log.js', () => ({
  getLog: vi.fn().mockReturnValue({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  }),
}));

// Mock child_process — must use importOriginal to avoid breaking keychain.ts
const mockSpawn = vi.fn();
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return {
    ...actual,
    spawn: (...args: unknown[]) => mockSpawn(...args),
  };
});

// Mock @ownpilot/core — only resetServiceRegistrySync is needed in afterEach
vi.mock('@ownpilot/core/services', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@ownpilot/core')>()),
  resetServiceRegistrySync: vi.fn(),
}));

import {
  CliChatProvider,
  detectCliChatProviders,
  isCliChatProvider,
  getCliBinaryFromProviderId,
  getCliChatProviderDefinition,
  createCliChatProvider,
} from './chat-provider.js';
import { isBinaryInstalled } from '../binary-utils.js';
import { platform } from 'node:os';
import { getCliTurn } from './turns.js';

const IS_WIN = platform() === 'win32';

// =============================================================================
// Helpers
// =============================================================================

const codexAnswer = (text: string) =>
  JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text } });
const codexEnd = JSON.stringify({
  type: 'turn.completed',
  usage: { input_tokens: 10, output_tokens: 5 },
});

/** The next program that is started; without output it runs until `exit`. */
function fakeProcess(output?: string[], code = 0, stderr = '') {
  const input: Buffer[] = [];
  const proc = Object.assign(new EventEmitter(), {
    pid: 4242,
    exitCode: null as number | null,
    signalCode: null as string | null,
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    input: () => Buffer.concat(input).toString(),
    exit(exitCode: number | null) {
      proc.exitCode = exitCode;
      proc.stdout.end();
      proc.stderr.end();
      setTimeout(() => proc.emit('close', exitCode), 5);
    },
    kill: vi.fn((signal?: string) => {
      proc.signalCode = signal ?? 'SIGTERM';
      proc.exit(null);
      return true;
    }),
  });
  proc.stdin.on('data', (chunk: Buffer) => input.push(chunk));
  if (output) {
    proc.stdin.on('end', () => {
      if (output.length > 0) proc.stdout.write(output.join('\n') + '\n');
      if (stderr) proc.stderr.write(stderr);
      proc.exit(code);
    });
  }
  mockSpawn.mockReturnValue(proc);
  return proc;
}

/** On Windows the program is ended by another one. */
function endsWithTaskkill(proc: ReturnType<typeof fakeProcess>) {
  mockSpawn.mockImplementation((file: string) => {
    if (file !== 'taskkill') return proc;
    proc.exit(1);
    return new EventEmitter();
  });
}

function commandLine(): string {
  const [file, args] = mockSpawn.mock.calls.at(-1) as [string, string[]];
  return [file, ...args].join(' ');
}

// =============================================================================
// Tests
// =============================================================================

describe('CliChatProvider', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSpawn.mockReset();
    vi.mocked(isBinaryInstalled).mockReturnValue(true);
  });

  describe('constructor', () => {
    it('should create provider with correct type', () => {
      const provider = new CliChatProvider({ binary: 'claude' });
      expect(provider.type).toBe('anthropic');
    });

    it('should map codex to openai type', () => {
      const provider = new CliChatProvider({ binary: 'codex' });
      expect(provider.type).toBe('openai');
    });

    it('should map gemini to google type', () => {
      const provider = new CliChatProvider({ binary: 'gemini' });
      expect(provider.type).toBe('google');
    });
  });

  describe('isReady', () => {
    it('should return true when binary is installed', () => {
      const provider = new CliChatProvider({ binary: 'claude' });
      expect(provider.isReady()).toBe(true);
    });

    it('should return false when binary is not installed', () => {
      vi.mocked(isBinaryInstalled).mockReturnValue(false);
      const provider = new CliChatProvider({ binary: 'claude' });
      expect(provider.isReady()).toBe(false);
    });
  });

  const ask = (content: string) => ({
    messages: [{ role: 'user' as const, content }],
    model: { model: 'cli-default' },
  });

  describe('an answer', () => {
    it('goes to the input of the program, which then ends', async () => {
      const proc = fakeProcess([codexAnswer('Hello'), codexEnd]);
      const provider = new CliChatProvider({ binary: 'codex', cwd: '/ws' });

      const result = await provider.complete({
        messages: [
          { role: 'system', content: 'You are OwnPilot' },
          { role: 'user', content: 'Say "hi" & %PATH% şğı' },
        ],
        model: { model: 'some-model' },
      });

      expect(result).toMatchObject({
        ok: true,
        value: { content: 'Hello', model: 'some-model', usage: { promptTokens: 10 } },
      });
      // Without the end of its input the program waits for ever.
      expect(proc.stdin.writableEnded).toBe(true);
      expect(proc.input()).toContain('You are OwnPilot');
      expect(proc.input()).toContain('Say "hi" & %PATH% şğı');
      expect(commandLine()).not.toContain('PATH');
      expect(mockSpawn.mock.calls[0]![2]).toMatchObject({ cwd: '/ws' });
    });

    it('gives claude the system prompt in a file, which is gone afterwards', async () => {
      let path = '';
      let text = '';
      mockSpawn.mockImplementation(() => {
        path = /--system-prompt-file"? "?([^"]+?\.md)/.exec(commandLine())![1]!;
        text = readFileSync(path, 'utf8');
        return fakeProcess([JSON.stringify({ type: 'result', result: 'Hi', usage: {} })]);
      });
      const provider = new CliChatProvider({ binary: 'claude' });
      const result = await provider.complete({
        messages: [{ role: 'system', content: 'You are OwnPilot' }, ...ask('Hello').messages],
        model: { model: '' },
      });
      expect(result).toMatchObject({ ok: true, value: { content: 'Hi' } });
      expect(text).toBe('You are OwnPilot');
      expect(existsSync(path)).toBe(false);
    });

    it('comes in pieces, also when a letter is cut in two', async () => {
      const proc = fakeProcess();
      const provider = new CliChatProvider({ binary: 'codex' });
      const seen: string[] = [];
      const reading = (async () => {
        for await (const chunk of provider.stream(ask('Hi'))) {
          if (chunk.ok) seen.push(chunk.value.done ? 'done' : chunk.value.content!);
        }
      })();
      const bytes = Buffer.from(codexAnswer('ğ') + '\n');
      const middle = bytes.indexOf(Buffer.from('ğ')) + 1;
      proc.stdout.write(bytes.subarray(0, middle));
      await new Promise((resolve) => setTimeout(resolve, 5));
      proc.stdout.write(bytes.subarray(middle));
      await vi.waitFor(() => expect(seen).toEqual(['ğ']));
      proc.exit(0);
      await reading;
      expect(seen).toEqual(['ğ', 'done']);
    });

    it('says why there is none', async () => {
      const provider = new CliChatProvider({ binary: 'codex' });
      const error = async () => {
        const result = await provider.complete(ask('Hi'));
        return result.ok ? undefined : result.error.message;
      };
      fakeProcess([], 1, 'Error: Not logged in.');
      expect(await error()).toBe('Codex (CLI): Error: Not logged in.');
      fakeProcess([], 3);
      expect(await error()).toBe('Codex (CLI): it ended with code 3');
      fakeProcess([JSON.stringify({ type: 'turn.failed', error: { message: 'usage limit' } })], 1);
      expect(await error()).toBe('Codex (CLI): usage limit');
    });

    it('fails when the program cannot be started', async () => {
      const proc = fakeProcess();
      setTimeout(() => {
        proc.emit('error', new Error('spawn codex ENOENT'));
        proc.stdout.end();
      }, 5);
      const result = await new CliChatProvider({ binary: 'codex' }).complete(ask('Hi'));
      expect(result.ok ? '' : result.error.message).toContain('ENOENT');
    });
  });

  describe('the tools', () => {
    it('come from the gateway, and the program can use them only for this answer', async () => {
      const onBeforeToolCall = vi.fn();
      const proc = fakeProcess();
      const provider = new CliChatProvider({
        binary: 'codex',
        mcp: { url: 'http://127.0.0.1:1/mcp', token: 'secret-token' },
      });
      const answer = provider.complete({ ...ask('Hi'), toolHooks: { onBeforeToolCall } });
      await vi.waitFor(() => expect(mockSpawn).toHaveBeenCalled());

      const { env } = mockSpawn.mock.calls[0]![2] as { env: Record<string, string> };
      expect(env).toMatchObject({
        OWNPILOT_MCP_URL: 'http://127.0.0.1:1/mcp',
        OWNPILOT_MCP_TOKEN: 'secret-token',
      });
      expect(commandLine()).not.toContain('secret-token');
      const turnId = env.OWNPILOT_MCP_TURN!;
      expect(getCliTurn(turnId)?.onBeforeToolCall).toBe(onBeforeToolCall);

      proc.stdout.write(codexAnswer('Done') + '\n');
      proc.exit(0);
      expect(await answer).toMatchObject({ ok: true, value: { content: 'Done' } });
      expect(getCliTurn(turnId)).toBeUndefined();
    });
  });

  describe('cancel', () => {
    it('ends the program and the turn', async () => {
      const proc = fakeProcess();
      if (IS_WIN) endsWithTaskkill(proc);
      const provider = new CliChatProvider({
        binary: 'codex',
        mcp: { url: 'http://127.0.0.1:1/mcp', token: 't' },
      });
      const answer = provider.complete(ask('Hi'));
      await vi.waitFor(() => expect(mockSpawn).toHaveBeenCalled());
      const { env } = mockSpawn.mock.calls[0]![2] as { env: Record<string, string> };

      provider.cancel();

      const result = await answer;
      expect(result.ok ? '' : result.error.message).toContain('cancelled');
      expect(getCliTurn(env.OWNPILOT_MCP_TURN!)).toBeUndefined();
      if (IS_WIN) {
        expect(mockSpawn).toHaveBeenCalledWith(
          'taskkill',
          ['/pid', String(proc.pid), '/T', '/F'],
          expect.anything()
        );
      } else {
        expect(proc.kill).toHaveBeenCalledWith('SIGTERM');
      }
    });

    it('does nothing to the next answer', async () => {
      const provider = new CliChatProvider({ binary: 'codex' });
      provider.cancel();
      fakeProcess([codexAnswer('Hello')]);
      expect(await provider.complete(ask('Hi'))).toMatchObject({ ok: true });
    });

    it('also ends a program that takes too long', async () => {
      const proc = fakeProcess();
      if (IS_WIN) endsWithTaskkill(proc);
      const provider = new CliChatProvider({ binary: 'codex', timeout: 20 });
      const result = await provider.complete(ask('Hi'));
      expect(result.ok ? '' : result.error.message).toContain('no answer after');
    });
  });

  describe('countTokens', () => {
    it('should approximately count tokens', () => {
      const provider = new CliChatProvider({ binary: 'claude' });
      const count = provider.countTokens([
        { role: 'user', content: 'Hello world' }, // 11 chars -> ~3 tokens
      ]);
      expect(count).toBe(3);
    });
  });

  describe('getModels', () => {
    it('should return default model for claude', async () => {
      const provider = new CliChatProvider({ binary: 'claude' });
      const result = await provider.getModels();
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value).toEqual(['cli-default']);
      }
    });

    it('should return default model for codex', async () => {
      const provider = new CliChatProvider({ binary: 'codex' });
      const result = await provider.getModels();
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value).toEqual(['cli-default']);
      }
    });
  });
});

// =============================================================================
// Utility Functions
// =============================================================================

describe('CLI Chat Provider utilities', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('detectCliChatProviders', () => {
    it('should detect installed providers', () => {
      vi.mocked(isBinaryInstalled).mockReturnValue(true);
      const providers = detectCliChatProviders();
      expect(providers).toHaveLength(3);
      expect(providers.map((p) => p.id)).toEqual(['cli-claude', 'cli-codex', 'cli-gemini']);
      expect(providers.every((p) => p.installed)).toBe(true);
    });

    it('should mark uninstalled providers', () => {
      vi.mocked(isBinaryInstalled).mockReturnValue(false);
      const providers = detectCliChatProviders();
      expect(providers.every((p) => !p.installed)).toBe(true);
    });
  });

  describe('isCliChatProvider', () => {
    it('should return true for CLI provider IDs', () => {
      expect(isCliChatProvider('cli-claude')).toBe(true);
      expect(isCliChatProvider('cli-codex')).toBe(true);
      expect(isCliChatProvider('cli-gemini')).toBe(true);
    });

    it('should return false for non-CLI providers', () => {
      expect(isCliChatProvider('openai')).toBe(false);
      expect(isCliChatProvider('anthropic')).toBe(false);
      expect(isCliChatProvider('google')).toBe(false);
    });
  });

  describe('getCliBinaryFromProviderId', () => {
    it('should return correct binary names', () => {
      expect(getCliBinaryFromProviderId('cli-claude')).toBe('claude');
      expect(getCliBinaryFromProviderId('cli-codex')).toBe('codex');
      expect(getCliBinaryFromProviderId('cli-gemini')).toBe('gemini');
    });

    it('should return null for unknown providers', () => {
      expect(getCliBinaryFromProviderId('openai')).toBeNull();
      expect(getCliBinaryFromProviderId('cli-unknown')).toBeNull();
    });
  });

  describe('getCliChatProviderDefinition', () => {
    it('should return definition for valid provider', () => {
      vi.mocked(isBinaryInstalled).mockReturnValue(true);
      const def = getCliChatProviderDefinition('cli-claude');
      expect(def).not.toBeNull();
      expect(def?.binary).toBe('claude');
      expect(def?.displayName).toBe('Claude (CLI)');
      expect(def?.coreProvider).toBe('anthropic');
    });

    it('should return null for invalid provider', () => {
      expect(getCliChatProviderDefinition('invalid')).toBeNull();
    });
  });

  describe('createCliChatProvider', () => {
    it('should create provider instance', () => {
      const provider = createCliChatProvider({ binary: 'claude' });
      expect(provider).toBeInstanceOf(CliChatProvider);
      expect(provider.type).toBe('anthropic');
    });
  });
});

// =============================================================================
// Cleanup — reset singleton state after each test to prevent cross-test pollution
// =============================================================================

afterEach(async () => {
  vi.clearAllMocks();

  const [
    { resetServiceRegistrySync },
    { resetPulseMetricsService },
    { resetEmbeddingQueue },
    { resetEmbeddingService },
    { resetMemoryService },
    { resetGoalService },
    { resetTriggerService },
    { resetCodingAgentService },
    { resetCodingAgentSessionManager },
    { resetBrowserService },
  ] = await Promise.all([
    import('@ownpilot/core'),
    import('../metric/pulse.js'),
    import('../embedding/queue.js'),
    import('../embedding/service.js'),
    import('../memory-service.js'),
    import('../goal-service.js'),
    import('../trigger-service.js'),
    import('../coding-agent/service.js'),
    import('../coding-agent/sessions.js'),
    import('../browser-service.js'),
  ]);

  resetBrowserService();
  resetCodingAgentSessionManager();
  resetCodingAgentService();
  resetTriggerService();
  resetGoalService();
  resetMemoryService();
  resetEmbeddingService();
  resetEmbeddingQueue();
  resetPulseMetricsService();
  resetServiceRegistrySync();
});
