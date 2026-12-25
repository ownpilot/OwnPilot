import { describe, it, expect, vi, beforeEach } from 'vitest';

// ---------------------------------------------------------------------------
// Hoisted mocks — must be initialised before vi.mock() factories run
// ---------------------------------------------------------------------------

const {
  captured,
  MockHeartbeatRunner,
  MockAgentCommunicationBus,
  MockBudgetTracker,
  mockRunHeartbeat,
  mockDispose,
  mockEmit,
  mockGetEventSystem,
  mockCreateMemory,
  mockHybridSearch,
  mockMemoryService,
  mockGetServiceRegistry,
  mockMsgRepo,
  mockAdapter,
  mockChat,
  mockGetOrCreateChatAgent,
  mockResolveForProcess,
  mockSendTelegramMessage,
  mockPermissionGate,
} = vi.hoisted(() => {
  /** Mutable container shared between mock factory and test assertions. */
  const captured: {
    engine: Record<string, unknown>;
    eventBus: { emit: (e: string, p: unknown) => void };
  } = { engine: {} as Record<string, unknown>, eventBus: { emit: () => void 0 } };

  const mockRunHeartbeat = vi.fn();
  const mockDispose = vi.fn();

  const MockHeartbeatRunner = vi.fn().mockImplementation(function (
    this: unknown,
    agentEngine: unknown,
    _sr: unknown,
    _cb: unknown,
    _hl: unknown,
    _bt: unknown,
    eventBus: unknown
  ) {
    captured.engine = agentEngine as Record<string, unknown>;
    captured.eventBus = eventBus as { emit: (e: string, p: unknown) => void };
    return { runHeartbeat: mockRunHeartbeat };
  });

  const MockAgentCommunicationBus = vi.fn().mockImplementation(function () {
    return { dispose: mockDispose };
  });
  const MockBudgetTracker = vi.fn().mockImplementation(function () {
    return {};
  });

  const mockEmit = vi.fn();
  const mockGetEventSystem = vi.fn().mockReturnValue({ emit: mockEmit });

  const mockCreateMemory = vi.fn().mockResolvedValue(undefined);
  const mockHybridSearch = vi.fn().mockResolvedValue([]);
  const mockMemoryService = {
    createMemory: mockCreateMemory,
    hybridSearch: mockHybridSearch,
  };
  const mockGetServiceRegistry = vi.fn().mockReturnValue({
    get: vi.fn().mockReturnValue(mockMemoryService),
  });

  const mockMsgRepo = {
    create: vi.fn(),
    findForAgent: vi.fn(),
    findByThread: vi.fn(),
    markAsRead: vi.fn(),
  };
  const mockAdapter = { query: vi.fn(), queryOne: vi.fn(), execute: vi.fn() };

  const mockChat = vi.fn();
  const mockGetOrCreateChatAgent = vi.fn().mockResolvedValue({ chat: mockChat });
  const mockResolveForProcess = vi.fn().mockResolvedValue({
    provider: 'anthropic',
    model: 'claude-test',
  });
  const mockSendTelegramMessage = vi.fn();

  // Inline DefaultPermissionGate-equivalent: the heartbeat now delegates tool
  // authorization to the PermissionGate capability. Mirror the production
  // filters so existing allowedTools / skillAccess assertions still pass.
  type Ctx = {
    allowedTools?: string[];
    skillAccessAllowed?: string[];
    skillAccessBlocked?: string[];
  };
  const mockPermissionGate = {
    check: vi.fn(async ({ tool, context }: { tool: string; context?: Ctx }) => {
      if (!context) return { type: 'allow' as const };
      const { skillAccessBlocked, skillAccessAllowed, allowedTools } = context;
      if (skillAccessBlocked?.length) {
        const isBlocked = skillAccessBlocked.some(
          (id) => tool.startsWith(`ext.${id}.`) || tool.startsWith(`skill.${id}.`)
        );
        if (isBlocked) {
          return { type: 'deny' as const, reason: `Extension ${tool} is blocked` };
        }
      }
      if (skillAccessAllowed?.length) {
        const isExtTool = tool.startsWith('ext.') || tool.startsWith('skill.');
        if (isExtTool) {
          const ok = skillAccessAllowed.some(
            (id) => tool.startsWith(`ext.${id}.`) || tool.startsWith(`skill.${id}.`)
          );
          if (!ok) return { type: 'deny' as const, reason: `Extension ${tool} not allowed` };
        }
      }
      if (allowedTools?.length) {
        const ok = allowedTools.some((t) => tool === t || tool.endsWith(`.${t}`));
        if (!ok) return { type: 'deny' as const, reason: `Tool ${tool} not allowed` };
      }
      return { type: 'allow' as const };
    }),
  };

  return {
    captured,
    MockHeartbeatRunner,
    MockAgentCommunicationBus,
    MockBudgetTracker,
    mockRunHeartbeat,
    mockDispose,
    mockEmit,
    mockGetEventSystem,
    mockCreateMemory,
    mockHybridSearch,
    mockMemoryService,
    mockGetServiceRegistry,
    mockMsgRepo,
    mockAdapter,
    mockChat,
    mockGetOrCreateChatAgent,
    mockResolveForProcess,
    mockSendTelegramMessage,
    mockPermissionGate,
  };
});

// ---------------------------------------------------------------------------
// Module mocks
// ---------------------------------------------------------------------------

vi.mock('@ownpilot/core/agent', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  HeartbeatRunner: MockHeartbeatRunner,
  AgentCommunicationBus: MockAgentCommunicationBus,
  BudgetTracker: MockBudgetTracker,
}));

vi.mock('@ownpilot/core/events', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getEventSystem: mockGetEventSystem,
}));

vi.mock('@ownpilot/core/services', async (importOriginal) => {
  const mockLLMRouter = {
    pick: async (opts: { explicitProvider?: string; explicitModel?: string }) => {
      if (opts.explicitProvider && opts.explicitModel) {
        return { provider: opts.explicitProvider, model: opts.explicitModel };
      }
      const resolved = await mockResolveForProcess('pulse');
      return {
        provider: resolved.provider,
        model: resolved.model,
        fallbackProvider: resolved.fallbackProvider,
        fallbackModel: resolved.fallbackModel,
      };
    },
    getContextWindow: vi.fn(),
    getMaxOutput: vi.fn(),
    computeMemoryMaxTokens: vi.fn(),
    calculateCost: vi.fn(),
  };
  return {
    ...(await importOriginal<Record<string, unknown>>()),
    getServiceRegistry: mockGetServiceRegistry,
    getLog: vi.fn().mockReturnValue({
      info: vi.fn(),
      warn: vi.fn(),
      debug: vi.fn(),
      error: vi.fn(),
    }),
    // The heartbeat engine resolves provider/model via the unified LLMRouter
    // capability. Route through mockResolveForProcess so existing assertions
    // still cover the per-process routing call.
    getLLMRouter: () => mockLLMRouter,
    // PermissionGate is consulted on every tool call when the heartbeat runs
    // with a tool filter — mock mirrors DefaultPermissionGate behavior.
    getPermissionGate: () => mockPermissionGate,
    // Memory now resolves through the capability accessor.
    getMemoryService: () => mockMemoryService,
    hasMemoryService: () => true,
    // server.ts installs a ToolService over the shared registry; the gate's
    // meta-dispatch allowlist rule asks it which spelling the dispatcher runs.
    hasToolService: () => true,
    getToolService: () => ({
      has: (name: string) =>
        [
          'search_web',
          'web_search',
          'send_email',
          'list_notes',
          'delete_file',
          'write_file',
          'execute_shell',
          'git_log',
          'git_history',
        ].includes(name.slice(name.lastIndexOf('.') + 1)),
    }),
    // Runtime context bundle — the SoulHeartbeatService resolves capabilities
    // through this rather than reaching for each global individually. Build
    // it from the same mocks the rest of the file already wires up.
    getRuntimeContext: () => ({
      llm: mockLLMRouter,
      channels: {},
      config: {},
      events: { emit: mockEmit },
      permissions: mockPermissionGate,
      memory: mockMemoryService,
      audit: {},
    }),
  };
});

vi.mock('../../db/adapters/index.js', () => ({
  getAdapterSync: vi.fn().mockReturnValue(mockAdapter),
}));

vi.mock('../../db/repositories/souls.js', () => ({
  getSoulsRepository: vi.fn().mockReturnValue({
    getByAgentId: vi.fn(),
    update: vi.fn(),
    createVersion: vi.fn(),
    setHeartbeatEnabled: vi.fn(),
    updateTaskStatus: vi.fn(),
    updateHeartbeatChecklist: vi.fn(),
  }),
}));

vi.mock('../../db/repositories/heartbeats/log.js', () => ({
  getHeartbeatLogRepository: vi.fn().mockReturnValue({
    getRecent: vi.fn(),
    getLatest: vi.fn(),
    create: vi.fn(),
  }),
}));

vi.mock('../../db/repositories/agents/messages.js', () => ({
  getAgentMessagesRepository: vi.fn().mockReturnValue(mockMsgRepo),
}));

vi.mock('../agent/service.js', () => ({
  getOrCreateChatAgent: mockGetOrCreateChatAgent,
}));

vi.mock('../llm/model-routing.js', () => ({
  resolveForProcess: mockResolveForProcess,
}));

vi.mock('../../tools/notification-tools.js', () => ({
  sendTelegramMessage: mockSendTelegramMessage,
}));

const mockSyncHeartbeatTriggers = vi.hoisted(() => vi.fn());
vi.mock('../../routes/souls/heartbeat-triggers.js', () => ({
  syncHeartbeatTriggers: mockSyncHeartbeatTriggers,
}));

const mockGetSessionWorkspacePath = vi.hoisted(() =>
  vi.fn((id: string) => `/srv/data/workspaces/${id}`)
);
vi.mock('../../workspace/file-workspace.js', () => ({
  getSessionWorkspacePath: mockGetSessionWorkspacePath,
}));

// ---------------------------------------------------------------------------
// Service under test (static import — mocks are in place before this runs)
// ---------------------------------------------------------------------------

import { resetHeartbeatRunner, getHeartbeatRunner, runAgentHeartbeat } from './soul-service.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

type Engine = {
  processMessage: (req: {
    agentId?: string;
    message: string;
    context?: { allowedTools?: string[]; workspaceId?: string };
  }) => Promise<unknown>;
  saveMemory: (agentId: string, content: string, source: string) => Promise<void>;
  createNote: (note: { content: string; source: string; category: string }) => Promise<void>;
  sendToChannel: (channel: string, message: string, chatId?: string) => Promise<void>;
};

/** Ensure captured.engine / captured.eventBus are populated. */
function initRunner() {
  getHeartbeatRunner();
}

function getEngine() {
  return captured.engine as unknown as Engine;
}

// ---------------------------------------------------------------------------
// Test lifecycle
// ---------------------------------------------------------------------------

beforeEach(() => {
  // Dispose BEFORE clearing so the dispose call is wiped by clearAllMocks
  resetHeartbeatRunner();
  vi.clearAllMocks();

  // Re-apply implementations cleared by clearAllMocks on class constructors
  MockHeartbeatRunner.mockImplementation(function (
    this: unknown,
    agentEngine: unknown,
    _sr: unknown,
    _cb: unknown,
    _hl: unknown,
    _bt: unknown,
    eventBus: unknown
  ) {
    captured.engine = agentEngine as Record<string, unknown>;
    captured.eventBus = eventBus as { emit: (e: string, p: unknown) => void };
    return { runHeartbeat: mockRunHeartbeat };
  });
  MockAgentCommunicationBus.mockImplementation(function () {
    return { dispose: mockDispose };
  });
  MockBudgetTracker.mockImplementation(function () {
    return {};
  });
  mockGetEventSystem.mockReturnValue({ emit: mockEmit });
  mockGetServiceRegistry.mockReturnValue({ get: vi.fn().mockReturnValue(mockMemoryService) });
  mockGetOrCreateChatAgent.mockResolvedValue({ chat: mockChat });
  mockResolveForProcess.mockResolvedValue({ provider: 'anthropic', model: 'claude-test' });
});

// ---------------------------------------------------------------------------
// getHeartbeatRunner()
// ---------------------------------------------------------------------------

describe('getHeartbeatRunner()', () => {
  it('creates a HeartbeatRunner, AgentCommunicationBus, and BudgetTracker', () => {
    getHeartbeatRunner();
    expect(MockHeartbeatRunner).toHaveBeenCalledOnce();
    expect(MockAgentCommunicationBus).toHaveBeenCalledOnce();
    expect(MockBudgetTracker).toHaveBeenCalledOnce();
  });

  it('returns the same instance on subsequent calls (singleton)', () => {
    const r1 = getHeartbeatRunner();
    const r2 = getHeartbeatRunner();
    expect(r1).toBe(r2);
    expect(MockHeartbeatRunner).toHaveBeenCalledOnce();
  });

  it('passes soul-repo, commBus, hbLogRepo, and budgetTracker to HeartbeatRunner', () => {
    getHeartbeatRunner();
    // HeartbeatRunner(agentEngine, soulRepo, commBus, hbLogRepo, budgetTracker, eventBus)
    const [, soulRepo, commBus, hbLogRepo, budgetTracker] = MockHeartbeatRunner.mock
      .calls[0] as unknown[];
    expect(soulRepo).toBeDefined();
    expect(commBus).toBeDefined();
    expect(hbLogRepo).toBeDefined();
    expect(budgetTracker).toBeDefined();
  });
});

// ---------------------------------------------------------------------------
// resetHeartbeatRunner()
// ---------------------------------------------------------------------------

describe('resetHeartbeatRunner()', () => {
  it('disposes the communication bus', () => {
    getHeartbeatRunner(); // creates communicationBusInstance
    resetHeartbeatRunner();
    expect(mockDispose).toHaveBeenCalledOnce();
  });

  it('resets singleton so next call creates a fresh runner', () => {
    getHeartbeatRunner();
    resetHeartbeatRunner();
    getHeartbeatRunner();
    expect(MockHeartbeatRunner).toHaveBeenCalledTimes(2);
  });

  it('is safe to call when no runner exists', () => {
    // runner is null from beforeEach
    expect(() => resetHeartbeatRunner()).not.toThrow();
    expect(mockDispose).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// runAgentHeartbeat()
// ---------------------------------------------------------------------------

describe('runAgentHeartbeat()', () => {
  it('returns failure when the cycle completed with failed configured tasks', async () => {
    mockRunHeartbeat.mockResolvedValue({
      ok: true,
      value: {
        tasks: [{ taskId: 'brief', status: 'failure', error: 'Provider unavailable' }],
        totalCost: 0.02,
        durationMs: 10,
      },
    });
    expect(await runAgentHeartbeat('agent-1')).toEqual({
      success: false,
      error: 'Provider unavailable',
    });
  });

  it('returns { success: true } when runner reports ok', async () => {
    mockRunHeartbeat.mockResolvedValue({
      ok: true,
      value: { tasks: [], totalCost: 0, durationMs: 10 },
    });
    const result = await runAgentHeartbeat('agent-1');
    expect(result).toEqual({ success: true });
  });

  it('returns { success: false, error } when runner returns ok=false', async () => {
    mockRunHeartbeat.mockResolvedValue({
      ok: false,
      error: new Error('budget exceeded'),
    });
    const result = await runAgentHeartbeat('agent-1');
    expect(result).toEqual({ success: false, error: 'budget exceeded' });
  });

  it('returns { success: false, error } when runner throws an Error', async () => {
    mockRunHeartbeat.mockRejectedValue(new Error('unexpected crash'));
    const result = await runAgentHeartbeat('agent-1');
    expect(result).toEqual({ success: false, error: 'unexpected crash' });
  });

  it('returns { success: false, error } when runner throws a non-Error value', async () => {
    mockRunHeartbeat.mockRejectedValue('string error');
    const result = await runAgentHeartbeat('agent-1');
    expect(result).toEqual({ success: false, error: 'string error' });
  });

  it('passes force=true to runner.runHeartbeat', async () => {
    mockRunHeartbeat.mockResolvedValue({
      ok: true,
      value: { tasks: [], totalCost: 0, durationMs: 0 },
    });
    await runAgentHeartbeat('agent-1', true);
    expect(mockRunHeartbeat).toHaveBeenCalledWith('agent-1', true);
  });

  it('gives each soul its own runner + circuit breaker, reused across its cycles', async () => {
    // A single shared runner meant one failing soul opened the breaker and
    // skipped every other soul's heartbeat.
    mockRunHeartbeat.mockResolvedValue({
      ok: true,
      value: { tasks: [], totalCost: 0, durationMs: 0 },
    });
    await runAgentHeartbeat('soul-a');
    await runAgentHeartbeat('soul-b');
    await runAgentHeartbeat('soul-a');
    expect(MockHeartbeatRunner).toHaveBeenCalledTimes(2);
    const [callA, callB] = MockHeartbeatRunner.mock.calls as unknown[][];
    // HeartbeatRunner(engine, soulRepo, bus, hbLog, budget, eventBus, breaker, metrics)
    expect(callA![6]).toBeDefined();
    expect(callA![6]).not.toBe(callB![6]);
    expect(callA![7]).not.toBe(callB![7]);
    // Engine, repos, communication bus and budget tracker stay shared.
    for (const i of [0, 1, 2, 3, 4]) expect(callA![i]).toBe(callB![i]);
    expect(MockAgentCommunicationBus).toHaveBeenCalledOnce();
  });

  it('isolates the circuit breaker end-to-end with the real breaker', async () => {
    // Runner stub over the REAL HeartbeatCircuitBreaker the service passes in
    // (the core mock spreads importOriginal): skip when open, else record.
    MockHeartbeatRunner.mockImplementation(function (this: unknown, ...args: unknown[]) {
      const breaker = args[6] as {
        shouldSkipCycle(): boolean;
        recordFailure(): void;
        recordSuccess(): void;
      };
      return {
        runHeartbeat: async (agentId: string) => {
          if (breaker.shouldSkipCycle()) return { ok: false, error: new Error('circuit_open') };
          if (agentId === 'failing') breaker.recordFailure();
          else breaker.recordSuccess();
          return { ok: true, value: { tasks: [], totalCost: 0, durationMs: 0 } };
        },
      };
    });
    for (let i = 0; i < 3; i++) await runAgentHeartbeat('failing');
    expect(await runAgentHeartbeat('failing')).toEqual({ success: false, error: 'circuit_open' });
    expect(await runAgentHeartbeat('healthy')).toEqual({ success: true });
  });
});

// ---------------------------------------------------------------------------
// Auto-pause keeps the soul's run_heartbeat trigger in sync (F630)
// ---------------------------------------------------------------------------

describe('heartbeat trigger sync on pause', () => {
  async function soulsRepoMock() {
    return (await import('../../db/repositories/souls.js')).getSoulsRepository() as unknown as {
      getByAgentId: ReturnType<typeof vi.fn>;
      setHeartbeatEnabled: ReturnType<typeof vi.fn>;
    };
  }

  it('runner auto-pause (setHeartbeatEnabled false) disables the soul trigger', async () => {
    const repo = await soulsRepoMock();
    repo.getByAgentId.mockResolvedValue({
      heartbeat: { enabled: false, interval: '0 */6 * * *' },
    });
    getHeartbeatRunner();
    const soulRepo = MockHeartbeatRunner.mock.calls[0]![1] as {
      setHeartbeatEnabled(agentId: string, enabled: boolean): Promise<void>;
    };
    await soulRepo.setHeartbeatEnabled('agent-1', false);
    expect(repo.setHeartbeatEnabled).toHaveBeenCalledWith('agent-1', false);
    expect(mockSyncHeartbeatTriggers).toHaveBeenCalledWith('agent-1', {
      enabled: false,
      interval: '0 */6 * * *',
    });
  });

  it('a trigger-store failure during auto-pause is logged, not thrown into the cycle', async () => {
    const repo = await soulsRepoMock();
    repo.getByAgentId.mockResolvedValue({ heartbeat: { enabled: false, interval: '* * * * *' } });
    mockSyncHeartbeatTriggers.mockRejectedValueOnce(new Error('db down'));
    getHeartbeatRunner();
    const soulRepo = MockHeartbeatRunner.mock.calls[0]![1] as {
      setHeartbeatEnabled(agentId: string, enabled: boolean): Promise<void>;
    };
    await expect(soulRepo.setHeartbeatEnabled('agent-1', false)).resolves.toBeUndefined();
  });

  it('a "heartbeat disabled" fire syncs the trigger (heals souls paused earlier)', async () => {
    const repo = await soulsRepoMock();
    repo.getByAgentId.mockResolvedValue(null);
    mockRunHeartbeat.mockResolvedValue({
      ok: false,
      error: new Error('Soul not found or heartbeat disabled'),
    });
    const result = await runAgentHeartbeat('agent-gone');
    expect(result).toEqual({ success: false, error: 'Soul not found or heartbeat disabled' });
    expect(mockSyncHeartbeatTriggers).toHaveBeenCalledWith('agent-gone', { enabled: false });
  });

  it('other heartbeat failures do not touch the trigger', async () => {
    mockRunHeartbeat.mockResolvedValue({ ok: false, error: new Error('Budget exceeded') });
    await runAgentHeartbeat('agent-1');
    expect(mockSyncHeartbeatTriggers).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// heartbeat engine — saveMemory()
// ---------------------------------------------------------------------------

describe('heartbeat engine — saveMemory()', () => {
  it('calls memorySvc.createMemory with agentId, content, source, type=fact', async () => {
    initRunner();
    await getEngine().saveMemory('agent-1', 'key insight', 'heartbeat');
    expect(mockCreateMemory).toHaveBeenCalledWith('agent-1', {
      content: 'key insight',
      source: 'heartbeat',
      type: 'fact',
    });
  });

  it('does not throw when createMemory rejects', async () => {
    initRunner();
    mockCreateMemory.mockRejectedValueOnce(new Error('DB error'));
    await expect(getEngine().saveMemory('agent-1', 'x', 'heartbeat')).resolves.toBeUndefined();
  });

  it('does not throw when getServiceRegistry throws', async () => {
    initRunner();
    mockGetServiceRegistry.mockImplementationOnce(() => {
      throw new Error('registry down');
    });
    await expect(getEngine().saveMemory('agent-1', 'x', 'heartbeat')).resolves.toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// heartbeat engine — createNote()
// ---------------------------------------------------------------------------

describe('heartbeat engine — createNote()', () => {
  it('calls memorySvc.createMemory with system agentId and category as tag (H4 fix)', async () => {
    initRunner();
    await getEngine().createNote({ content: 'note text', source: 'heartbeat', category: 'trends' });
    expect(mockCreateMemory).toHaveBeenCalledWith('system', {
      content: 'note text',
      source: 'heartbeat',
      type: 'fact',
      tags: ['trends'],
    });
  });

  it('does not throw when createMemory rejects', async () => {
    initRunner();
    mockCreateMemory.mockRejectedValueOnce(new Error('write failed'));
    await expect(
      getEngine().createNote({ content: 'x', source: 'heartbeat', category: 'cat' })
    ).resolves.toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// heartbeat engine — sendToChannel()
// ---------------------------------------------------------------------------

describe('heartbeat engine — sendToChannel()', () => {
  it('calls sendTelegramMessage with provided chatId for telegram (M8 fix)', async () => {
    initRunner();
    await getEngine().sendToChannel('telegram', 'hello!', 'chat-123');
    expect(mockSendTelegramMessage).toHaveBeenCalledWith('chat-123', 'hello!');
  });

  it('falls back to "default" chatId when chatId is undefined (M8 fix)', async () => {
    initRunner();
    await getEngine().sendToChannel('telegram', 'hello!', undefined);
    expect(mockSendTelegramMessage).toHaveBeenCalledWith('default', 'hello!');
  });

  it('does not call sendTelegramMessage for unknown channels', async () => {
    initRunner();
    await getEngine().sendToChannel('slack', 'hello!', 'chat-123');
    expect(mockSendTelegramMessage).not.toHaveBeenCalled();
  });

  it('does not throw when sendTelegramMessage rejects', async () => {
    initRunner();
    mockSendTelegramMessage.mockRejectedValueOnce(new Error('network error'));
    await expect(getEngine().sendToChannel('telegram', 'msg', 'chat-1')).resolves.toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// heartbeat engine — processMessage()
// ---------------------------------------------------------------------------

describe('heartbeat engine — processMessage()', () => {
  it('calls agent.chat with the request message and returns content + tokenUsage', async () => {
    initRunner();
    mockChat.mockResolvedValue({
      ok: true,
      value: { content: 'response', usage: { promptTokens: 10, completionTokens: 5 } },
    });
    const result = await getEngine().processMessage({ message: 'run heartbeat' });
    expect(mockChat).toHaveBeenCalledWith('run heartbeat', expect.any(Object));
    expect((result as { content: string }).content).toBe('response');
    expect((result as { tokenUsage: { input: number; output: number } }).tokenUsage).toEqual({
      input: 10,
      output: 5,
    });
  });

  it('passes resolveForProcess result to getOrCreateChatAgent', async () => {
    initRunner();
    mockResolveForProcess.mockResolvedValue({ provider: 'openai', model: 'gpt-4' });
    mockChat.mockResolvedValue({ ok: true, value: { content: 'ok', usage: null } });
    await getEngine().processMessage({ agentId: 'soul-1', message: 'test' });
    expect(mockGetOrCreateChatAgent).toHaveBeenCalledWith(
      'openai',
      'gpt-4',
      undefined,
      null,
      'soul-heartbeat-soul-1'
    );
  });

  it('runs each soul on its own dedicated chat agent, never the bare shared key', async () => {
    // The bare (provider, model, fallback) key is shared with the scheduler /
    // channel routing / other souls: a second soul failed with "already
    // processing" and souls saw each other's prompts and replies.
    initRunner();
    mockChat.mockResolvedValue({ ok: true, value: { content: 'ok', usage: null } });
    await getEngine().processMessage({ agentId: 'soul-a', message: 'a' });
    await getEngine().processMessage({ agentId: 'soul-b', message: 'b' });
    const keys = mockGetOrCreateChatAgent.mock.calls.map((c) => c[4]);
    expect(keys).toEqual(['soul-heartbeat-soul-a', 'soul-heartbeat-soul-b']);
  });

  it('onBeforeToolCall approves tools in allowedTools list (H2 fix)', async () => {
    initRunner();
    let capturedFilter:
      ((tc: { name: string }) => Promise<{ approved: boolean; reason?: string }>) | undefined;
    mockChat.mockImplementation(
      (_msg: string, opts: { onBeforeToolCall?: typeof capturedFilter }) => {
        capturedFilter = opts.onBeforeToolCall;
        return Promise.resolve({ ok: true, value: { content: 'ok', usage: null } });
      }
    );

    await getEngine().processMessage({
      message: 'run',
      context: { allowedTools: ['search_web'] },
    });

    expect(capturedFilter).toBeDefined();
    // Exact name and namespace-qualified name both approved
    expect(await capturedFilter!({ name: 'search_web' })).toEqual({ approved: true });
    expect(await capturedFilter!({ name: 'core.search_web' })).toEqual({ approved: true });
    // Tool not in list is blocked
    const blocked = await capturedFilter!({ name: 'core.delete_data' });
    expect(blocked.approved).toBe(false);
    expect(blocked.reason).toContain('core.delete_data');
  });

  describe('soul autonomy enforcement (heartbeat tool gate)', () => {
    async function captureFilterWithSoul(autonomy: {
      allowedActions?: string[];
      blockedActions?: string[];
      requiresApproval?: string[];
    }) {
      initRunner();
      const repo = (await import('../../db/repositories/souls.js')).getSoulsRepository();
      vi.mocked(repo.getByAgentId).mockResolvedValue({
        autonomy: {
          allowedActions: autonomy.allowedActions ?? [],
          blockedActions: autonomy.blockedActions ?? [],
          requiresApproval: autonomy.requiresApproval ?? [],
        },
      } as never);

      let captured:
        | ((tc: { name: string; arguments?: string }) => Promise<{
            approved: boolean;
            reason?: string;
          }>)
        | undefined;
      mockChat.mockImplementation((_msg: string, opts: { onBeforeToolCall?: typeof captured }) => {
        captured = opts.onBeforeToolCall;
        return Promise.resolve({ ok: true, value: { content: 'ok', usage: null } });
      });
      await getEngine().processMessage({ message: 'run', context: {} });
      expect(captured).toBeDefined();
      return captured!;
    }

    afterEach(async () => {
      const repo = (await import('../../db/repositories/souls.js')).getSoulsRepository();
      vi.mocked(repo.getByAgentId).mockReset();
    });

    it('installs the gate even for a default soul with no tool filter (always-on)', async () => {
      const filter = await captureFilterWithSoul({});
      // Gate present; ordinary tool allowed (no restrictions configured).
      expect(await filter({ name: 'core.get_current_time' })).toEqual({ approved: true });
    });

    it('blocks a tool matching blockedActions (exact tool name)', async () => {
      const filter = await captureFilterWithSoul({ blockedActions: ['send_email'] });
      const d = await filter({ name: 'core.send_email' });
      expect(d.approved).toBe(false);
      expect(d.reason).toContain('blockedActions');
    });

    it('runs mail tools only when the soul allows them by name', async () => {
      const byDefault = await captureFilterWithSoul({});
      for (const name of ['send_email', 'core.reply_email', 'core.delete_email']) {
        expect((await byDefault({ name })).approved, name).toBe(false);
      }
      const nested = { tool_name: 'core.reply_email', arguments: {} };
      expect(
        (await byDefault({ name: 'use_tool', arguments: JSON.stringify(nested) })).approved
      ).toBe(false);

      const allowed = await captureFilterWithSoul({ allowedActions: ['send_email'] });
      expect(await allowed({ name: 'core.send_email' })).toEqual({ approved: true });
      expect((await allowed({ name: 'core.delete_email' })).approved).toBe(false);
    });

    it('blocks a tool matching a blockedActions CATEGORY (execute_code → execute_shell)', async () => {
      const filter = await captureFilterWithSoul({ blockedActions: ['execute_code'] });
      expect((await filter({ name: 'execute_shell' })).approved).toBe(false);
      expect((await filter({ name: 'execute_python' })).approved).toBe(false);
      // delete_data category → delete_* tools
      const filter2 = await captureFilterWithSoul({ blockedActions: ['delete_data'] });
      expect((await filter2({ name: 'core.delete_memory' })).approved).toBe(false);
    });

    it('blocks a requiresApproval tool (no UI to approve in an unattended heartbeat)', async () => {
      const filter = await captureFilterWithSoul({ requiresApproval: ['send_channel_message'] });
      const d = await filter({ name: 'send_channel_message' });
      expect(d.approved).toBe(false);
      expect(d.reason).toContain('requires approval');
    });

    it('enforces allowedActions as an allowlist (non-listed tool denied)', async () => {
      const filter = await captureFilterWithSoul({ allowedActions: ['search_web'] });
      expect((await filter({ name: 'search_web' })).approved).toBe(true);
      const d = await filter({ name: 'create_note' });
      expect(d.approved).toBe(false);
      expect(d.reason).toContain('allowedActions');
    });

    it('always allows meta-tools even under a blockedActions/allowlist policy', async () => {
      const filter = await captureFilterWithSoul({
        allowedActions: ['search_web'],
        blockedActions: ['use_tool'],
      });
      // use_tool / search_tools are how the agent reaches any tool — never blocked
      // themselves; use_tool is judged by the tool it dispatches.
      const useAllowed = { tool_name: 'core.search_web', arguments: {} };
      expect(await filter({ name: 'use_tool', arguments: JSON.stringify(useAllowed) })).toEqual({
        approved: true,
      });
      expect(await filter({ name: 'search_tools' })).toEqual({ approved: true });
    });

    // Heartbeat agents expose only the meta-tools, so every real tool call is a
    // use_tool / batch_use_tool — the lists must judge the dispatched tool.
    const call = (name: string, args: unknown) => ({ name, arguments: JSON.stringify(args) });

    it('judges use_tool / batch_use_tool by the tools they dispatch', async () => {
      const blocked = await captureFilterWithSoul({ blockedActions: ['send_email'] });
      const d1 = await blocked(call('use_tool', { tool_name: 'core.send_email', arguments: {} }));
      expect(d1.approved).toBe(false);
      expect(d1.reason).toContain('blockedActions');
      expect(
        await blocked(call('use_tool', { tool_name: 'core.list_notes', arguments: {} }))
      ).toEqual({ approved: true });

      // crew default category, one bad call refuses the whole batch
      const crew = await captureFilterWithSoul({ blockedActions: ['delete_data', 'execute_code'] });
      const batch = {
        calls: [{ tool_name: 'core.list_notes' }, { tool_name: 'core.delete_file' }],
      };
      expect((await crew(call('batch_use_tool', batch))).approved).toBe(false);

      const approval = await captureFilterWithSoul({ requiresApproval: ['send_email'] });
      const d2 = await approval(call('use_tool', { tool_name: 'send_email' }));
      expect(d2.approved).toBe(false);
      expect(d2.reason).toContain('requires approval');

      const allow = await captureFilterWithSoul({ allowedActions: ['list_notes'] });
      const d3 = await allow(call('use_tool', { tool_name: 'core.delete_file' }));
      expect(d3.approved).toBe(false);
      expect(d3.reason).toContain('allowedActions');
      expect(await allow(call('batch_use_tool', { calls: [{ tool_name: 'list_notes' }] }))).toEqual(
        { approved: true }
      );
    });

    it('checks alias spellings and refuses malformed or nested dispatch', async () => {
      // send_mail is rewritten to send_email by the dispatcher.
      const blocked = await captureFilterWithSoul({ blockedActions: ['send_email'] });
      expect((await blocked(call('use_tool', { tool_name: 'send_mail' }))).approved).toBe(false);
      const allow = await captureFilterWithSoul({ allowedActions: ['send_email'] });
      expect(await allow(call('use_tool', { tool_name: 'send_mail' }))).toEqual({
        approved: true,
      });
      // The allowlist must name the spelling that actually runs: send_mail is no
      // tool (send_email runs); git_log is a registered tool (git_history never runs).
      const aliasKeyOnly = await captureFilterWithSoul({ allowedActions: ['send_mail'] });
      expect((await aliasKeyOnly(call('use_tool', { tool_name: 'send_mail' }))).approved).toBe(
        false
      );
      const targetOnly = await captureFilterWithSoul({ allowedActions: ['git_history'] });
      expect((await targetOnly(call('use_tool', { tool_name: 'git_log' }))).approved).toBe(false);
      const keyListed = await captureFilterWithSoul({ allowedActions: ['git_log'] });
      expect(await keyListed(call('use_tool', { tool_name: 'git_log' }))).toEqual({
        approved: true,
      });

      const plain = await captureFilterWithSoul({});
      for (const tc of [
        { name: 'use_tool' },
        call('use_tool', { tool_name: '' }),
        call('batch_use_tool', { calls: [] }),
        call('use_tool', { tool_name: 'batch_use_tool', arguments: { calls: [] } }),
        { name: 'use_tool', arguments: '{not json' },
      ]) {
        const d = await plain(tc);
        expect(d.approved).toBe(false);
        expect(d.reason).toContain('no verifiable target tool');
      }
    });
  });

  it('throws when agent.chat returns ok=false', async () => {
    initRunner();
    mockChat.mockResolvedValue({ ok: false, error: new Error('model error') });
    await expect(getEngine().processMessage({ message: 'fail' })).rejects.toThrow('model error');
  });

  it('wraps agent.chat in ExecContext when context.workspaceId is set', async () => {
    initRunner();
    mockGetSessionWorkspacePath.mockClear();

    const { getExecContext } = await import('@ownpilot/core');
    let observedWorkspaceDir: string | undefined;
    mockChat.mockImplementation(async () => {
      observedWorkspaceDir = getExecContext()?.workspaceDir;
      return { ok: true, value: { content: 'ok', usage: null } };
    });

    await getEngine().processMessage({ message: 'do work', context: { workspaceId: 'ws-soul-7' } });

    expect(mockGetSessionWorkspacePath).toHaveBeenCalledWith('ws-soul-7');
    expect(observedWorkspaceDir).toBe('/srv/data/workspaces/ws-soul-7');
  });

  it('does NOT enter an ExecContext when no workspaceId is supplied', async () => {
    initRunner();
    mockGetSessionWorkspacePath.mockClear();

    const { getExecContext } = await import('@ownpilot/core');
    let observedWorkspaceDir: string | undefined;
    mockChat.mockImplementation(async () => {
      observedWorkspaceDir = getExecContext()?.workspaceDir;
      return { ok: true, value: { content: 'ok', usage: null } };
    });

    await getEngine().processMessage({ message: 'do work' });

    expect(mockGetSessionWorkspacePath).not.toHaveBeenCalled();
    expect(observedWorkspaceDir).toBeUndefined();
  });

  it('falls back gracefully when workspace path resolution throws', async () => {
    initRunner();
    mockGetSessionWorkspacePath.mockClear();
    mockGetSessionWorkspacePath.mockImplementationOnce(() => {
      throw new Error('invalid workspace id');
    });

    const { getExecContext } = await import('@ownpilot/core');
    let observedWorkspaceDir: string | undefined;
    mockChat.mockImplementation(async () => {
      observedWorkspaceDir = getExecContext()?.workspaceDir;
      return { ok: true, value: { content: 'ok', usage: null } };
    });

    const result = await getEngine().processMessage({
      message: 'do work',
      context: { workspaceId: 'ws-bogus' },
    });

    // Resolution failed → no ExecContext → chat still ran, returning normal result.
    expect(observedWorkspaceDir).toBeUndefined();
    expect((result as { content: string }).content).toBe('ok');
  });

  it('captures onToolEnd events and returns lean tool call records', async () => {
    initRunner();

    type OnToolEndCb = (
      tc: { name: string; arguments: string },
      result: { content: string; isError: boolean; durationMs: number }
    ) => void;
    // Simulate two tool calls inside the mocked chat() implementation so the
    // collector observes them before chat() resolves — avoids awaiting the
    // full processMessage chain just to register the callback.
    mockChat.mockImplementation(async (_msg: string, opts: { onToolEnd?: OnToolEndCb }) => {
      opts.onToolEnd?.(
        { name: 'create_memory', arguments: '{"content":"hello world"}' },
        { content: 'memory-id', isError: false, durationMs: 12 }
      );
      opts.onToolEnd?.(
        { name: 'fetch_url', arguments: '{"url":"x"}' },
        { content: 'ENOTFOUND', isError: true, durationMs: 30 }
      );
      return { ok: true, value: { content: 'ok', usage: null } };
    });

    const result = (await getEngine().processMessage({ message: 'run' })) as {
      toolCalls?: unknown[];
    };
    expect(result.toolCalls).toEqual([
      {
        tool: 'create_memory',
        durationMs: 12,
        success: true,
        argsPreview: '{"content":"hello world"}',
      },
      {
        tool: 'fetch_url',
        durationMs: 30,
        success: false,
        argsPreview: '{"url":"x"}',
        errorPreview: 'ENOTFOUND',
      },
    ]);
  });

  it('truncates long tool argument previews to ~500 chars', async () => {
    initRunner();

    type OnToolEndCb = (
      tc: { name: string; arguments: string },
      result: { content: string; isError: boolean; durationMs: number }
    ) => void;
    const longArgs = 'x'.repeat(2000);
    mockChat.mockImplementation(async (_msg: string, opts: { onToolEnd?: OnToolEndCb }) => {
      opts.onToolEnd?.(
        { name: 't', arguments: longArgs },
        { content: '', isError: false, durationMs: 1 }
      );
      return { ok: true, value: { content: 'ok', usage: null } };
    });

    const result = (await getEngine().processMessage({ message: 'run' })) as {
      toolCalls?: { argsPreview?: string }[];
    };
    expect(result.toolCalls).toHaveLength(1);
    // Preview is truncated to 500 chars + the ellipsis sentinel
    expect(result.toolCalls![0]!.argsPreview!.length).toBe(501);
    expect(result.toolCalls![0]!.argsPreview!.endsWith('…')).toBe(true);
  });

  it('omits toolCalls in result when no tools were called', async () => {
    initRunner();
    mockChat.mockResolvedValue({ ok: true, value: { content: 'ok', usage: null } });

    const result = (await getEngine().processMessage({ message: 'no tools needed' })) as {
      toolCalls?: unknown;
    };

    expect(result.toolCalls).toBeUndefined();
  });

  it('prepends a relevant-memories section when injectRelevantMemories=true and hits exist', async () => {
    initRunner();
    mockHybridSearch.mockResolvedValueOnce([
      { content: 'User prefers brevity.', score: 0.9, matchType: 'vector' },
      { content: 'Last week the deploy failed at step 4.', score: 0.7, matchType: 'fts' },
    ]);
    let observedMessage = '';
    mockChat.mockImplementation((msg: string) => {
      observedMessage = msg;
      return Promise.resolve({ ok: true, value: { content: 'ok', usage: null } });
    });

    await getEngine().processMessage({
      agentId: 'soul-agent-7',
      message: 'review the last deploy and summarise',
      context: { injectRelevantMemories: true },
    });

    expect(mockHybridSearch).toHaveBeenCalledWith(
      'soul-agent-7',
      'review the last deploy and summarise',
      { limit: 5 }
    );
    expect(observedMessage).toContain('## Relevant memories (from recall)');
    expect(observedMessage).toContain('- User prefers brevity.');
    expect(observedMessage).toContain('- Last week the deploy failed at step 4.');
    // Memory block precedes the original task prompt
    expect(observedMessage.indexOf('## Relevant memories')).toBeLessThan(
      observedMessage.indexOf('review the last deploy')
    );
  });

  it('does not call hybridSearch when injectRelevantMemories is not set', async () => {
    initRunner();
    mockHybridSearch.mockClear();
    mockChat.mockResolvedValue({ ok: true, value: { content: 'ok', usage: null } });

    await getEngine().processMessage({ message: 'a regular task' });

    expect(mockHybridSearch).not.toHaveBeenCalled();
  });

  it('skips recall when task prompt is too short', async () => {
    initRunner();
    mockHybridSearch.mockClear();
    mockChat.mockResolvedValue({ ok: true, value: { content: 'ok', usage: null } });

    await getEngine().processMessage({
      message: 'go',
      context: { injectRelevantMemories: true },
    });

    expect(mockHybridSearch).not.toHaveBeenCalled();
  });

  it('omits the memory section when hybridSearch returns no hits', async () => {
    initRunner();
    mockHybridSearch.mockResolvedValueOnce([]);
    let observedMessage = '';
    mockChat.mockImplementation((msg: string) => {
      observedMessage = msg;
      return Promise.resolve({ ok: true, value: { content: 'ok', usage: null } });
    });

    await getEngine().processMessage({
      message: 'do this important thing',
      context: { injectRelevantMemories: true },
    });

    expect(observedMessage).not.toContain('Relevant memories');
    expect(observedMessage).toContain('do this important thing');
  });

  it('soft-fails when hybridSearch throws (recall miss never breaks heartbeat)', async () => {
    initRunner();
    mockHybridSearch.mockRejectedValueOnce(new Error('vector store offline'));
    let observedMessage = '';
    mockChat.mockImplementation((msg: string) => {
      observedMessage = msg;
      return Promise.resolve({ ok: true, value: { content: 'ok', usage: null } });
    });

    const result = await getEngine().processMessage({
      message: 'do this important thing',
      context: { injectRelevantMemories: true },
    });

    expect(observedMessage).not.toContain('Relevant memories');
    expect((result as { content: string }).content).toBe('ok');
  });
});

// ---------------------------------------------------------------------------
// event bus adapter (createEventBusAdapter)
// ---------------------------------------------------------------------------

describe('event bus adapter', () => {
  it('calls getEventSystem().emit with event, source, and payload (H5 fix)', () => {
    initRunner();
    captured.eventBus.emit('soul.heartbeat.started', { agentId: 'a1' });
    expect(mockEmit).toHaveBeenCalledWith('soul.heartbeat.started', 'soul-heartbeat', {
      agentId: 'a1',
    });
  });

  it('does not throw when getEventSystem throws', () => {
    initRunner();
    mockGetEventSystem.mockImplementationOnce(() => {
      throw new Error('event system not ready');
    });
    expect(() => captured.eventBus.emit('test', {})).not.toThrow();
  });

  it('each new runner creation receives a fresh event bus adapter', () => {
    getHeartbeatRunner();
    const bus1 = captured.eventBus;
    resetHeartbeatRunner();
    getHeartbeatRunner();
    const bus2 = captured.eventBus;
    expect(bus1).not.toBe(bus2);
  });
});
