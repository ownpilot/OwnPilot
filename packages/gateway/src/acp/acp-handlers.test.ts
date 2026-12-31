import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Mock fs
vi.mock('node:fs/promises', () => ({
  readFile: vi.fn(),
  writeFile: vi.fn(),
  mkdir: vi.fn(),
}));
// realpathSync is identity unless a test maps a path (simulated symlink/junction).
const realpathMap = vi.hoisted(() => new Map<string, string>());
vi.mock('node:fs', () => {
  const realpath = (p: string) => realpathMap.get(p) ?? p;
  return {
    existsSync: vi.fn(() => true),
    lstatSync: vi.fn(() => ({})),
    realpathSync: Object.assign(vi.fn(realpath), { native: vi.fn(realpath) }),
  };
});

// Mock child_process
const mockChild = {
  pid: 1234,
  stdout: { on: vi.fn() },
  stderr: { on: vi.fn() },
  stdin: { write: vi.fn(), end: vi.fn() },
  on: vi.fn(),
  kill: vi.fn(),
  killed: false,
  // Live process: not yet exited (mirrors ChildProcess before exit).
  exitCode: null as number | null,
  signalCode: null as string | null,
};

vi.mock('node:child_process', () => ({
  spawn: vi.fn(() => mockChild),
}));

// Mock log
vi.mock('../services/log.js', () => ({
  getLog: () => ({
    info: vi.fn(),
    debug: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  }),
}));

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync, lstatSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { createAcpClientHandler } from './acp-handlers.js';
import type { MappedAcpEvent } from './acp-event-mapper.js';

import { resolve } from 'node:path';

// Use a real absolute path so it works on Windows
const CWD = resolve('/home/user/project');

describe('acp-handlers', () => {
  let events: MappedAcpEvent[];
  let textOutputs: string[];
  let handler: ReturnType<typeof createAcpClientHandler>;

  beforeEach(() => {
    vi.clearAllMocks();
    realpathMap.clear();
    vi.mocked(existsSync).mockImplementation(() => true);
    vi.mocked(lstatSync).mockImplementation((() => ({})) as never);
    events = [];
    textOutputs = [];
    handler = createAcpClientHandler({
      ownerSessionId: 'ses-1',
      cwd: CWD,
      onEvent: (e) => events.push(e),
      onTextOutput: (t) => textOutputs.push(t),
    });
  });

  afterEach(() => {
    handler.dispose();
  });

  // ===========================================================================
  // sessionUpdate
  // ===========================================================================
  describe('sessionUpdate', () => {
    it('maps notification and emits events', async () => {
      await handler.sessionUpdate({
        sessionId: 'acp-1',
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'Hello' },
        },
      } as any);

      expect(events).toHaveLength(1);
      expect(events[0].type).toBe('coding-agent:acp:message');
    });

    it('extracts text from message events and calls onTextOutput', async () => {
      await handler.sessionUpdate({
        sessionId: 'acp-1',
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'Hello world' },
        },
      } as any);

      expect(textOutputs).toEqual(['Hello world']);
    });

    it('separates assistant messages by ID while joining chunks of one message across tools', async () => {
      const text = async (value: string, messageId?: string) =>
        handler.sessionUpdate({
          sessionId: 'acp-1',
          update: {
            sessionUpdate: 'agent_message_chunk',
            messageId,
            content: { type: 'text', text: value },
          },
        });
      const tool = async () =>
        handler.sessionUpdate({
          sessionId: 'acp-1',
          update: { sessionUpdate: 'tool_call', toolCallId: 'read', title: 'Read file' },
        });
      await text('Reading', 'progress');
      await tool();
      await text(' now', 'progress');
      await text('Answer', 'final');
      await text('!', 'final');
      expect(
        events
          .filter((e) => e.type === 'coding-agent:acp:message')
          .map((e) => !!e.payload.startsMessage)
      ).toEqual([false, false, true, false]);
      expect(textOutputs.join('')).toBe('Reading now\n\nAnswer!');
    });

    it('keeps progress separate from the reply for agents without message IDs', async () => {
      for (const text of ['Reading', 'Answer']) {
        if (text === 'Answer')
          await handler.sessionUpdate({
            sessionId: 'acp-1',
            update: { sessionUpdate: 'tool_call', toolCallId: 'read', title: 'Read file' },
          });
        await handler.sessionUpdate({
          sessionId: 'acp-1',
          update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } },
        });
      }
      expect(events.at(-1)?.payload.startsMessage).toBe(true);
      expect(textOutputs.join('')).toBe('Reading\n\nAnswer');
      handler.beginTurn();
      await handler.sessionUpdate({
        sessionId: 'acp-1',
        update: {
          sessionUpdate: 'agent_message_chunk',
          messageId: 'other',
          content: { type: 'text', text: 'Next' },
        },
      });
      expect(textOutputs.at(-1)).toBe('Next');
    });

    it('keeps echoed prompts out of assistant output', async () => {
      await handler.sessionUpdate({
        sessionId: 'acp-1',
        update: { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'Echo' } },
      });
      expect(textOutputs).toEqual([]);
    });

    it('does not call onTextOutput for non-text content', async () => {
      await handler.sessionUpdate({
        sessionId: 'acp-1',
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'image', data: 'base64' },
        },
      } as any);

      expect(textOutputs).toEqual([]);
    });
  });

  // ===========================================================================
  // requestPermission
  // ===========================================================================
  describe('requestPermission', () => {
    it('rejects with first reject option when no handler', async () => {
      const result = await handler.requestPermission({
        toolCall: { toolCallId: 'tc-1', title: 'Write file' },
        options: [
          { optionId: 'reject', name: 'Deny', kind: 'reject_once' },
          { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
        ],
      } as any);

      expect(result).toEqual({ outcome: { outcome: 'selected', optionId: 'reject' } });
    });

    it('delegates to onPermissionRequest when provided', async () => {
      const permHandler = createAcpClientHandler({
        ownerSessionId: 'ses-1',
        cwd: CWD,
        onPermissionRequest: async (req) => ({
          outcome: 'selected',
          optionId: req.options[0]?.optionId,
        }),
      });

      const result = await permHandler.requestPermission({
        toolCall: { toolCallId: 'tc-1', title: 'Danger' },
        options: [{ optionId: 'opt-1', name: 'Allow', kind: 'allow_once' }],
      } as any);

      expect(result).toEqual({ outcome: { outcome: 'selected', optionId: 'opt-1' } });
      permHandler.dispose();
    });

    it('handles cancelled permission response', async () => {
      const permHandler = createAcpClientHandler({
        ownerSessionId: 'ses-1',
        cwd: CWD,
        onPermissionRequest: async () => ({ outcome: 'cancelled' }),
      });

      const result = await permHandler.requestPermission({
        toolCall: { toolCallId: 'tc-1', title: 'Danger' },
        options: [{ optionId: 'opt-1', name: 'Allow', kind: 'allow_once' }],
      } as any);

      expect(result).toEqual({ outcome: { outcome: 'cancelled' } });
      permHandler.dispose();
    });

    it('falls back to reject_once when no allow option exists', async () => {
      const result = await handler.requestPermission({
        toolCall: { toolCallId: 'tc-1', title: 'Danger' },
        options: [{ optionId: 'rej-1', name: 'Deny', kind: 'reject_once' }],
      } as any);

      expect(result).toEqual({ outcome: { outcome: 'selected', optionId: 'rej-1' } });
    });

    it('cancels when no handler and no reject option exists', async () => {
      const result = await handler.requestPermission({
        toolCall: { toolCallId: 'tc-1', title: 'Danger' },
        options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }],
      } as any);

      expect(result).toEqual({ outcome: { outcome: 'cancelled' } });
    });
  });

  // ===========================================================================
  // readTextFile
  // ===========================================================================
  describe('readTextFile', () => {
    it('reads a file within cwd', async () => {
      vi.mocked(readFile).mockResolvedValueOnce('file content');
      const filePath = resolve(CWD, 'src/index.ts');
      const result = await handler.readTextFile({ path: filePath } as any);
      expect(result).toEqual({ content: 'file content' });
      expect(readFile).toHaveBeenCalledWith(expect.stringContaining('index.ts'), 'utf8');
    });

    it('resolves relative paths against cwd', async () => {
      vi.mocked(readFile).mockResolvedValueOnce('data');
      const filePath = resolve(CWD, 'src/file.ts');
      await handler.readTextFile({ path: filePath } as any);
      expect(readFile).toHaveBeenCalledWith(expect.stringContaining('file.ts'), 'utf8');
    });

    it('throws for paths outside cwd', async () => {
      // Use a path that is definitely outside CWD on any platform
      const outsidePath = resolve('/', 'etc', 'passwd');
      await expect(handler.readTextFile({ path: outsidePath } as any)).rejects.toThrow(
        /outside allowed directories/
      );
    });

    it('throws for ENOENT', async () => {
      const err = new Error('ENOENT') as NodeJS.ErrnoException;
      err.code = 'ENOENT';
      vi.mocked(readFile).mockRejectedValueOnce(err);
      const filePath = resolve(CWD, 'missing.ts');
      await expect(handler.readTextFile({ path: filePath } as any)).rejects.toThrow();
    });
  });

  // ===========================================================================
  // writeTextFile
  // ===========================================================================
  describe('writeTextFile', () => {
    it('writes a file within cwd', async () => {
      vi.mocked(writeFile).mockResolvedValueOnce(undefined);
      const filePath = resolve(CWD, 'output.ts');
      const result = await handler.writeTextFile({
        path: filePath,
        content: 'new content',
      } as any);
      expect(result).toEqual({});
      expect(writeFile).toHaveBeenCalledWith(
        expect.stringContaining('output.ts'),
        'new content',
        'utf8'
      );
    });

    it('creates parent directory if it does not exist', async () => {
      // new-dir does not exist yet (neither for the path check nor for mkdir).
      const newDir = resolve(CWD, 'new-dir');
      vi.mocked(existsSync).mockImplementation((p) => !String(p).startsWith(newDir));
      vi.mocked(lstatSync).mockImplementation(((p: string) => {
        if (String(p).startsWith(newDir)) throw new Error('ENOENT');
        return {};
      }) as never);
      vi.mocked(mkdir).mockResolvedValueOnce(undefined);
      vi.mocked(writeFile).mockResolvedValueOnce(undefined);

      const filePath = resolve(CWD, 'new-dir/file.ts');
      await handler.writeTextFile({
        path: filePath,
        content: 'data',
      } as any);

      expect(mkdir).toHaveBeenCalledWith(newDir, { recursive: true });
    });

    it('throws for paths outside cwd', async () => {
      const outsidePath = resolve('/', 'tmp', 'evil.ts');
      await expect(
        handler.writeTextFile({ path: outsidePath, content: 'x' } as any)
      ).rejects.toThrow(/outside allowed directories/);
    });

    it('rejects read/write through a link inside cwd that resolves outside it', async () => {
      // CWD/escape is a symlink/junction to a directory outside the cwd: the
      // lexical check passes, the real-path check must not.
      const outsideDir = resolve('/', 'srv', 'secrets');
      realpathMap.set(resolve(CWD, 'escape'), outsideDir);
      realpathMap.set(resolve(CWD, 'escape', 'key.pem'), resolve(outsideDir, 'key.pem'));

      await expect(
        handler.readTextFile({ path: resolve(CWD, 'escape', 'key.pem') } as any)
      ).rejects.toThrow(/outside allowed directories/);
      await expect(
        handler.writeTextFile({ path: resolve(CWD, 'escape', 'key.pem'), content: 'x' } as any)
      ).rejects.toThrow(/outside allowed directories/);
      expect(readFile).not.toHaveBeenCalled();
      expect(writeFile).not.toHaveBeenCalled();
    });

    it('allows a link inside cwd that resolves inside it, using the real path', async () => {
      realpathMap.set(resolve(CWD, 'alias'), resolve(CWD, 'src'));
      realpathMap.set(resolve(CWD, 'alias', 'a.ts'), resolve(CWD, 'src', 'a.ts'));
      vi.mocked(writeFile).mockResolvedValueOnce(undefined);
      await handler.writeTextFile({ path: resolve(CWD, 'alias', 'a.ts'), content: 'ok' } as any);
      expect(writeFile).toHaveBeenCalledWith(resolve(CWD, 'src', 'a.ts'), 'ok', 'utf8');
    });

    it('does not allow sibling directories that share the cwd prefix', async () => {
      const siblingPrefixPath = resolve(`${CWD}-evil`, 'file.ts');
      await expect(
        handler.writeTextFile({ path: siblingPrefixPath, content: 'x' } as any)
      ).rejects.toThrow(/outside allowed directories/);
    });
  });

  // ===========================================================================
  // Terminal operations
  // ===========================================================================
  describe('terminal operations', () => {
    let _exitResolve: (val: any) => void;

    beforeEach(() => {
      // Reset mockChild handlers
      mockChild.on.mockReset();
      mockChild.stdout.on.mockReset();
      mockChild.stderr.on.mockReset();
      mockChild.kill.mockReset();

      // Set up event listeners to capture callbacks
      mockChild.on.mockImplementation((event: string, cb: (...args: any[]) => void) => {
        if (event === 'exit') {
          _exitResolve = (val: any) => cb(val.exitCode, val.signal);
        }
      });
    });

    it('creates a terminal and returns an id', async () => {
      const result = await handler.createTerminal({
        command: 'echo',
        args: ['hello'],
      } as any);
      expect(result.terminalId).toMatch(/^acp-term-/);
      expect(spawn).toHaveBeenCalledWith('echo', ['hello'], expect.any(Object));
    });

    it('uses sanitized handler env and does not spawn through a shell', async () => {
      const envHandler = createAcpClientHandler({
        ownerSessionId: 'ses-1',
        cwd: CWD,
        env: { PATH: '/safe/bin', SAFE_ONLY: '1' },
      });

      await envHandler.createTerminal({
        command: 'node',
        args: ['--version'],
      } as any);

      const options = vi.mocked(spawn).mock.calls.at(-1)?.[2] as Record<string, unknown>;
      expect(options).toMatchObject({
        cwd: CWD,
        env: { PATH: '/safe/bin', SAFE_ONLY: '1' },
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      expect(options).not.toHaveProperty('shell');
      envHandler.dispose();
    });

    it('rejects terminal cwd outside allowed directories', async () => {
      await expect(
        handler.createTerminal({
          command: 'echo',
          args: ['hello'],
          cwd: resolve('/', 'tmp'),
        } as any)
      ).rejects.toThrow(/outside allowed directories/);
    });

    it('gets terminal output', async () => {
      // Create terminal first
      const { terminalId } = await handler.createTerminal({
        command: 'echo',
        args: ['test'],
      } as any);

      // Simulate stdout data
      const stdoutCb = mockChild.stdout.on.mock.calls.find((c: any[]) => c[0] === 'data')?.[1];
      if (stdoutCb) stdoutCb(Buffer.from('output text'));

      const output = await handler.terminalOutput({ terminalId } as any);
      expect(output.output).toContain('output text');
      expect(output.truncated).toBe(false);
    });

    it('throws for unknown terminal id', async () => {
      await expect(handler.terminalOutput({ terminalId: 'nonexistent' } as any)).rejects.toThrow();
    });

    it('kills a terminal', async () => {
      const { terminalId } = await handler.createTerminal({
        command: 'sleep',
        args: ['60'],
      } as any);
      await handler.killTerminal({ terminalId } as any);
      expect(mockChild.kill).toHaveBeenCalledWith('SIGTERM');
    });

    it('escalates to SIGKILL when a killed terminal ignores SIGTERM', async () => {
      vi.useFakeTimers();
      try {
        const { terminalId } = await handler.createTerminal({
          command: 'sleep',
          args: ['60'],
        } as any);
        await handler.killTerminal({ terminalId } as any);
        expect(mockChild.kill).toHaveBeenCalledWith('SIGTERM');
        expect(mockChild.kill).not.toHaveBeenCalledWith('SIGKILL');
        // Process never exited (exitCode/signalCode stay null) → after the
        // grace period the gateway-owned child must be force-killed so it
        // doesn't leak as a zombie.
        await vi.advanceTimersByTimeAsync(5001);
        expect(mockChild.kill).toHaveBeenCalledWith('SIGKILL');
      } finally {
        vi.useRealTimers();
      }
    });

    it('releases a terminal', async () => {
      const { terminalId } = await handler.createTerminal({
        command: 'sleep',
        args: ['60'],
      } as any);
      const result = await handler.releaseTerminal({ terminalId } as any);
      expect(result).toEqual({});

      // After release, getting output should throw
      await expect(handler.terminalOutput({ terminalId } as any)).rejects.toThrow();
    });
  });

  // ===========================================================================
  // dispose
  // ===========================================================================
  describe('dispose', () => {
    it('cleans up all terminals', async () => {
      await handler.createTerminal({ command: 'cmd1' } as any);
      await handler.createTerminal({ command: 'cmd2' } as any);
      handler.dispose();
      // Terminals should be cleaned up (kill called)
      expect(mockChild.kill).toHaveBeenCalled();
    });
  });
});
