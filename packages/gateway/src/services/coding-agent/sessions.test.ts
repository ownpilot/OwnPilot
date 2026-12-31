/**
 * Tests for CodingAgentSessionManager
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Mock PTY/spawn functions
const mockSpawnStreamingPty = vi.fn();
const mockSpawnStreamingProcess = vi.fn();
vi.mock('./pty.js', () => ({
  spawnStreamingPty: (...args: unknown[]) => mockSpawnStreamingPty(...args),
  spawnStreamingProcess: (...args: unknown[]) => mockSpawnStreamingProcess(...args),
}));

// Mock WS session manager
const mockWsSend = vi.fn();
const mockWsBroadcast = vi.fn();
vi.mock('../../ws/session.js', () => ({
  sessionManager: {
    send: (...args: unknown[]) => mockWsSend(...args),
    broadcast: (...args: unknown[]) => mockWsBroadcast(...args),
  },
}));

// Mock log
vi.mock('../log.js', () => ({
  getLog: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  }),
}));

// Mock the ACP client. The constructor captures the options (so tests can fire
// onStateChange), prompt() resolves to a controllable result, and close()
// synchronously emits 'closed' — exactly as the real AcpClient.setState does.
const acpHooks = vi.hoisted(() => ({
  options: null as
    | null
    | (Pick<import('../../acp/types.js').AcpClientOptions, 'onPermissionRequest' | 'onUpdate'> & {
        onStateChange?: (s: string) => void;
      }),
  model: vi.fn(),
  configure: vi.fn(),
  promptResult: null as unknown,
  close: vi.fn(),
  cancel: vi.fn(),
}));
vi.mock('../../acp/acp-client.js', () => ({
  AcpClient: class {
    pid = 4242;
    currentSession = null;
    constructor(options: { onStateChange?: (s: string) => void }) {
      acpHooks.options = options;
    }
    async connect() {}
    async createSession() {}
    getSelection(field: string) {
      return acpHooks.model(field);
    }
    configure = acpHooks.configure;
    async prompt() {
      if (!acpHooks.promptResult) {
        for (const text of ['do', 'ne'])
          acpHooks.options?.onUpdate?.('coding-agent:acp:message', {
            role: 'assistant',
            content: { type: 'text', text },
          });
      }
      return (
        acpHooks.promptResult ?? {
          toolCalls: [],
          plan: null,
          output: 'done',
          stopReason: 'end_turn',
        }
      );
    }
    async cancel() {
      acpHooks.cancel();
    }
    async close() {
      acpHooks.close();
      acpHooks.options?.onStateChange?.('closed');
    }
  },
}));

// Mock the results repo so persistResult never touches a real DB.
const repoHooks = vi.hoisted(() => ({ save: vi.fn() }));
vi.mock('../../db/repositories/coding-agent/results.js', () => ({
  codingAgentResultsRepo: { save: (...args: unknown[]) => repoHooks.save(...args) },
}));

// =============================================================================
// Helpers
// =============================================================================

function createMockPtyHandle() {
  return {
    pid: 12345,
    write: vi.fn(),
    resize: vi.fn(),
    kill: vi.fn(),
    dispose: vi.fn(),
  };
}

function defaultInput() {
  return {
    provider: 'codex' as const,
    prompt: 'Fix the bug',
    cwd: '/tmp/test',
    mode: 'auto' as const,
  };
}

const USER_A = 'user-a';
const USER_B = 'user-b';

// =============================================================================
// Tests
// =============================================================================

describe('CodingAgentSessionManager', () => {
  let CodingAgentSessionManager: typeof import('./sessions.js').CodingAgentSessionManager;
  let manager: InstanceType<typeof CodingAgentSessionManager>;

  beforeEach(async () => {
    vi.clearAllMocks();
    vi.resetModules();

    // Default: PTY not available, falls back to process spawn
    mockSpawnStreamingPty.mockRejectedValue(new Error('node-pty not available'));

    const mod = await import('./sessions.js');
    CodingAgentSessionManager = mod.CodingAgentSessionManager;
    manager = new CodingAgentSessionManager();
  });

  afterEach(() => {
    manager.stop();
  });

  // ===========================================================================
  // createSession
  // ===========================================================================

  describe('createSession', () => {
    it('spawns PTY and returns session info', async () => {
      const ptyHandle = createMockPtyHandle();
      mockSpawnStreamingProcess.mockReturnValue(ptyHandle);

      const session = await manager.createSession(
        defaultInput(),
        USER_A,
        { PATH: '/usr/bin' },
        'codex',
        ['exec', '--full-auto', 'Fix the bug']
      );

      expect(session.id).toBeTruthy();
      expect(session.provider).toBe('codex');
      expect(session.state).toBe('running');
      expect(session.mode).toBe('auto');
      expect(session.prompt).toBe('Fix the bug');
      expect(session.userId).toBe(USER_A);
      expect(session.displayName).toContain('Codex');

      expect(mockSpawnStreamingProcess).toHaveBeenCalledWith(
        'codex',
        ['exec', '--full-auto', 'Fix the bug'],
        expect.objectContaining({ cwd: '/tmp/test' }),
        expect.objectContaining({
          onData: expect.any(Function),
          onExit: expect.any(Function),
          onError: expect.any(Function),
        })
      );
    });

    it('enforces max 3 sessions per user', async () => {
      const ptyHandle = createMockPtyHandle();
      mockSpawnStreamingProcess.mockReturnValue(ptyHandle);

      // Create 3 sessions
      await manager.createSession(defaultInput(), USER_A, {}, 'codex', []);
      await manager.createSession(defaultInput(), USER_A, {}, 'codex', []);
      await manager.createSession(defaultInput(), USER_A, {}, 'codex', []);

      // Fourth should fail
      await expect(manager.createSession(defaultInput(), USER_A, {}, 'codex', [])).rejects.toThrow(
        'Maximum 3 concurrent sessions allowed'
      );
    });

    it('allows different users to each have 3 sessions', async () => {
      const ptyHandle = createMockPtyHandle();
      mockSpawnStreamingProcess.mockReturnValue(ptyHandle);

      // User A creates 3
      await manager.createSession(defaultInput(), USER_A, {}, 'codex', []);
      await manager.createSession(defaultInput(), USER_A, {}, 'codex', []);
      await manager.createSession(defaultInput(), USER_A, {}, 'codex', []);

      // User B can still create sessions
      const session = await manager.createSession(defaultInput(), USER_B, {}, 'codex', []);
      expect(session.userId).toBe(USER_B);
    });

    it('cleans up on spawn failure', async () => {
      mockSpawnStreamingProcess.mockImplementation(() => {
        throw new Error('spawn failed');
      });

      await expect(manager.createSession(defaultInput(), USER_A, {}, 'codex', [])).rejects.toThrow(
        'spawn failed'
      );

      // Session should not remain
      expect(manager.listSessions(USER_A)).toHaveLength(0);
    });
  });

  // ===========================================================================
  // getSession / listSessions
  // ===========================================================================

  describe('getSession / listSessions', () => {
    it('returns session for correct user', async () => {
      const ptyHandle = createMockPtyHandle();
      mockSpawnStreamingProcess.mockReturnValue(ptyHandle);

      const session = await manager.createSession(defaultInput(), USER_A, {}, 'codex', []);
      expect(manager.getSession(session.id, USER_A)).toBeDefined();
    });

    it('returns undefined for wrong user', async () => {
      const ptyHandle = createMockPtyHandle();
      mockSpawnStreamingProcess.mockReturnValue(ptyHandle);

      const session = await manager.createSession(defaultInput(), USER_A, {}, 'codex', []);
      expect(manager.getSession(session.id, USER_B)).toBeUndefined();
    });

    it('lists all sessions for a user', async () => {
      const ptyHandle = createMockPtyHandle();
      mockSpawnStreamingProcess.mockReturnValue(ptyHandle);

      await manager.createSession(defaultInput(), USER_A, {}, 'codex', []);
      await manager.createSession(defaultInput(), USER_A, {}, 'codex', []);

      expect(manager.listSessions(USER_A)).toHaveLength(2);
      expect(manager.listSessions(USER_B)).toHaveLength(0);
    });
  });

  // ===========================================================================
  // writeToSession / resizeSession
  // ===========================================================================

  describe('writeToSession / resizeSession', () => {
    it('delegates write to PtyHandle', async () => {
      const ptyHandle = createMockPtyHandle();
      mockSpawnStreamingProcess.mockReturnValue(ptyHandle);

      const session = await manager.createSession(defaultInput(), USER_A, {}, 'codex', []);
      const ok = manager.writeToSession(session.id, USER_A, 'hello');
      expect(ok).toBe(true);
      expect(ptyHandle.write).toHaveBeenCalledWith('hello');
    });

    it('rejects write from wrong user', async () => {
      const ptyHandle = createMockPtyHandle();
      mockSpawnStreamingProcess.mockReturnValue(ptyHandle);

      const session = await manager.createSession(defaultInput(), USER_A, {}, 'codex', []);
      expect(manager.writeToSession(session.id, USER_B, 'hello')).toBe(false);
    });

    it('delegates resize to PtyHandle', async () => {
      const ptyHandle = createMockPtyHandle();
      mockSpawnStreamingProcess.mockReturnValue(ptyHandle);

      const session = await manager.createSession(defaultInput(), USER_A, {}, 'codex', []);
      const ok = manager.resizeSession(session.id, USER_A, 80, 24);
      expect(ok).toBe(true);
      expect(ptyHandle.resize).toHaveBeenCalledWith(80, 24);
    });
  });

  // ===========================================================================
  // terminateSession
  // ===========================================================================

  describe('terminateSession', () => {
    it('kills PTY and updates state', async () => {
      const ptyHandle = createMockPtyHandle();
      mockSpawnStreamingProcess.mockReturnValue(ptyHandle);

      const session = await manager.createSession(defaultInput(), USER_A, {}, 'codex', []);
      const ok = manager.terminateSession(session.id, USER_A);
      expect(ok).toBe(true);
      expect(ptyHandle.kill).toHaveBeenCalledWith('SIGTERM');
      expect(ptyHandle.dispose).toHaveBeenCalled();

      const updated = manager.getSession(session.id, USER_A);
      expect(updated?.state).toBe('terminated');
    });

    it('returns false for wrong user', async () => {
      const ptyHandle = createMockPtyHandle();
      mockSpawnStreamingProcess.mockReturnValue(ptyHandle);

      const session = await manager.createSession(defaultInput(), USER_A, {}, 'codex', []);
      expect(manager.terminateSession(session.id, USER_B)).toBe(false);
    });

    it('resolves a pending waitForCompletion immediately (no timeout wait)', async () => {
      const ptyHandle = createMockPtyHandle();
      mockSpawnStreamingProcess.mockReturnValue(ptyHandle);

      const session = await manager.createSession(defaultInput(), USER_A, {}, 'codex', []);

      // Start waiting BEFORE terminating — the PTY is disposed on terminate so
      // onExit never fires; only fireCompletionCallbacks can unblock this.
      const waiter = manager.waitForCompletion(session.id, USER_A, 1_800_000);
      manager.terminateSession(session.id, USER_A);

      const completed = await waiter;
      expect(completed.state).toBe('terminated');
    });

    it('allows new session after termination', async () => {
      const ptyHandle = createMockPtyHandle();
      mockSpawnStreamingProcess.mockReturnValue(ptyHandle);

      // Fill up 3 sessions
      const s1 = await manager.createSession(defaultInput(), USER_A, {}, 'codex', []);
      await manager.createSession(defaultInput(), USER_A, {}, 'codex', []);
      await manager.createSession(defaultInput(), USER_A, {}, 'codex', []);

      // Terminate one
      manager.terminateSession(s1.id, USER_A);

      // Should be able to create another
      const s4 = await manager.createSession(defaultInput(), USER_A, {}, 'codex', []);
      expect(s4.state).toBe('running');
    });
  });

  // ===========================================================================
  // PTY callbacks
  // ===========================================================================

  describe('PTY callbacks', () => {
    it('onData sends targeted WS event to subscribers', async () => {
      const ptyHandle = createMockPtyHandle();
      mockSpawnStreamingProcess.mockReturnValue(ptyHandle);

      const session = await manager.createSession(defaultInput(), USER_A, {}, 'codex', []);

      // Subscribe a WS session
      manager.subscribe(session.id, 'ws-1', USER_A);
      mockWsSend.mockClear();

      // Trigger onData callback
      const callbacks = mockSpawnStreamingProcess.mock.calls[0][3];
      callbacks.onData('test output');

      expect(mockWsSend).toHaveBeenCalledWith('ws-1', 'coding-agent:session:output', {
        sessionId: session.id,
        data: 'test output',
      });
    });

    it('onExit updates state and broadcasts', async () => {
      const ptyHandle = createMockPtyHandle();
      mockSpawnStreamingProcess.mockReturnValue(ptyHandle);

      const session = await manager.createSession(defaultInput(), USER_A, {}, 'codex', []);
      manager.subscribe(session.id, 'ws-1', USER_A);
      mockWsSend.mockClear();

      // Trigger onExit callback
      const callbacks = mockSpawnStreamingProcess.mock.calls[0][3];
      callbacks.onExit(0);

      const updated = manager.getSession(session.id, USER_A);
      expect(updated?.state).toBe('completed');
      expect(updated?.exitCode).toBe(0);

      // Should have sent exit + state events
      expect(mockWsSend).toHaveBeenCalledWith(
        'ws-1',
        'coding-agent:session:exit',
        expect.objectContaining({ sessionId: session.id, exitCode: 0 })
      );
      expect(mockWsSend).toHaveBeenCalledWith('ws-1', 'coding-agent:session:state', {
        sessionId: session.id,
        state: 'completed',
      });
    });

    it('onExit with non-zero code sets failed state', async () => {
      const ptyHandle = createMockPtyHandle();
      mockSpawnStreamingProcess.mockReturnValue(ptyHandle);

      const session = await manager.createSession(defaultInput(), USER_A, {}, 'codex', []);
      const callbacks = mockSpawnStreamingProcess.mock.calls[0][3];
      callbacks.onExit(1);

      const updated = manager.getSession(session.id, USER_A);
      expect(updated?.state).toBe('failed');
    });

    it('onError updates state and sends error event', async () => {
      const ptyHandle = createMockPtyHandle();
      mockSpawnStreamingProcess.mockReturnValue(ptyHandle);

      const session = await manager.createSession(defaultInput(), USER_A, {}, 'codex', []);
      manager.subscribe(session.id, 'ws-1', USER_A);
      mockWsSend.mockClear();

      const callbacks = mockSpawnStreamingProcess.mock.calls[0][3];
      callbacks.onError('spawn error');

      const updated = manager.getSession(session.id, USER_A);
      expect(updated?.state).toBe('failed');

      expect(mockWsSend).toHaveBeenCalledWith('ws-1', 'coding-agent:session:error', {
        sessionId: session.id,
        error: 'spawn error',
      });
    });

    it('onError disposes the PTY (no leak on timeout/error)', async () => {
      // Regression: onError is the timeout path — after SIGTERM the streaming
      // exit handler skips onExit (killed=true), so onError must dispose the PTY
      // itself or its node-pty listeners leak on every coding-agent timeout.
      const ptyHandle = createMockPtyHandle();
      mockSpawnStreamingProcess.mockReturnValue(ptyHandle);

      await manager.createSession(defaultInput(), USER_A, {}, 'codex', []);
      const callbacks = mockSpawnStreamingProcess.mock.calls[0][3];
      callbacks.onError('Process timed out after 1800000ms');

      expect(ptyHandle.dispose).toHaveBeenCalled();
    });
  });

  // ===========================================================================
  // WS Subscriber Management
  // ===========================================================================

  describe('subscribe / unsubscribe', () => {
    it('subscribe replays output buffer', async () => {
      const ptyHandle = createMockPtyHandle();
      mockSpawnStreamingProcess.mockReturnValue(ptyHandle);

      const session = await manager.createSession(defaultInput(), USER_A, {}, 'codex', []);

      // Trigger some output
      const callbacks = mockSpawnStreamingProcess.mock.calls[0][3];
      callbacks.onData('line 1\n');
      callbacks.onData('line 2\n');

      // Now subscribe
      mockWsSend.mockClear();
      manager.subscribe(session.id, 'ws-1', USER_A);

      // Should receive replay + current state
      expect(mockWsSend).toHaveBeenCalledWith('ws-1', 'coding-agent:session:output', {
        sessionId: session.id,
        data: 'line 1\nline 2\n',
      });
      expect(mockWsSend).toHaveBeenCalledWith('ws-1', 'coding-agent:session:state', {
        sessionId: session.id,
        state: 'running',
      });
    });

    it('subscribe returns false for wrong user', async () => {
      const ptyHandle = createMockPtyHandle();
      mockSpawnStreamingProcess.mockReturnValue(ptyHandle);

      const session = await manager.createSession(defaultInput(), USER_A, {}, 'codex', []);
      expect(manager.subscribe(session.id, 'ws-1', USER_B)).toBe(false);
    });

    it('unsubscribe stops output delivery', async () => {
      const ptyHandle = createMockPtyHandle();
      mockSpawnStreamingProcess.mockReturnValue(ptyHandle);

      const session = await manager.createSession(defaultInput(), USER_A, {}, 'codex', []);
      manager.subscribe(session.id, 'ws-1', USER_A);
      manager.unsubscribe(session.id, 'ws-1');
      mockWsSend.mockClear();

      // New output should not be sent to unsubscribed client
      const callbacks = mockSpawnStreamingProcess.mock.calls[0][3];
      callbacks.onData('after unsub');

      // mockWsSend should not be called (no subscribers left)
      expect(mockWsSend).not.toHaveBeenCalled();
    });

    it('removeSubscriber cleans up from all sessions', async () => {
      const ptyHandle = createMockPtyHandle();
      mockSpawnStreamingProcess.mockReturnValue(ptyHandle);

      const s1 = await manager.createSession(defaultInput(), USER_A, {}, 'codex', []);
      const s2 = await manager.createSession(defaultInput(), USER_A, {}, 'codex', []);

      manager.subscribe(s1.id, 'ws-1', USER_A);
      manager.subscribe(s2.id, 'ws-1', USER_A);

      // Remove subscriber globally
      manager.removeSubscriber('ws-1');
      mockWsSend.mockClear();

      // Output to either session should not reach ws-1
      const cb1 = mockSpawnStreamingProcess.mock.calls[0][3];
      const cb2 = mockSpawnStreamingProcess.mock.calls[1][3];
      cb1.onData('hello');
      cb2.onData('world');

      expect(mockWsSend).not.toHaveBeenCalled();
    });
  });

  // ===========================================================================
  // Output ring buffer
  // ===========================================================================

  describe('output ring buffer', () => {
    it('caps at 100KB', async () => {
      const ptyHandle = createMockPtyHandle();
      mockSpawnStreamingProcess.mockReturnValue(ptyHandle);

      const session = await manager.createSession(defaultInput(), USER_A, {}, 'codex', []);
      const callbacks = mockSpawnStreamingProcess.mock.calls[0][3];

      // Write more than 100KB
      const bigChunk = 'x'.repeat(60_000);
      callbacks.onData(bigChunk);
      callbacks.onData(bigChunk); // Total: 120KB

      const buffer = manager.getOutputBuffer(session.id, USER_A);
      expect(buffer).toBeDefined();
      expect(buffer!.length).toBeLessThanOrEqual(102_400);
      // Should keep the tail
      expect(buffer!.endsWith('x')).toBe(true);
    });

    it('returns undefined for wrong user', async () => {
      const ptyHandle = createMockPtyHandle();
      mockSpawnStreamingProcess.mockReturnValue(ptyHandle);

      const session = await manager.createSession(defaultInput(), USER_A, {}, 'codex', []);
      expect(manager.getOutputBuffer(session.id, USER_B)).toBeUndefined();
    });
  });

  // ===========================================================================
  // Cleanup
  // ===========================================================================

  describe('cleanup', () => {
    it('stop terminates all active PTY processes', async () => {
      const ptyHandle1 = createMockPtyHandle();
      const ptyHandle2 = createMockPtyHandle();
      mockSpawnStreamingProcess.mockReturnValueOnce(ptyHandle1).mockReturnValueOnce(ptyHandle2);

      await manager.createSession(defaultInput(), USER_A, {}, 'codex', []);
      await manager.createSession(defaultInput(), USER_A, {}, 'codex', []);

      manager.stop();

      expect(ptyHandle1.kill).toHaveBeenCalledWith('SIGTERM');
      expect(ptyHandle2.kill).toHaveBeenCalledWith('SIGTERM');
    });
  });

  // ===========================================================================
  // ACP terminal-state guard
  // ===========================================================================
  describe('ACP terminal-state guard', () => {
    beforeEach(() => {
      acpHooks.model.mockReset();
      acpHooks.configure.mockReset();
      acpHooks.options = null;
      acpHooks.promptResult = null;
      repoHooks.save.mockResolvedValue(undefined);
    });

    afterEach(() => vi.useRealTimers());

    it('updates model metadata, locks out concurrent prompts and replays idle changes', async () => {
      let model = 'first';
      acpHooks.model.mockImplementation((field) => ({
        currentValue: field === 'model' ? model : 'high',
        choices: [],
      }));
      const session = await manager.createAcpSession(defaultInput(), USER_A, {}, 'wstack', ['acp']);
      await manager.waitForCompletion(session.id, USER_A);
      expect(
        await manager.configureAcpSession(session.id, USER_B, 'model', 'other')
      ).toBeUndefined();
      expect(acpHooks.configure).not.toHaveBeenCalled();
      let release!: () => void;
      acpHooks.configure.mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            release = resolve;
          })
      );
      const pending = manager.configureAcpSession(session.id, USER_A, 'model', 'second');
      await expect(manager.promptAcpSession(session.id, USER_A, 'hello')).rejects.toThrow(
        'not ready'
      );
      await expect(
        manager.configureAcpSession(session.id, USER_A, 'effort', 'low')
      ).rejects.toThrow('busy');
      model = 'second';
      release();
      expect((await pending)?.model?.currentValue).toBe('second');
      expect(session.model).toBe('second');
      model = 'third';
      acpHooks.options?.onUpdate?.('coding-agent:acp:config-update', {});
      manager.subscribe(session.id, 'ws-new', USER_A);
      expect(mockWsSend).toHaveBeenCalledWith(
        'ws-new',
        'coding-agent:acp:snapshot',
        expect.objectContaining({
          settings: expect.objectContaining({
            model: expect.objectContaining({ currentValue: 'third' }),
          }),
        })
      );
      expect(session.model).toBe('third');
    });

    it('closes an unresponsive configuration request without losing the completed result', async () => {
      vi.useFakeTimers();
      const session = await manager.createAcpSession(defaultInput(), USER_A, {}, 'wstack', ['acp']);
      await manager.waitForCompletion(session.id, USER_A);
      acpHooks.configure.mockReturnValueOnce(new Promise(() => {}));
      const check = expect(
        manager.configureAcpSession(session.id, USER_A, 'effort', 'high')
      ).rejects.toThrow('timed out');
      await vi.advanceTimersByTimeAsync(30000);
      await check;
      expect(session.acpClosed).toBe(true);
      expect(session.state).toBe('completed');
      expect(manager.getOutputBuffer(session.id, USER_A)).toBe('done');
    });

    it('fails and releases a hung first turn at the requested deadline', async () => {
      vi.useFakeTimers();
      acpHooks.promptResult = new Promise(() => {});
      const s = await manager.createAcpSession(
        { ...defaultInput(), timeout: 100 },
        USER_A,
        {},
        'wstack',
        ['acp']
      );
      const completion = manager.waitForCompletion(s.id, USER_A, 5000);
      await vi.advanceTimersByTimeAsync(100);
      expect(s.state).toBe('failed');
      expect((await completion).exitCode).toBe(1);
      expect(acpHooks.close).toHaveBeenCalledOnce();
      expect(repoHooks.save).toHaveBeenCalledWith(
        expect.objectContaining({ success: false, error: expect.stringMatching(/timed out/) })
      );
      manager.subscribe(s.id, 'ws-after', USER_A);
      expect(mockWsSend).toHaveBeenCalledWith(
        'ws-after',
        'coding-agent:session:state',
        expect.objectContaining({ state: 'failed', error: expect.stringMatching(/timed out/) })
      );
    });

    it('says that the agent is gone when its session ends, not after an answer', async () => {
      const onClosed = vi.fn();
      const s = await manager.createAcpSession(
        defaultInput(),
        USER_A,
        {},
        'wstack',
        ['acp'],
        [],
        onClosed
      );
      await manager.waitForCompletion(s.id, USER_A);
      expect(s.state).toBe('completed');
      expect(onClosed).not.toHaveBeenCalled();
      manager.terminateSession(s.id, USER_A);
      expect(onClosed).toHaveBeenCalledOnce();
    });

    it('never counts a premature disconnect as a successful task', async () => {
      acpHooks.promptResult = new Promise(() => {});
      const s = await manager.createAcpSession(defaultInput(), USER_A, {}, 'wstack', ['acp']);
      const completion = manager.waitForCompletion(s.id, USER_A);
      acpHooks.options!.onStateChange!('closed');
      expect((await completion).state).toBe('failed');
      expect(repoHooks.save).toHaveBeenCalledOnce();
      expect(repoHooks.save).toHaveBeenCalledWith(expect.objectContaining({ success: false }));
    });

    it('starts a new timeout for a follow-up and ignores a late reply', async () => {
      vi.useFakeTimers();
      const s = await manager.createAcpSession(
        { ...defaultInput(), timeout: 150 },
        USER_A,
        {},
        'wstack',
        ['acp']
      );
      await manager.waitForCompletion(s.id, USER_A);
      await vi.advanceTimersByTimeAsync(200);
      expect(s.state).toBe('completed');
      let finish!: (v: unknown) => void;
      acpHooks.promptResult = new Promise((resolve) => {
        finish = resolve;
      });
      const follow = manager.promptAcpSession(s.id, USER_A, 'again').catch((e: Error) => e.message);
      await vi.advanceTimersByTimeAsync(150);
      expect(s.state).toBe('failed');
      expect(await follow).toMatch(/timed out/);
      finish({ stopReason: 'end_turn', output: 'late', toolCalls: [], plan: null });
      await vi.advanceTimersByTimeAsync(1);
      expect(manager.getOutputBuffer(s.id, USER_A)).toBe('done');
      expect(acpHooks.close).toHaveBeenCalledOnce();
    });

    it('forces a stop when an agent ignores cancellation and releases pending approvals', async () => {
      vi.useFakeTimers();
      acpHooks.promptResult = new Promise(() => {});
      const s = await manager.createAcpSession(defaultInput(), USER_A, {}, 'wstack', ['acp']);
      const pending = acpHooks.options!.onPermissionRequest!({
        sessionId: s.id,
        toolCallId: 'x',
        timestamp: new Date().toISOString(),
        title: 'Write',
        options: [],
      });
      expect(await manager.cancelAcpSession(s.id, USER_B)).toBe(false);
      expect(await manager.cancelAcpSession(s.id, USER_A)).toBe(true);
      await vi.advanceTimersByTimeAsync(5000);
      expect(s.state).toBe('terminated');
      expect(acpHooks.close).toHaveBeenCalledOnce();
      await expect(pending).resolves.toEqual({ outcome: 'cancelled' });
    });

    it('keeps the previous answer readable but disables follow-ups after idle disconnect', async () => {
      const session = await manager.createAcpSession(defaultInput(), USER_A, {}, 'wstack', ['acp']);
      await manager.waitForCompletion(session.id, USER_A);
      acpHooks.options!.onStateChange!('closed');
      expect(session.state).toBe('completed');
      expect(session.acpClosed).toBe(true);
      await expect(manager.promptAcpSession(session.id, USER_A, 'again')).rejects.toThrow();
      expect(manager.getAcpData(session.id, USER_A)?.isAcp).toBe(true);
      manager.subscribe(session.id, 'viewer', USER_A);
      expect(mockWsSend).toHaveBeenCalledWith(
        'viewer',
        'coding-agent:acp:snapshot',
        expect.objectContaining({ output: 'done' })
      );
      expect(repoHooks.save).toHaveBeenCalledOnce();
    });

    it.each(['refusal', 'max_tokens', 'max_turn_requests'])(
      'does not report %s as task success',
      async (stopReason) => {
        acpHooks.promptResult = { stopReason, output: 'partial', toolCalls: [], plan: null };
        const session = await manager.createAcpSession(defaultInput(), USER_A, {}, 'wstack', [
          'acp',
        ]);
        await manager.waitForCompletion(session.id, USER_A);
        expect(session.state).toBe('failed');
        expect(session.error).toBeTruthy();
        expect(repoHooks.save).toHaveBeenCalledWith(
          expect.objectContaining({ success: false, output: 'partial' })
        );
      }
    );

    it('replays progress and final answers separately without splitting text chunks', async () => {
      acpHooks.promptResult = new Promise(() => {});
      const { id } = await manager.createAcpSession(defaultInput(), USER_A, {}, 'codex', []);
      for (const text of ['Checking', 'Result', '!'])
        acpHooks.options!.onUpdate!('coding-agent:acp:message', {
          role: 'assistant',
          content: { type: 'text', text },
          startsMessage: text === 'Result',
        });
      manager.subscribe(id, 'viewer', USER_A);
      const replay = mockWsSend.mock.calls.find(
        (call) => call[1] === 'coding-agent:acp:snapshot'
      )![2];
      expect(replay.messages.map((m: { content: string }) => m.content)).toEqual([
        'Fix the bug',
        'Checking',
        'Result!',
      ]);
    });

    it('only treats default as an explicit model when the agent advertises it', async () => {
      const create = () =>
        manager.createAcpSession({ ...defaultInput(), model: 'default' }, USER_A, {}, 'agent', []);
      await create();
      expect(acpHooks.configure).not.toHaveBeenCalled();
      acpHooks.model.mockReturnValueOnce({ currentValue: 'opus', choices: [{ value: 'default' }] });
      await create();
      expect(acpHooks.configure).toHaveBeenCalledWith('default', undefined);
    });

    it('replays prompts and streamed answers as separate turns after reconnecting', async () => {
      const session = await manager.createAcpSession(
        { ...defaultInput(), prompt: 'first' },
        USER_A,
        {},
        'wstack',
        ['acp'],
        []
      );
      await manager.waitForCompletion(session.id, USER_A);
      manager.subscribe(session.id, 'ws-a', USER_A);
      await manager.promptAcpSession(session.id, USER_A, 'second');
      expect(mockWsSend).toHaveBeenCalledWith(
        'ws-a',
        'coding-agent:acp:message',
        expect.objectContaining({ role: 'user', content: 'second' })
      );
      manager.subscribe(session.id, 'ws-b', USER_A);
      const replay = mockWsSend.mock.calls.find(
        (call) => call[0] === 'ws-b' && call[1] === 'coding-agent:acp:snapshot'
      )?.[2];
      expect(
        replay.messages.map((m: { role: string; content: string }) => [m.role, m.content])
      ).toEqual([
        ['user', 'first'],
        ['assistant', 'done'],
        ['user', 'second'],
        ['assistant', 'done'],
      ]);
      expect(replay.output).toBe('done\n\ndone');
      expect(repoHooks.save).toHaveBeenCalledOnce();
    });

    it('saves opted-in turns separately in order even when the first write is slow', async () => {
      let release!: () => void;
      repoHooks.save.mockReturnValueOnce(
        new Promise<void>((resolve) => {
          release = resolve;
        })
      );
      const session = await manager.createAcpSession(
        { ...defaultInput(), saveFollowUps: true },
        USER_A,
        {},
        'wstack',
        ['acp']
      );
      await manager.waitForCompletion(session.id, USER_A);
      acpHooks.promptResult = {
        stopReason: 'end_turn',
        output: 'next answer',
        plan: null,
        toolCalls: [],
      };
      await manager.promptAcpSession(session.id, USER_A, 'next prompt');
      expect(repoHooks.save).toHaveBeenCalledOnce();
      expect(mockWsBroadcast).not.toHaveBeenCalledWith('coding-agent:results:changed', {});
      release();
      await vi.waitFor(() => expect(repoHooks.save).toHaveBeenCalledTimes(2));
      expect(repoHooks.save.mock.calls[0]![0]).toMatchObject({
        prompt: 'Fix the bug',
        output: 'done',
      });
      expect(repoHooks.save.mock.calls[1]![0]).toMatchObject({
        userId: USER_A,
        sessionId: session.id,
        prompt: 'next prompt',
        output: 'next answer',
      });
      expect(mockWsBroadcast).toHaveBeenCalledWith('coding-agent:results:changed', {});
    });

    it('accepts only a valid owner decision for the current request once', async () => {
      acpHooks.promptResult = new Promise(() => {});
      const { id } = await manager.createAcpSession(
        { ...defaultInput(), source: 'user' },
        USER_A,
        {},
        'agy',
        ['acp'],
        []
      );
      const decision = acpHooks.options!.onPermissionRequest!({
        sessionId: id,
        timestamp: new Date().toISOString(),
        title: 'Write',
        toolCallId: 'call',
        options: [{ optionId: 'allow', kind: 'allow_once', name: 'Allow' }],
      });
      manager.subscribe(id, 'ws-owner', USER_A);
      const requestId = mockWsSend.mock.calls.findLast(
        (call) => call[1] === 'coding-agent:acp:snapshot'
      )?.[2].permission.requestId;
      expect(requestId).toBeTruthy();
      expect(manager.respondToAcpPermission(id, 'other', requestId, 'allow')).toBe(false);
      expect(manager.respondToAcpPermission(id, USER_A, requestId, 'wrong')).toBe(false);
      expect(manager.respondToAcpPermission(id, USER_A, requestId, 'allow')).toBe(true);
      expect(manager.respondToAcpPermission(id, USER_A, requestId, 'allow')).toBe(false);
      await expect(decision).resolves.toEqual({ outcome: 'selected', optionId: 'allow' });
    });

    it('does not flip a completed ACP session to failed on a teardown error', async () => {
      const session = await manager.createAcpSession(
        defaultInput(),
        USER_A,
        {},
        'claude-acp',
        [],
        []
      );

      // runAcpPrompt is fire-and-forget; let prompt() resolve and mark completed.
      await vi.waitFor(() => {
        expect(manager.getSession(session.id, USER_A)?.state).toBe('completed');
      });

      // A late teardown error must be ignored now that the session is terminal.
      acpHooks.options!.onStateChange!('error');

      expect(manager.getSession(session.id, USER_A)?.state).toBe('completed');
    });

    it('does not persist a spurious completed result when terminating a running session', async () => {
      // prompt() never resolves so the session stays 'running' until terminated.
      acpHooks.promptResult = new Promise(() => {});
      const session = await manager.createAcpSession(
        defaultInput(),
        USER_A,
        {},
        'claude-acp',
        [],
        []
      );
      expect(manager.getSession(session.id, USER_A)?.state).toBe('running');

      repoHooks.save.mockClear();
      manager.terminateSession(session.id, USER_A);

      // close() emits 'closed', but the session is already 'terminated' — the
      // onStateChange guard must prevent the spurious completed-result persist.
      expect(manager.getSession(session.id, USER_A)?.state).toBe('terminated');
      expect(repoHooks.save).not.toHaveBeenCalled();
    });

    it('keeps a terminated session terminated when its in-flight prompt then rejects or resolves', async () => {
      // Regression: terminate() closes the ACP connection, which rejects the
      // pending prompt ("ACP connection closed"); runAcpPrompt's catch had no
      // terminal-state guard and flipped the session to 'failed'.
      for (const settle of ['reject', 'resolve'] as const) {
        let finish!: (ok: boolean) => void;
        acpHooks.promptResult = new Promise((resolve, reject) => {
          finish = (ok) =>
            ok
              ? resolve({ toolCalls: [], plan: null, output: 'late', stopReason: 'end_turn' })
              : reject(new Error('ACP connection closed'));
        });
        const session = await manager.createAcpSession(
          defaultInput(),
          USER_A,
          {},
          'claude-acp',
          [],
          []
        );
        manager.terminateSession(session.id, USER_A);
        finish(settle === 'resolve');
        await new Promise((r) => setImmediate(r));

        expect(manager.getSession(session.id, USER_A)?.state).toBe('terminated');
      }
    });
  });
});
