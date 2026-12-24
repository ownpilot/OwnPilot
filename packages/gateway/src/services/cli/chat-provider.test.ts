/**
 * CLI Chat Provider Tests
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';

// Mock binary-utils before importing the module
vi.mock('../binary-utils.js', () => ({
  isBinaryInstalled: vi.fn().mockReturnValue(true),
  getBinaryVersion: vi.fn().mockReturnValue('1.0.0'),
  createSanitizedEnv: vi.fn().mockReturnValue({ PATH: '/usr/bin' }),
  MAX_OUTPUT_SIZE: 1_048_576,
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

// IS_WIN override for the cancel/kill tests (null = real platform value).
const platformOverride = vi.hoisted(() => ({ win: null as boolean | null }));
vi.mock('./chat-parsers.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./chat-parsers.js')>();
  return {
    ...actual,
    get IS_WIN() {
      return platformOverride.win ?? actual.IS_WIN;
    },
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
  escapeWindowsArg,
} from './chat-provider.js';
import { isBinaryInstalled } from '../binary-utils.js';
import { platform } from 'node:os';
import { ToolRegistry } from '@ownpilot/core/tools';

const IS_WIN = platform() === 'win32';

// =============================================================================
// Helpers
// =============================================================================

interface MockProcess {
  stdin: { write: ReturnType<typeof vi.fn>; end: ReturnType<typeof vi.fn> };
  stdout: { on: ReturnType<typeof vi.fn> };
  stderr: { on: ReturnType<typeof vi.fn> };
  on: ReturnType<typeof vi.fn>;
  kill: ReturnType<typeof vi.fn>;
  killed: boolean;
}

function createMockProcess(stdout: string, exitCode = 0): MockProcess {
  const handlers: Record<string, (...args: unknown[]) => void> = {};
  const stdoutHandlers: Record<string, (...args: unknown[]) => void> = {};
  const stderrHandlers: Record<string, (...args: unknown[]) => void> = {};

  const proc: MockProcess = {
    stdin: {
      write: vi.fn(),
      end: vi.fn(),
    },
    stdout: {
      on: vi.fn((event: string, handler: (...args: unknown[]) => void) => {
        stdoutHandlers[event] = handler;
      }),
    },
    stderr: {
      on: vi.fn((event: string, handler: (...args: unknown[]) => void) => {
        stderrHandlers[event] = handler;
      }),
    },
    on: vi.fn((event: string, handler: (...args: unknown[]) => void) => {
      handlers[event] = handler;
    }),
    kill: vi.fn(),
    killed: false,
  };

  // Simulate async output
  setTimeout(() => {
    if (stdoutHandlers.data) {
      stdoutHandlers.data(Buffer.from(stdout));
    }
    if (handlers.close) {
      handlers.close(exitCode);
    }
  }, 10);

  return proc;
}

// =============================================================================
// Tests
// =============================================================================

describe('CliChatProvider', () => {
  beforeEach(() => {
    vi.clearAllMocks();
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

  describe('complete', () => {
    it('should spawn claude with correct args', async () => {
      const claudeResponse = JSON.stringify({
        type: 'result',
        result: 'Hello from Claude CLI',
      });
      mockSpawn.mockReturnValue(createMockProcess(claudeResponse));

      const provider = new CliChatProvider({ binary: 'claude' });
      const result = await provider.complete({
        messages: [{ role: 'user', content: 'Hello' }],
        model: { model: 'claude-sonnet-4-6' },
      });

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value.content).toBe('Hello from Claude CLI');
        expect(result.value.model).toBe('claude-sonnet-4-6');
        expect(result.value.finishReason).toBe('stop');
      }

      if (IS_WIN) {
        expect(mockSpawn).toHaveBeenCalledWith(
          expect.stringContaining('"claude"'),
          [],
          expect.objectContaining({ shell: true })
        );
      } else {
        expect(mockSpawn).toHaveBeenCalledWith(
          'claude',
          expect.arrayContaining([
            '-p',
            'Hello',
            '--output-format',
            'json',
            '--dangerously-skip-permissions',
          ]),
          expect.any(Object)
        );
      }
    });

    it('should spawn codex with correct args', async () => {
      const codexResponse = JSON.stringify({
        type: 'message',
        role: 'assistant',
        content: 'Hello from Codex CLI',
      });
      mockSpawn.mockReturnValue(createMockProcess(codexResponse));

      const provider = new CliChatProvider({ binary: 'codex' });
      const result = await provider.complete({
        messages: [{ role: 'user', content: 'Hello' }],
        model: { model: 'o4-mini' },
      });

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value.content).toBe('Hello from Codex CLI');
      }

      if (IS_WIN) {
        expect(mockSpawn).toHaveBeenCalledWith(
          expect.stringContaining('"codex"'),
          [],
          expect.objectContaining({ shell: true })
        );
      } else {
        expect(mockSpawn).toHaveBeenCalledWith(
          'codex',
          expect.arrayContaining(['exec', '--json', '--full-auto']),
          expect.any(Object)
        );
      }
    });

    it('should inject shared workspace guidance into codex prompt', async () => {
      const codexResponse = JSON.stringify({
        type: 'message',
        role: 'assistant',
        content: 'Hello from Codex CLI',
      });
      mockSpawn.mockReturnValue(createMockProcess(codexResponse));

      const provider = new CliChatProvider({
        binary: 'codex',
        cwd: '/home/test/.ownpilot/workspace',
      });
      await provider.complete({
        messages: [{ role: 'user', content: 'Hello' }],
        model: { model: 'o4-mini' },
      });

      if (!IS_WIN) {
        const spawnArgs = mockSpawn.mock.calls[0][1] as string[];
        const promptArg = spawnArgs.at(-1) as string;
        expect(promptArg).toContain('/home/test/.ownpilot/workspace');
        expect(promptArg).toContain('CODEX.md');
        expect(promptArg).toContain('.mcp.json');
      }
    });

    it('should parse codex event stream and return only assistant text', async () => {
      const codexResponse =
        '{"type":"thread.started","thread_id":"thread_123"}{"type":"turn.started"}\n' +
        '{"type":"item.completed","item":{"id":"item_0","type":"agent_message","text":"Hello from Codex event stream"}}\n' +
        '{"type":"turn.completed","usage":{"input_tokens":10,"output_tokens":5}}';
      mockSpawn.mockReturnValue(createMockProcess(codexResponse));

      const provider = new CliChatProvider({ binary: 'codex' });
      const result = await provider.complete({
        messages: [{ role: 'user', content: 'Hello' }],
        model: { model: 'o4-mini' },
      });

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value.content).toBe('Hello from Codex event stream');
      }
    });

    it('should spawn gemini with correct args', async () => {
      const geminiResponse = JSON.stringify({
        response: 'Hello from Gemini CLI',
      });
      mockSpawn.mockReturnValue(createMockProcess(geminiResponse));

      const provider = new CliChatProvider({ binary: 'gemini' });
      const result = await provider.complete({
        messages: [{ role: 'user', content: 'Hello' }],
        model: { model: 'gemini-2.5-flash' },
      });

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value.content).toBe('Hello from Gemini CLI');
      }

      if (IS_WIN) {
        expect(mockSpawn).toHaveBeenCalledWith(
          expect.stringContaining('"gemini"'),
          [],
          expect.objectContaining({ shell: true })
        );
      } else {
        expect(mockSpawn).toHaveBeenCalledWith(
          'gemini',
          expect.arrayContaining(['-p', 'Hello', '--yolo', '--output-format', 'json']),
          expect.any(Object)
        );
      }
    });

    it('should inject shared workspace guidance into gemini prompt', async () => {
      const geminiResponse = JSON.stringify({
        response: 'Hello from Gemini CLI',
      });
      mockSpawn.mockReturnValue(createMockProcess(geminiResponse));

      const provider = new CliChatProvider({
        binary: 'gemini',
        cwd: '/home/test/.ownpilot/workspace',
      });
      await provider.complete({
        messages: [{ role: 'user', content: 'Hello' }],
        model: { model: 'gemini-2.5-flash' },
      });

      if (!IS_WIN) {
        const spawnArgs = mockSpawn.mock.calls[0][1] as string[];
        const promptIdx = spawnArgs.indexOf('-p');
        expect(spawnArgs[promptIdx + 1]).toContain('/home/test/.ownpilot/workspace');
        expect(spawnArgs[promptIdx + 1]).toContain('GEMINI.md');
        expect(spawnArgs[promptIdx + 1]).toContain('AGENTS.md');
      }
    });

    it('should handle non-zero exit code with stderr', async () => {
      const handlers: Record<string, (...args: unknown[]) => void> = {};
      const stderrHandlers: Record<string, (...args: unknown[]) => void> = {};

      const proc = {
        stdout: { on: vi.fn() },
        stderr: {
          on: vi.fn((event: string, handler: (...args: unknown[]) => void) => {
            stderrHandlers[event] = handler;
          }),
        },
        on: vi.fn((event: string, handler: (...args: unknown[]) => void) => {
          handlers[event] = handler;
        }),
        kill: vi.fn(),
        killed: false,
      };

      mockSpawn.mockReturnValue(proc);

      const provider = new CliChatProvider({ binary: 'claude' });
      const promise = provider.complete({
        messages: [{ role: 'user', content: 'Hello' }],
        model: { model: 'claude-sonnet-4-6' },
      });

      // Simulate error
      setTimeout(() => {
        if (stderrHandlers.data) {
          stderrHandlers.data(Buffer.from('Authentication failed'));
        }
        if (handlers.close) {
          handlers.close(1);
        }
      }, 10);

      const result = await promise;
      expect(result.ok).toBe(false);
    });

    it('should convert multi-turn messages to prompt', async () => {
      const claudeResponse = JSON.stringify({
        type: 'result',
        result: 'The weather is sunny',
      });
      mockSpawn.mockReturnValue(createMockProcess(claudeResponse));

      const provider = new CliChatProvider({ binary: 'claude' });
      await provider.complete({
        messages: [
          { role: 'system', content: 'You are a helpful assistant.' },
          { role: 'user', content: 'Hello' },
          { role: 'assistant', content: 'Hi there!' },
          { role: 'user', content: 'What is the weather?' },
        ],
        model: { model: 'claude-sonnet-4-6' },
      });

      // Verify the prompt includes conversation history
      // On Windows, prompt is sent via stdin; on Unix, it's in the -p arg
      let prompt: string;
      if (IS_WIN) {
        const proc = mockSpawn.mock.results[0].value as MockProcess;
        prompt = proc.stdin.write.mock.calls[0]?.[0] as string;
      } else {
        const spawnArgs = mockSpawn.mock.calls[0][1] as string[];
        const promptIdx = spawnArgs.indexOf('-p');
        prompt = spawnArgs[promptIdx + 1] as string;
      }
      // On Windows, system prompt is inlined into stdin prompt to avoid command-line
      // length limits. On Unix, it is passed via --system-prompt.
      if (IS_WIN) {
        expect(prompt).toContain('<system_prompt>');
        expect(prompt).toContain('You are a helpful assistant.');
      } else {
        const allArgs = mockSpawn.mock.calls[0][1] as string[];
        const sysIdx = allArgs.indexOf('--system-prompt');
        expect(sysIdx).toBeGreaterThan(-1);
        expect(allArgs[sysIdx + 1]).toBe('You are a helpful assistant.');
      }
      // Conversation history and current message are in the prompt
      expect(prompt).toContain('conversation_history');
      expect(prompt).toContain('User: Hello');
      expect(prompt).toContain('Assistant: Hi there!');
      expect(prompt).toContain('What is the weather?');
    });

    it('streams ToolBridge progress across rounds for gemini', async () => {
      const registry = new ToolRegistry();
      registry.register(
        {
          name: 'core.list_tasks',
          description: 'List tasks',
          parameters: { type: 'object', properties: { status: { type: 'string' } } },
        },
        async (args) => ({ content: `tasks for ${String(args.status ?? 'all')}` })
      );

      mockSpawn
        .mockReturnValueOnce(
          createMockProcess(
            '{"type":"ownpilot_tool_intent","calls":[{"name":"core.list_tasks","arguments":{"status":"pending"}}]}'
          )
        )
        .mockReturnValueOnce(
          createMockProcess('{"type":"ownpilot_final_response","content":"Pending tasks loaded."}')
        );

      const provider = new CliChatProvider({
        binary: 'gemini',
        toolBridge: {
          tools: registry,
          toolDefinitions: [
            {
              name: 'core.list_tasks',
              description: 'List tasks',
              parameters: { type: 'object', properties: { status: { type: 'string' } } },
            },
          ],
          conversationId: 'conv-1',
          userId: 'default',
          maxRounds: 3,
        },
      });

      const chunks = [] as Array<{
        content?: string;
        toolCalls?: unknown;
        done: boolean;
        metadata?: Record<string, unknown>;
      }>;
      for await (const chunk of provider.stream({
        messages: [{ role: 'user', content: 'List pending tasks' }],
        model: { model: 'gemini-2.5-flash' },
      })) {
        expect(chunk.ok).toBe(true);
        if (chunk.ok) chunks.push(chunk.value);
      }

      expect(chunks.some((c) => c.metadata?.type === 'tool_bridge_status')).toBe(true);
      expect(chunks.some((c) => c.metadata?.type === 'tool_bridge_progress')).toBe(true);
      expect(chunks.some((c) => Array.isArray(c.toolCalls) && c.toolCalls.length === 1)).toBe(true);
      expect(chunks.at(-1)?.content).toBe('Pending tasks loaded.');
      expect(chunks.at(-1)?.done).toBe(true);
    });
  });

  describe('cancel', () => {
    type FakeProc = EventEmitter & {
      stdout: EventEmitter;
      stderr: EventEmitter;
      stdin: { write: () => boolean; end: () => void };
      pid: number;
      killed: boolean;
      exitCode: number | null;
      signalCode: string | null;
      kill: (sig?: string) => boolean;
    };
    const request = { messages: [{ role: 'user' as const, content: 'go' }], model: { model: '' } };

    /** Fake CLI: emits `stdout` and exits, or (stdout undefined) runs until killed. */
    function fakeProc(
      stdout?: string,
      opts: { ignoreSigterm?: boolean; kills?: string[] } = {}
    ): FakeProc {
      const p = new EventEmitter() as FakeProc;
      p.stdout = new EventEmitter();
      p.stderr = new EventEmitter();
      p.stdin = { write: () => true, end: () => undefined };
      p.pid = 4242;
      p.killed = false;
      p.exitCode = null;
      p.signalCode = null;
      const exit = (code: number | null, sig: string | null) => {
        p.exitCode = code;
        p.signalCode = sig;
        p.emit('exit', code, sig);
        p.emit('close', code, sig);
      };
      p.kill = (sig = 'SIGTERM') => {
        opts.kills?.push(sig);
        p.killed = true; // Node sets this once the signal is sent
        if (sig === 'SIGKILL' || !opts.ignoreSigterm) exit(null, sig);
        return true;
      };
      if (stdout !== undefined) {
        queueMicrotask(() => {
          p.stdout.emit('data', Buffer.from(stdout));
          exit(0, null);
        });
      }
      return p;
    }

    const INTENT = '{"type":"ownpilot_tool_intent","calls":[{"name":"t1","arguments":{}}]}';
    const FINAL = '{"type":"ownpilot_final_response","content":"done"}';

    // mockReset, not clearAllMocks: unconsumed mockImplementationOnce entries
    // (a cancelled bridge leaves scripted rounds unused) must not leak.
    beforeEach(() => mockSpawn.mockReset());
    afterEach(() => {
      mockSpawn.mockReset();
      platformOverride.win = null;
      vi.useRealTimers();
    });

    it('stops a ToolBridge loop cancelled mid-tool: no further CLI round or tool call (complete + stream)', async () => {
      for (const mode of ['complete', 'stream'] as const) {
        mockSpawn.mockReset();
        mockSpawn
          .mockImplementationOnce(() => fakeProc(INTENT))
          .mockImplementationOnce(() => fakeProc(INTENT))
          .mockImplementationOnce(() => fakeProc(FINAL));
        const executed: string[] = [];
        const provider: CliChatProvider = new CliChatProvider({
          binary: 'gemini',
          toolBridge: {
            tools: {
              executeToolCall: async (tc: { id: string; name: string }) => {
                executed.push(tc.name);
                provider.cancel(); // user pressed Stop while the tool ran
                return { toolCallId: tc.id, content: 'ok', isError: false };
              },
            } as unknown as ToolRegistry,
            toolDefinitions: [
              { name: 't1', description: 'd', parameters: { type: 'object', properties: {} } },
            ],
            conversationId: 'c',
          },
        });

        let ok = true;
        if (mode === 'complete') {
          ok = (await provider.complete(request)).ok;
        } else {
          for await (const chunk of provider.stream(request)) if (!chunk.ok) ok = false;
        }

        expect(ok).toBe(false);
        expect(mockSpawn).toHaveBeenCalledTimes(1);
        expect(executed).toEqual(['t1']);
      }
    });

    it('skips the rest of a round when cancel() lands during its first tool call (complete + stream)', async () => {
      const INTENT3 =
        '{"type":"ownpilot_tool_intent","calls":[{"name":"t1","arguments":{}},{"name":"t2","arguments":{}},{"name":"t3","arguments":{}}]}';
      for (const mode of ['complete', 'stream'] as const) {
        mockSpawn.mockReset();
        mockSpawn
          .mockImplementationOnce(() => fakeProc(INTENT3))
          .mockImplementationOnce(() => fakeProc(FINAL));
        const executed: string[] = [];
        const provider: CliChatProvider = new CliChatProvider({
          binary: 'gemini',
          toolBridge: {
            tools: {
              executeToolCall: async (tc: { id: string; name: string }) => {
                executed.push(tc.name);
                if (tc.name === 't1') provider.cancel(); // Stop while t1 runs
                return { toolCallId: tc.id, content: 'ok', isError: false };
              },
            } as unknown as ToolRegistry,
            toolDefinitions: ['t1', 't2', 't3'].map((name) => ({
              name,
              description: 'd',
              parameters: { type: 'object' as const, properties: {} },
            })),
            conversationId: 'c',
          },
        });

        let ok = true;
        if (mode === 'complete') {
          ok = (await provider.complete(request)).ok;
        } else {
          for await (const chunk of provider.stream(request)) if (!chunk.ok) ok = false;
        }

        expect(ok).toBe(false);
        expect(executed).toEqual(['t1']);
      }
    });

    it('a cancel() with nothing in flight does not affect the next request', async () => {
      mockSpawn.mockImplementationOnce(() => fakeProc('{"response":"hello"}'));
      const provider = new CliChatProvider({ binary: 'gemini' });
      provider.cancel();
      const result = await provider.complete(request);
      expect(result.ok && result.value.content).toBe('hello');
    });

    it('escalates to SIGKILL 5 s after SIGTERM when the CLI ignores it (POSIX)', async () => {
      platformOverride.win = false;
      vi.useFakeTimers();
      const kills: string[] = [];
      mockSpawn.mockImplementationOnce(() => fakeProc(undefined, { ignoreSigterm: true, kills }));
      const provider = new CliChatProvider({ binary: 'gemini', timeout: 60_000 });
      const done = provider.complete(request);
      await vi.advanceTimersByTimeAsync(0);
      provider.cancel();
      await vi.advanceTimersByTimeAsync(4_999);
      expect(kills).toEqual(['SIGTERM']);
      await vi.advanceTimersByTimeAsync(1);
      expect(kills).toEqual(['SIGTERM', 'SIGKILL']);
      await done;
    });

    it('does not SIGKILL a CLI that exited on SIGTERM (POSIX)', async () => {
      platformOverride.win = false;
      vi.useFakeTimers();
      const kills: string[] = [];
      mockSpawn.mockImplementationOnce(() => fakeProc(undefined, { kills }));
      const provider = new CliChatProvider({ binary: 'gemini', timeout: 60_000 });
      const done = provider.complete(request);
      await vi.advanceTimersByTimeAsync(0);
      provider.cancel();
      await vi.advanceTimersByTimeAsync(6_000);
      await done;
      expect(kills).toEqual(['SIGTERM']);
    });

    it('kills the whole process tree on Windows (cmd.exe wraps the CLI)', async () => {
      platformOverride.win = true;
      const kills: string[] = [];
      const cli = fakeProc(undefined, { kills });
      const taskkill = new EventEmitter();
      mockSpawn.mockImplementation((cmd: string) => {
        if (cmd !== 'taskkill') return cli;
        queueMicrotask(() => {
          cli.kill('SIGKILL'); // taskkill /T /F ends the tree
          taskkill.emit('exit', 0);
        });
        return taskkill;
      });
      const provider = new CliChatProvider({ binary: 'gemini', timeout: 60_000 });
      const done = provider.complete(request);
      await vi.waitFor(() => expect(mockSpawn).toHaveBeenCalledTimes(1));
      provider.cancel();
      await done;
      expect(mockSpawn).toHaveBeenLastCalledWith(
        'taskkill',
        ['/pid', '4242', '/T', '/F'],
        expect.objectContaining({ windowsHide: true })
      );
      expect(kills).toEqual(['SIGKILL']); // only via taskkill, no direct cmd.exe-only kill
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
    { resetHeartbeatService },
    { resetEmbeddingQueue },
    { resetEmbeddingService },
    { resetMemoryService },
    { resetGoalService },
    { resetPlanService },
    { resetTriggerService },
    { resetCodingAgentService },
    { resetCodingAgentSessionManager },
    { resetBrowserService },
  ] = await Promise.all([
    import('@ownpilot/core'),
    import('../metric/pulse.js'),
    import('../heartbeat/service.js'),
    import('../embedding/queue.js'),
    import('../embedding/service.js'),
    import('../memory-service.js'),
    import('../goal-service.js'),
    import('../plan-service.js'),
    import('../trigger-service.js'),
    import('../coding-agent/service.js'),
    import('../coding-agent/sessions.js'),
    import('../browser-service.js'),
  ]);

  resetBrowserService();
  resetCodingAgentSessionManager();
  resetCodingAgentService();
  resetTriggerService();
  resetPlanService();
  resetGoalService();
  resetMemoryService();
  resetEmbeddingService();
  resetEmbeddingQueue();
  resetHeartbeatService();
  resetPulseMetricsService();
  resetServiceRegistrySync();
});

describe('escapeWindowsArg', () => {
  it('wraps a plain argument in quotes', () => {
    expect(escapeWindowsArg('plain')).toBe('"plain"');
  });

  it('escapes an embedded double quote so it cannot break out', () => {
    // Without escaping, `a"b` would close the wrapping quote mid-argument.
    expect(escapeWindowsArg('a"b')).toBe('"a\\"b"');
  });

  it('neutralizes cmd.exe metacharacters with a caret', () => {
    expect(escapeWindowsArg('a&b')).toBe('"a^&b"');
    expect(escapeWindowsArg('a|b')).toBe('"a^|b"');
  });

  it('neutralizes a command-injection attempt', () => {
    const escaped = escapeWindowsArg('x" & whoami & "y');
    // The embedded quotes are escaped (\") and the & are caret-escaped, so the
    // payload stays a single literal argument instead of three commands.
    expect(escaped).toContain('\\"');
    expect(escaped).toContain('^&');
    expect(escaped).not.toMatch(/(^|[^^])&/); // no un-escaped &
  });
});
