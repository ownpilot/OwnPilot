/**
 * Claw Runner Tests
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ClawConfig, ClawSession } from '@ownpilot/core/services/claw';

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

const {
  mockChat,
  mockGetEventSystem,
  mockLLMRouter,
  mockRegisterGatewayTools,
  mockRegisterDynamicTools,
  mockRegisterPluginTools,
  mockRegisterExtensionTools,
  mockRegisterMcpTools,
  mockGetSessionWorkspaceFiles,
  mockGetSessionWorkspacePath,
} = vi.hoisted(() => {
  const mockChat = vi
    .fn()
    .mockImplementation((_msg: string, opts?: { onToolEnd?: (...args: unknown[]) => unknown }) => {
      if (opts?.onToolEnd) {
        opts.onToolEnd(
          { name: 'search_web', arguments: '{"query":"test"}' },
          { content: 'found', isError: false, durationMs: 100 }
        );
      }
      return Promise.resolve({
        ok: true,
        value: {
          id: 'resp-1',
          content: 'Cycle complete',
          finishReason: 'stop',
          usage: { promptTokens: 300, completionTokens: 80, totalTokens: 380 },
          model: 'gpt-4o-mini',
          createdAt: new Date(),
        },
      });
    });

  const mockGetEventSystem = vi.fn(() => ({
    emit: vi.fn(),
    on: vi.fn(() => vi.fn()),
    hooks: { tap: vi.fn(), tapAny: vi.fn(() => vi.fn()) },
    scoped: vi.fn(() => ({
      emit: vi.fn(),
      on: vi.fn(() => vi.fn()),
      off: vi.fn(),
      hooks: { tap: vi.fn(), tapAny: vi.fn(() => vi.fn()) },
    })),
  }));

  const mockLLMRouter = {
    pick: vi.fn().mockResolvedValue({ provider: 'openai', model: 'gpt-4o-mini' }),
    getContextWindow: vi.fn().mockReturnValue(128_000),
    getMaxOutput: vi.fn().mockReturnValue(8192),
    computeMemoryMaxTokens: vi.fn().mockReturnValue(96_000),
    calculateCost: vi.fn().mockReturnValue(0),
  };

  return {
    mockChat,
    mockGetEventSystem,
    mockLLMRouter,
    mockRegisterGatewayTools: vi.fn(),
    mockRegisterDynamicTools: vi.fn().mockResolvedValue([]),
    mockRegisterPluginTools: vi.fn().mockReturnValue([]),
    mockRegisterExtensionTools: vi.fn().mockReturnValue([]),
    mockRegisterMcpTools: vi.fn().mockReturnValue([]),
    mockGetSessionWorkspaceFiles: vi.fn().mockReturnValue([]),
    mockGetSessionWorkspacePath: vi.fn((id: string) => `/srv/data/workspaces/${id}`),
  };
});

vi.mock('@ownpilot/core/agent', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    Agent: class MockAgent {
      chat = mockChat;
      setPreflightCompactor = vi.fn();
      reset = vi.fn();
    },
    ToolRegistry: class MockToolRegistry {
      setConfigCenter = vi.fn();
      setWorkspaceDir = vi.fn();
      register = vi.fn();
      has = vi.fn(() => true);
      get = vi.fn();
      getAll = vi.fn(() => []);
      clear = vi.fn();
    },
    registerAllTools: vi.fn(),
  };
});

vi.mock('@ownpilot/core/events', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, getEventSystem: (...args: unknown[]) => mockGetEventSystem(...args) };
});

vi.mock('@ownpilot/core/services', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    getErrorMessage: (e: unknown) => String(e instanceof Error ? e.message : e),
    // ClawRunner now takes a RuntimeContext bundle in its constructor
    // (defaulting to getRuntimeContext()). Provide a fully-stubbed bundle
    // so the test never touches the real capability registry. Tests that
    // want to assert on specific calls can pass their own runtime arg to
    // `new ClawRunner(config, runtime)`.
    getLLMRouter: () => mockLLMRouter,
    getConfigCenter: () => ({ getApiKey: vi.fn(), getFieldValue: vi.fn() }),
    getPermissionGate: () => ({
      check: vi.fn().mockResolvedValue({ type: 'allow' }),
    }),
    getMemoryService: () => ({
      listMemories: vi.fn().mockResolvedValue([]),
      createMemory: vi.fn(),
      searchMemories: vi.fn().mockResolvedValue([]),
    }),
    getAuditService: () => ({
      logRequest: vi.fn(),
      logAudit: vi.fn(),
      queryLogs: vi.fn().mockResolvedValue([]),
      getStats: vi.fn(),
    }),
    getRuntimeContext: () => ({
      llm: mockLLMRouter,
      channels: { send: vi.fn(), listChannels: vi.fn(() => []) },
      config: { getApiKey: vi.fn(), getFieldValue: vi.fn() },
      events: mockGetEventSystem(),
      permissions: { check: vi.fn().mockResolvedValue({ type: 'allow' }) },
      memory: {
        listMemories: vi.fn().mockResolvedValue([]),
        createMemory: vi.fn(),
        searchMemories: vi.fn().mockResolvedValue([]),
      },
      audit: {
        logRequest: vi.fn(),
        logAudit: vi.fn(),
        queryLogs: vi.fn().mockResolvedValue([]),
        getStats: vi.fn(),
      },
    }),
  };
});

vi.mock('../../db/repositories/index.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  modelConfigsRepo: { getUserProviderConfig: async () => null, getProvider: async () => null },
}));
vi.mock('../agent/cache.js', () => ({
  getProviderApiKey: vi.fn().mockResolvedValue('sk-test-key'),
  loadProviderConfig: vi.fn().mockReturnValue(null),
  NATIVE_PROVIDERS: new Set(['openai', 'anthropic']),
  resolveContextWindow: vi.fn().mockReturnValue(128000),
  resolveMaxOutput: vi.fn().mockReturnValue(8192),
  computeMemoryMaxTokens: vi.fn().mockReturnValue(96000),
}));

vi.mock('../llm/model-routing.js', () => ({
  resolveForProcess: vi.fn().mockResolvedValue({ provider: 'openai', model: 'gpt-4o-mini' }),
}));

vi.mock('../../routes/agent-tools.js', () => ({
  registerGatewayTools: mockRegisterGatewayTools,
  registerDynamicTools: mockRegisterDynamicTools,
  registerPluginTools: mockRegisterPluginTools,
  registerExtensionTools: mockRegisterExtensionTools,
  registerMcpTools: mockRegisterMcpTools,
}));

vi.mock('../../config/defaults.js', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    AGENT_DEFAULT_MAX_TOKENS: 8192,
    AGENT_DEFAULT_TEMPERATURE: 0.7,
  };
});

const mockBuildEnhancedSystemPrompt = vi.fn().mockResolvedValue({
  prompt: 'enhanced prompt with memories',
  stats: { memoriesUsed: 3, goalsUsed: 2 },
});

vi.mock('../../assistant/orchestrator.js', () => ({
  buildEnhancedSystemPrompt: mockBuildEnhancedSystemPrompt,
}));

vi.mock('../../workspace/file-workspace.js', () => ({
  getSessionWorkspaceFiles: mockGetSessionWorkspaceFiles,
  getSessionWorkspacePath: mockGetSessionWorkspacePath,
  readSessionWorkspaceFile: vi.fn(() => null),
}));

const mockSoulsGetById = vi.fn();
const makeSoul = (overrides: object = {}) => ({
  id: 'soul-1',
  identity: {
    name: 'Scout',
    emoji: '🔍',
    role: 'Trend Researcher',
    personality: 'Curious',
    voice: { tone: 'analytical', language: 'en' },
    boundaries: ['Never fabricate sources'],
  },
  purpose: { mission: 'Watch trends', goals: [], expertise: [], toolPreferences: [] },
  autonomy: { level: 3, allowedActions: [], blockedActions: [], requiresApproval: [] },
  evolution: { version: 1, learnings: [] },
  updatedAt: new Date(1),
  ...overrides,
});
vi.mock('../../db/repositories/souls.js', () => ({
  getSoulsRepository: () => ({
    getById: mockSoulsGetById,
  }),
}));

vi.mock('../log.js', () => ({
  getLog: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  }),
}));

const { mockSaveAuditEntry, mockSaveAuditBatch } = vi.hoisted(() => ({
  mockSaveAuditEntry: vi.fn().mockResolvedValue(undefined),
  mockSaveAuditBatch: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('../../db/repositories/claws.js', () => ({
  getClawsRepository: () => ({
    saveAuditEntry: mockSaveAuditEntry,
    saveAuditBatch: mockSaveAuditBatch,
  }),
}));

const { mockExtGetEnabledMetadata, mockExtGetById } = vi.hoisted(() => ({
  mockExtGetEnabledMetadata: vi.fn().mockReturnValue([]),
  mockExtGetById: vi.fn().mockReturnValue(null),
}));
vi.mock('../extension/service.js', () => ({
  getExtensionService: () => ({
    getEnabledMetadata: mockExtGetEnabledMetadata,
    getById: mockExtGetById,
    getToolDefinitions: () => [],
  }),
}));

const { ClawRunner } = await import('./runner.js');
const { getClawContext } = await import('./context.js');

// ---------------------------------------------------------------------------
// Sample data
// ---------------------------------------------------------------------------

function makeConfig(overrides: Partial<ClawConfig> = {}): ClawConfig {
  return {
    id: 'claw-1',
    userId: 'user-1',
    name: 'Research Claw',
    mission: 'Research market trends',
    mode: 'continuous',
    allowedTools: [],
    limits: {
      maxTurnsPerCycle: 20,
      maxToolCallsPerCycle: 100,
      maxCyclesPerHour: 30,
      cycleTimeoutMs: 300000,
    },
    autoStart: false,
    depth: 0,
    sandbox: 'auto',
    createdBy: 'user',
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

function makeSession(overrides: Partial<ClawSession> = {}): ClawSession {
  return {
    config: makeConfig(),
    state: 'running',
    cyclesCompleted: 0,
    totalToolCalls: 0,
    totalCostUsd: 0,
    lastCycleAt: null,
    lastCycleDurationMs: null,
    lastCycleError: null,
    startedAt: new Date(),
    stoppedAt: null,
    persistentContext: {},
    inbox: [],
    artifacts: [],
    pendingEscalation: null,
    consecutiveErrors: 0,
    recentFailures: [],
    tasks: [],
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('ClawRunner', () => {
  let runner: InstanceType<typeof ClawRunner>;

  beforeEach(() => {
    vi.clearAllMocks();
    runner = new ClawRunner(makeConfig());
  });

  describe('runCycle', () => {
    it('executes a successful cycle and returns result', async () => {
      const session = makeSession();
      const result = await runner.runCycle(session);

      expect(result.success).toBe(true);
      expect(result.toolCalls).toHaveLength(1);
      expect(result.toolCalls[0].tool).toBe('search_web');
      expect(result.outputMessage).toBe('Cycle complete');
      expect(result.durationMs).toBeGreaterThanOrEqual(0);
      expect(result.tokensUsed).toEqual({ prompt: 300, completion: 80 });
    });

    it('returns error result on failure', async () => {
      mockChat.mockRejectedValueOnce(new Error('Provider unavailable'));

      const result = await runner.runCycle(makeSession());

      expect(result.success).toBe(false);
      expect(result.error).toBe('Provider unavailable');
      expect(result.toolCalls).toHaveLength(0);
    });

    it('includes inbox messages in cycle message', async () => {
      const session = makeSession({ inbox: ['Please check task #42'] });
      await runner.runCycle(session);

      const chatArg = mockChat.mock.calls[0][0] as string;
      expect(chatArg).toContain('Inbox Messages');
      expect(chatArg).toContain('Please check task #42');
    });

    it('includes persistent context in cycle message', async () => {
      const session = makeSession({ persistentContext: { lastUrl: 'https://example.com' } });
      await runner.runCycle(session);

      const chatArg = mockChat.mock.calls[0][0] as string;
      expect(chatArg).toContain('Working Memory');
      expect(chatArg).toContain('lastUrl');
    });

    it('includes artifact count when artifacts exist', async () => {
      const session = makeSession({ artifacts: ['art-1', 'art-2'] });
      await runner.runCycle(session);

      const chatArg = mockChat.mock.calls[0][0] as string;
      expect(chatArg).toContain('Published Artifacts: 2');
    });

    it('includes cost in cycle message', async () => {
      const session = makeSession({ totalCostUsd: 0.0523 });
      await runner.runCycle(session);

      const chatArg = mockChat.mock.calls[0][0] as string;
      expect(chatArg).toContain('$0.0523');
    });

    it('surfaces session.nextIntent at the top of the prompt and clears it after rendering', async () => {
      const session = makeSession({
        nextIntent: 'Re-run failing test with --grep auth.race to isolate',
      });
      await runner.runCycle(session);

      const chatArg = mockChat.mock.calls[0][0] as string;
      expect(chatArg).toContain('Continuing from last cycle');
      expect(chatArg).toContain('Re-run failing test with --grep auth.race to isolate');
      // Auto-clear so a stale intent can never linger past one cycle.
      expect(session.nextIntent).toBeUndefined();
    });

    it('does NOT render the continuation block when nextIntent is unset', async () => {
      await runner.runCycle(makeSession());
      const chatArg = mockChat.mock.calls[0][0] as string;
      expect(chatArg).not.toContain('Continuing from last cycle');
    });

    it('renders the structured task plan when session.tasks is non-empty', async () => {
      const session = makeSession({
        tasks: [
          {
            id: 't1',
            title: 'Audit codebase',
            status: 'in_progress',
            createdAt: '2026-05-28T10:00:00.000Z',
            updatedAt: '2026-05-28T10:00:00.000Z',
          },
          {
            id: 't2',
            title: 'Write fix',
            status: 'blocked',
            notes: 'waiting on PR review',
            createdAt: '2026-05-28T10:00:00.000Z',
            updatedAt: '2026-05-28T10:00:00.000Z',
          },
        ],
      });
      await runner.runCycle(session);

      const chatArg = mockChat.mock.calls[0][0] as string;
      expect(chatArg).toContain('## Plan');
      expect(chatArg).toContain('[t1] Audit codebase');
      expect(chatArg).toContain('[t2] Write fix');
      expect(chatArg).toContain('waiting on PR review');
      // Status badges should appear next to each task.
      expect(chatArg).toMatch(/▶.*Audit codebase/);
      expect(chatArg).toMatch(/⛔.*Write fix/);
    });

    it('omits the Plan block when there are no structured tasks', async () => {
      await runner.runCycle(makeSession({ tasks: [] }));

      const chatArg = mockChat.mock.calls[0][0] as string;
      expect(chatArg).not.toContain('## Plan');
    });

    it('renders Focus line for the single in_progress task', async () => {
      await runner.runCycle(
        makeSession({
          tasks: [
            {
              id: 't1',
              title: 'Audit',
              status: 'in_progress',
              cyclesInProgress: 2,
              createdAt: 'x',
              updatedAt: 'x',
            },
            { id: 't2', title: 'Fix', status: 'pending', createdAt: 'x', updatedAt: 'x' },
          ],
        })
      );
      const chatArg = mockChat.mock.calls[0][0] as string;
      expect(chatArg).toContain('**Focus**: [t1] Audit');
      expect(chatArg).toContain('(2 cycles)');
      expect(chatArg).not.toContain('STALLED');
    });

    it('renders STALLED banner when an in_progress task crosses the threshold', async () => {
      await runner.runCycle(
        makeSession({
          tasks: [
            {
              id: 't1',
              title: 'Audit',
              status: 'in_progress',
              cyclesInProgress: 6, // > CLAW_TASK_STALL_THRESHOLD (5)
              createdAt: 'x',
              updatedAt: 'x',
            },
          ],
        })
      );
      const chatArg = mockChat.mock.calls[0][0] as string;
      expect(chatArg).toContain('STALLED');
      expect(chatArg).toContain('6 cycles');
      expect(chatArg).toMatch(/⚠STALL/);
    });

    it('renders successCriteria next to the focused task', async () => {
      await runner.runCycle(
        makeSession({
          tasks: [
            {
              id: 't1',
              title: 'Add login',
              status: 'in_progress',
              cyclesInProgress: 1,
              successCriteria: 'POST /login returns 200 with jwt',
              createdAt: 'x',
              updatedAt: 'x',
            },
          ],
        })
      );
      const chatArg = mockChat.mock.calls[0][0] as string;
      expect(chatArg).toContain('success criteria: POST /login returns 200 with jwt');
    });

    it('renders evidence next to completed tasks and a hint when missing', async () => {
      await runner.runCycle(
        makeSession({
          tasks: [
            {
              id: 't1',
              title: 'With proof',
              status: 'completed',
              evidence: 'tests green 412/412',
              createdAt: 'x',
              updatedAt: 'x',
            },
            {
              id: 't2',
              title: 'Without proof',
              status: 'completed',
              createdAt: 'x',
              updatedAt: 'x',
            },
          ],
        })
      );
      const chatArg = mockChat.mock.calls[0][0] as string;
      expect(chatArg).toContain('evidence: tests green 412/412');
      expect(chatArg).toContain('none recorded');
    });

    it('renders Budget remaining when totalBudgetUsd is configured', async () => {
      const customRunner = new ClawRunner(
        makeConfig({ limits: { ...makeConfig().limits, totalBudgetUsd: 1.0 } })
      );
      await customRunner.runCycle(makeSession({ totalCostUsd: 0.25 }));
      const chatArg = mockChat.mock.calls[0][0] as string;
      expect(chatArg).toContain('Budget remaining: $0.7500 of $1.0000');
      expect(chatArg).toContain('25% used');
    });

    it('does NOT render Budget remaining when no budget is set', async () => {
      await runner.runCycle(makeSession({ totalCostUsd: 0.25 }));
      const chatArg = mockChat.mock.calls[0][0] as string;
      expect(chatArg).not.toContain('Budget remaining');
    });

    it('renders Cycles remaining when stopCondition is max_cycles:N', async () => {
      const customRunner = new ClawRunner(makeConfig({ stopCondition: 'max_cycles:10' }));
      await customRunner.runCycle(makeSession({ cyclesCompleted: 7 }));
      const chatArg = mockChat.mock.calls[0][0] as string;
      expect(chatArg).toContain('Cycles remaining: 3 of 10');
    });

    it('renders plan_complete reminder when configured', async () => {
      const customRunner = new ClawRunner(makeConfig({ stopCondition: 'plan_complete' }));
      await customRunner.runCycle(
        makeSession({
          tasks: [{ id: 't1', title: 'A', status: 'pending', createdAt: 'x', updatedAt: 'x' }],
        })
      );
      const chatArg = mockChat.mock.calls[0][0] as string;
      expect(chatArg).toContain('Stop condition: plan_complete');
      expect(chatArg).toContain('completed or blocked');
    });

    it('renders "Focus: none" hint when no task is in_progress but pending tasks exist', async () => {
      await runner.runCycle(
        makeSession({
          tasks: [
            { id: 't1', title: 'A', status: 'pending', createdAt: 'x', updatedAt: 'x' },
            { id: 't2', title: 'B', status: 'pending', createdAt: 'x', updatedAt: 'x' },
          ],
        })
      );
      const chatArg = mockChat.mock.calls[0][0] as string;
      expect(chatArg).toContain('**Focus**: none');
    });

    it('does NOT inject REFLECTION REQUIRED block below the threshold', async () => {
      // Below threshold (default is 2) — 0 and 1 should not trigger reflection.
      const session = makeSession({ consecutiveErrors: 1, recentFailures: [] });
      await runner.runCycle(session);

      const chatArg = mockChat.mock.calls[0][0] as string;
      expect(chatArg).not.toContain('REFLECTION REQUIRED');
    });

    it('injects REFLECTION REQUIRED block at or above the threshold with recent failures', async () => {
      const session = makeSession({
        consecutiveErrors: 2,
        recentFailures: [
          {
            cycleNumber: 4,
            at: '2026-05-28T10:00:00.000Z',
            error: 'rate-limited',
            toolErrors: [{ tool: 'browser_open', error: 'ENOENT chromium' }],
          },
          {
            cycleNumber: 5,
            at: '2026-05-28T10:01:00.000Z',
            error: null,
            toolErrors: [{ tool: 'http_get', error: '503 Service Unavailable' }],
          },
        ],
      });
      await runner.runCycle(session);

      const chatArg = mockChat.mock.calls[0][0] as string;
      expect(chatArg).toContain('REFLECTION REQUIRED');
      expect(chatArg).toContain('You have failed 2 consecutive cycles');
      expect(chatArg).toContain('rate-limited');
      expect(chatArg).toContain('browser_open');
      expect(chatArg).toContain('ENOENT chromium');
      expect(chatArg).toContain('http_get');
      expect(chatArg).toContain('503 Service Unavailable');
      // Must instruct the agent to change strategy, not just retry.
      expect(chatArg).toMatch(/DIFFERENT strategy/i);
      // Must explicitly tell the agent to escalate when stuck.
      expect(chatArg).toContain('claw_request_escalation');
    });

    it('resets the cached agent between cycles to bound conversation history', async () => {
      // First cycle creates the agent, second should reuse + reset it.
      const session = makeSession();
      await runner.runCycle(session);
      const cachedAgent = (runner as unknown as { agent: { reset?: () => void } }).agent;
      expect(cachedAgent).toBeDefined();
      expect(cachedAgent?.reset).toBeDefined();

      await runner.runCycle(session);
      expect((cachedAgent?.reset as ReturnType<typeof vi.fn>).mock.calls.length).toBe(1);

      await runner.runCycle(session);
      expect((cachedAgent?.reset as ReturnType<typeof vi.fn>).mock.calls.length).toBe(2);
    });

    it('does not reset on the very first cycle (fresh agent)', async () => {
      await runner.runCycle(makeSession());
      const cachedAgent = (runner as unknown as { agent: { reset: ReturnType<typeof vi.fn> } })
        .agent;
      // Reset should not have been called on cycle 1 because the agent was
      // just created — only between cycles.
      expect(cachedAgent.reset.mock.calls.length).toBe(0);
    });
  });

  describe('system prompt', () => {
    it('includes claw capabilities section', async () => {
      await runner.runCycle(makeSession());

      const basePromptArg = mockBuildEnhancedSystemPrompt.mock.calls[0][0] as string;
      expect(basePromptArg).toContain('Claw Tools');
      expect(basePromptArg).toContain('claw_install_package');
      expect(basePromptArg).toContain('claw_run_script');
      expect(basePromptArg).toContain('claw_create_tool');
      expect(basePromptArg).toContain('claw_spawn_subclaw');
      expect(basePromptArg).toContain('claw_publish_artifact');
      expect(basePromptArg).toContain('claw_request_escalation');
    });

    it('injects relevant learned skills into the system prompt', async () => {
      mockExtGetEnabledMetadata.mockReturnValue([
        {
          id: 'claw-learned-market-trends',
          name: 'claw-learned-market-trends',
          description: 'research market trends and summarize findings',
          format: 'agentskills',
          toolNames: [],
          keywords: ['claw-learned', 'claw-9'],
        },
      ]);
      mockExtGetById.mockReturnValue({
        manifest: { instructions: '## Procedure\n1. search the web for trends' },
      });

      // makeConfig mission is "Research market trends" — overlaps the skill.
      runner = new ClawRunner(makeConfig());
      await runner.runCycle(makeSession());

      const basePromptArg = mockBuildEnhancedSystemPrompt.mock.calls[0][0] as string;
      expect(basePromptArg).toContain('Learned Skills');
      expect(basePromptArg).toContain('claw-learned-market-trends');
      expect(basePromptArg).toContain('search the web for trends');
    });

    it('omits the learned-skills section when none match', async () => {
      mockExtGetEnabledMetadata.mockReturnValue([]);
      runner = new ClawRunner(makeConfig());
      await runner.runCycle(makeSession());
      const basePromptArg = mockBuildEnhancedSystemPrompt.mock.calls[0][0] as string;
      expect(basePromptArg).not.toContain('Learned Skills');
    });

    it('includes workspace info when workspaceId is set', async () => {
      // Workspace tree now refreshes per cycle (in cycle message), not in the
      // cached system prompt. The system prompt only mentions the workspace ID
      // and points at the per-cycle listing.
      mockGetSessionWorkspaceFiles.mockReturnValue([
        { name: 'script.py', isDirectory: false, size: 120 },
      ]);

      runner = new ClawRunner(makeConfig({ workspaceId: 'ws-abc' }));
      await runner.runCycle(makeSession());

      const basePromptArg = mockBuildEnhancedSystemPrompt.mock.calls[0][0] as string;
      expect(basePromptArg).toContain('Workspace');
      expect(basePromptArg).toContain('ws-abc');

      const cycleArg = mockChat.mock.calls[0][0] as string;
      expect(cycleArg).toContain('Workspace Files');
      expect(cycleArg).toContain('script.py');
    });

    it('handles empty workspace gracefully', async () => {
      mockGetSessionWorkspaceFiles.mockReturnValueOnce([]);

      runner = new ClawRunner(makeConfig({ workspaceId: 'ws-empty' }));
      await runner.runCycle(makeSession());

      const basePromptArg = mockBuildEnhancedSystemPrompt.mock.calls[0][0] as string;
      expect(basePromptArg).toContain('Workspace');
      expect(basePromptArg).toContain('.claw/ Files');
    });

    it('resolves workspaceId to a directory and scopes file tools to it', async () => {
      mockGetSessionWorkspacePath.mockClear();
      runner = new ClawRunner(makeConfig({ workspaceId: 'ws-boundary' }));
      await runner.runCycle(makeSession());

      expect(mockGetSessionWorkspacePath).toHaveBeenCalledWith('ws-boundary');
    });

    it('does not resolve a workspace directory when no workspaceId is configured', async () => {
      mockGetSessionWorkspacePath.mockClear();
      runner = new ClawRunner(makeConfig({ workspaceId: undefined }));
      await runner.runCycle(makeSession());

      expect(mockGetSessionWorkspacePath).not.toHaveBeenCalled();
    });

    it('includes coding agent info when configured', async () => {
      runner = new ClawRunner(makeConfig({ codingAgentProvider: 'claude-code' }));
      await runner.runCycle(makeSession());

      const basePromptArg = mockBuildEnhancedSystemPrompt.mock.calls[0][0] as string;
      expect(basePromptArg).toContain('coding agents');
      expect(basePromptArg).toContain('claude-code');
    });

    it('includes parent context for subclaws', async () => {
      runner = new ClawRunner(makeConfig({ parentClawId: 'claw-parent', depth: 2 }));
      await runner.runCycle(makeSession());

      const basePromptArg = mockBuildEnhancedSystemPrompt.mock.calls[0][0] as string;
      expect(basePromptArg).toContain('SubClaw');
      expect(basePromptArg).toContain('depth 2');
      expect(basePromptArg).toContain('claw-parent');
    });

    it('includes single-shot mode notice', async () => {
      runner = new ClawRunner(makeConfig({ mode: 'single-shot' }));
      await runner.runCycle(makeSession());

      const basePromptArg = mockBuildEnhancedSystemPrompt.mock.calls[0][0] as string;
      expect(basePromptArg).toContain('Single-Shot');
    });

    it('includes stop condition when set', async () => {
      runner = new ClawRunner(makeConfig({ stopCondition: 'max_cycles:50' }));
      await runner.runCycle(makeSession());

      const basePromptArg = mockBuildEnhancedSystemPrompt.mock.calls[0][0] as string;
      expect(basePromptArg).toContain('max_cycles:50');
    });

    it('begins with the identity of the claw', async () => {
      mockSoulsGetById.mockResolvedValue(makeSoul());
      runner = new ClawRunner(makeConfig({ soulId: 'soul-1' }));
      await runner.runCycle(makeSession());

      const prompt = mockBuildEnhancedSystemPrompt.mock.calls[0][0] as string;
      expect(prompt.startsWith('## Who You Are')).toBe(true);
      for (const part of ['Scout', 'Trend Researcher', 'Never fabricate sources', 'Claw Tools']) {
        expect(prompt).toContain(part);
      }
    });

    it('reads the identity for each cycle and takes a change over', async () => {
      runner = new ClawRunner(makeConfig({ soulId: 'soul-1' }));
      mockSoulsGetById.mockResolvedValue(makeSoul());
      await runner.runCycle(makeSession());
      await runner.runCycle(makeSession());
      expect(mockBuildEnhancedSystemPrompt).toHaveBeenCalledTimes(1);

      const changed = makeSoul({ updatedAt: new Date(2) });
      changed.identity.name = 'Radar';
      mockSoulsGetById.mockResolvedValue(changed);
      await runner.runCycle(makeSession());
      expect(mockBuildEnhancedSystemPrompt.mock.calls[1][0]).toContain('Radar');
    });

    it('runs with the model of its identity, unless it has its own', async () => {
      const provider = {
        providerId: 'identity-provider',
        modelId: 'identity-model',
        fallbackProviderId: 'backup',
        fallbackModelId: 'backup-model',
      };
      mockSoulsGetById.mockResolvedValue(makeSoul({ provider }));
      await new ClawRunner(makeConfig({ soulId: 'soul-1' })).runCycle(makeSession());
      expect(mockLLMRouter.pick).toHaveBeenLastCalledWith(
        expect.objectContaining({
          explicitProvider: 'identity-provider',
          explicitModel: 'identity-model',
        })
      );
      const own = makeConfig({ soulId: 'soul-1', provider: 'own', model: 'own-model' });
      await new ClawRunner(own).runCycle(makeSession());
      expect(mockLLMRouter.pick).toHaveBeenLastCalledWith(
        expect.objectContaining({ explicitProvider: 'own', explicitModel: 'own-model' })
      );
    });

    it('does not run without the limits of its identity', async () => {
      runner = new ClawRunner(makeConfig({ soulId: 'soul-1' }));
      mockSoulsGetById.mockResolvedValue(null);
      expect(await runner.runCycle(makeSession())).toMatchObject({
        success: false,
        error: expect.stringContaining('does not exist'),
      });
      mockSoulsGetById.mockRejectedValue(new Error('db down'));
      expect(await runner.runCycle(makeSession())).toMatchObject({ error: 'db down' });
      expect(mockChat).not.toHaveBeenCalled();
    });
  });

  describe('updateConfig', () => {
    it('updates the config used for subsequent cycles', async () => {
      runner.updateConfig(makeConfig({ name: 'Updated Claw' }));
      await runner.runCycle(makeSession());

      const basePromptArg = mockBuildEnhancedSystemPrompt.mock.calls[0][0] as string;
      expect(basePromptArg).toContain('Updated Claw');
    });
  });

  describe('enhanced prompt fallback', () => {
    it('uses base prompt when enhanced prompt fails', async () => {
      mockBuildEnhancedSystemPrompt.mockRejectedValueOnce(new Error('DB offline'));

      const result = await runner.runCycle(makeSession());
      expect(result.success).toBe(true);
    });
  });
});

describe('ClawRunner autonomy guardrail', () => {
  const fullPolicy = {
    allowSelfModify: false,
    allowSubclaws: true,
    requireEvidence: false,
    destructiveActionPolicy: 'block' as const,
    filesystemScopes: [],
  };

  type Guard = (tc: {
    id: string;
    name: string;
    arguments: string;
  }) => Promise<{ approved: boolean; reason?: string }>;

  function makeRuntime(checkImpl: ReturnType<typeof vi.fn>) {
    return {
      llm: mockLLMRouter,
      permissions: { check: checkImpl },
    } as never;
  }

  /**
   * Run one cycle and push each probe through the guardrail WHILE the cycle's
   * chat is in flight (the guardrail only approves calls of its own cycle).
   */
  async function probeGuard(
    config: ClawConfig,
    check: ReturnType<typeof vi.fn>,
    probes: Array<{ name: string; arguments: string }>
  ) {
    const decisions: Array<{ approved: boolean; reason?: string }> = [];
    let guard: Guard | undefined;
    mockChat.mockImplementationOnce(async (_m: string, opts?: { onBeforeToolCall?: Guard }) => {
      guard = opts?.onBeforeToolCall;
      for (const [i, p] of probes.entries()) {
        decisions.push(await guard!({ id: `t${i}`, ...p }));
      }
      return { ok: true, value: { content: 'done' } };
    });
    const runner = new ClawRunner(config, makeRuntime(check));
    await runner.runCycle(makeSession({ config }));
    expect(guard).toBeTypeOf('function');
    return { decisions, guard: guard! };
  }

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('ALWAYS installs a guardrail, applying the safe default policy when none is configured', async () => {
    // Recurring-class fix: a policy-less claw used to run every tool UNGATED
    // (onBeforeToolCall undefined). The guardrail is now always installed and
    // threads DEFAULT_CLAW_AUTONOMY_POLICY (block destructive + self-modify).
    const check = vi.fn().mockResolvedValue({ type: 'allow' });
    const config = makeConfig(); // no autonomyPolicy
    await probeGuard(config, check, [{ name: 'core.delete_file', arguments: '{"path":"/x"}' }]);

    expect(check).toHaveBeenCalledWith(
      expect.objectContaining({
        tool: 'core.delete_file',
        context: expect.objectContaining({
          actorType: 'claw',
          autonomyPolicy: expect.objectContaining({
            destructiveActionPolicy: 'block',
            allowSelfModify: false,
          }),
        }),
      })
    );
  });

  it('passes a guardrail that denies a blocked destructive tool and audits it', async () => {
    const check = vi.fn().mockResolvedValue({
      type: 'deny',
      reason: 'Destructive action "delete_file" blocked by autonomy policy',
    });

    const config = makeConfig({ autonomyPolicy: fullPolicy, workspaceId: 'ws-1' });
    const { decisions } = await probeGuard(config, check, [
      { name: 'core.delete_file', arguments: '{"path":"/etc/passwd"}' },
    ]);

    expect(decisions[0]!.approved).toBe(false);
    expect(check).toHaveBeenCalledWith(
      expect.objectContaining({
        tool: 'core.delete_file',
        context: expect.objectContaining({ actorType: 'claw', autonomyPolicy: fullPolicy }),
      })
    );
    // The blocked call is recorded for the operator watcher trail.
    await vi.waitFor(() =>
      expect(mockSaveAuditEntry).toHaveBeenCalledWith(
        expect.objectContaining({
          category: 'blocked',
          success: false,
          toolName: 'core.delete_file',
        })
      )
    );
  });

  it('refuses what its identity may not do, before it asks the gate', async () => {
    mockSoulsGetById.mockResolvedValue(
      makeSoul({
        autonomy: {
          level: 3,
          allowedActions: ['search_web'],
          blockedActions: ['execute_code'],
          requiresApproval: [],
        },
        skillAccess: { allowed: ['good'], blocked: ['bad'] },
      })
    );
    const check = vi.fn().mockResolvedValue({ type: 'allow' });
    const { decisions } = await probeGuard(makeConfig({ soulId: 'soul-1' }), check, [
      { name: 'claw_run_script', arguments: '{}' },
      { name: 'core.add_task', arguments: '{}' },
      { name: 'core.search_web', arguments: '{}' },
      { name: 'claw_plan', arguments: '{}' },
    ]);
    expect(decisions.map((d) => d.approved)).toEqual([false, false, true, true]);
    expect(check).toHaveBeenCalledTimes(2);
    expect(check.mock.calls[0]![0].context).toMatchObject({
      skillAccessAllowed: ['good'],
      skillAccessBlocked: ['bad'],
    });
  });

  it('gives no skill when those of the claw and of its identity have nothing in common', async () => {
    mockSoulsGetById.mockResolvedValue(makeSoul({ skillAccess: { allowed: ['a'], blocked: [] } }));
    const check = vi.fn().mockResolvedValue({ type: 'allow' });
    await probeGuard(makeConfig({ soulId: 'soul-1', skills: ['b'] }), check, [
      { name: 'x', arguments: '{}' },
    ]);
    // Empty would mean all of them.
    expect(check.mock.calls[0]![0].context.skillAccessAllowed).toEqual(['(none)']);
  });

  it('passes a guardrail that approves when the gate allows', async () => {
    const check = vi.fn().mockResolvedValue({ type: 'allow' });
    const config = makeConfig({
      autonomyPolicy: { ...fullPolicy, destructiveActionPolicy: 'allow' },
    });
    const { decisions } = await probeGuard(config, check, [
      { name: 'core.read_file', arguments: '{}' },
    ]);

    expect(decisions[0]!.approved).toBe(true);
    expect(mockSaveAuditEntry).not.toHaveBeenCalled();
  });

  // F300: claws run in direct tool mode (every tool advertised), so the claw's
  // allowedTools / skills restriction only binds if the guardrail hands it to
  // the gate. It used to pass neither, so the allowlist was never enforced.
  it('threads the claw allowedTools (plus skill tools) and skills into the gate', async () => {
    const check = vi.fn().mockResolvedValue({ type: 'allow' });
    const config = makeConfig({ allowedTools: ['search_web'], skills: ['ext-a'] });
    await probeGuard(config, check, [{ name: 'core.create_memory', arguments: '{}' }]);

    expect(check).toHaveBeenCalledWith(
      expect.objectContaining({
        tool: 'core.create_memory',
        context: expect.objectContaining({
          allowedTools: ['search_web'],
          skillAccessAllowed: ['ext-a'],
        }),
      })
    );
  });

  it('leaves allowedTools / skillAccessAllowed unset for an unrestricted claw', async () => {
    const check = vi.fn().mockResolvedValue({ type: 'allow' });
    await probeGuard(makeConfig(), check, [{ name: 'core.create_memory', arguments: '{}' }]);

    const ctx = check.mock.calls[0]![0].context;
    expect(ctx.allowedTools).toBeUndefined();
    expect(ctx.skillAccessAllowed).toBeUndefined();
  });

  it('enforces the allowlist end-to-end with the real DefaultPermissionGate', async () => {
    const { DefaultPermissionGate } = await import('../permission/gate.js');
    const gate = new DefaultPermissionGate();
    const check = vi.fn((req) => gate.check(req));
    const config = makeConfig({ allowedTools: ['search_web'] });
    const { decisions } = await probeGuard(config, check, [
      { name: 'core.search_web', arguments: '{"query":"x"}' },
      { name: 'core.create_memory', arguments: '{"content":"x"}' },
    ]);

    expect(decisions.map((d) => d.approved)).toEqual([true, false]);
    expect(decisions[1]!.reason).toMatch(/not in actor's allowed tools/);
  });

  // F301: on timeout / stop the pipeline returns while agent.chat() keeps
  // running. A call from such an orphaned run must not execute, and the next
  // cycle must not reuse (and reset()) the still-busy Agent.
  it('refuses tool calls that arrive after the cycle has ended', async () => {
    const check = vi.fn().mockResolvedValue({ type: 'allow' });
    const { decisions, guard } = await probeGuard(makeConfig(), check, [
      { name: 'core.read_file', arguments: '{}' },
    ]);
    expect(decisions[0]!.approved).toBe(true);

    const late = await guard({ id: 'late', name: 'core.read_file', arguments: '{}' });
    expect(late.approved).toBe(false);
    expect(late.reason).toMatch(/cycle has already ended/);
    expect(check).toHaveBeenCalledTimes(1);
  });

  it('cancels and discards the agent after a failed cycle, rebuilding it for the next one', async () => {
    // The Agent is the MockAgent from this file's vi.mock; give it a cancel().
    const { Agent } = await import('@ownpilot/core/agent');
    const proto = Agent.prototype as unknown as { cancel?: () => void };
    const cancelSpy = vi.fn();
    proto.cancel = cancelSpy;
    try {
      const runner = new ClawRunner(makeConfig(), makeRuntime(vi.fn()));
      mockChat.mockRejectedValueOnce(new Error('Claw cycle timed out after 300000ms'));
      const r1 = await runner.runCycle(makeSession());
      expect(r1.success).toBe(false);
      expect(cancelSpy).toHaveBeenCalledTimes(1);

      const r2 = await runner.runCycle(makeSession());
      expect(r2.success).toBe(true);
      // A fresh agent was built for cycle 2 (createAgent builds the prompt once per agent).
      expect(mockBuildEnhancedSystemPrompt).toHaveBeenCalledTimes(2);

      // Successful cycles keep reusing the cached agent.
      await runner.runCycle(makeSession());
      expect(mockBuildEnhancedSystemPrompt).toHaveBeenCalledTimes(2);
      expect(cancelSpy).toHaveBeenCalledTimes(1);
    } finally {
      delete proto.cancel;
    }
  });
});

// F302: .claw/ directive files are re-read every cycle and appended to by the
// claw itself; unbounded, a grown MEMORY.md exceeds the context window and
// bricks the claw (every cycle fails before it can shrink the file).
describe('ClawRunner .claw/ directive size cap', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('caps an oversized directive file and tells the agent to condense it', async () => {
    const fw = await import('../../workspace/file-workspace.js');
    const memory = '# Memory\n' + '- appended finding from an earlier cycle\n'.repeat(60_000);
    vi.mocked(fw.readSessionWorkspaceFile).mockImplementation((_id: string, p: string) =>
      p === '.claw/MEMORY.md' ? Buffer.from(memory) : null
    );
    try {
      const config = makeConfig({ workspaceId: 'ws-1' });
      await new ClawRunner(config).runCycle(makeSession({ config }));

      const chatArg = mockChat.mock.calls[0]![0] as string;
      expect(memory.length).toBeGreaterThan(2_000_000);
      expect(chatArg.length).toBeLessThan(40_000);
      expect(chatArg).toContain(
        `[... truncated: .claw/MEMORY.md is ${memory.length} characters; only the first 32000 are shown.`
      );
    } finally {
      vi.mocked(fw.readSessionWorkspaceFile).mockImplementation(() => null);
    }
  });

  it('injects a directive file at the cap verbatim', async () => {
    const fw = await import('../../workspace/file-workspace.js');
    const instructions = 'x'.repeat(31_990) + 'TAIL_MARK!';
    vi.mocked(fw.readSessionWorkspaceFile).mockImplementation((_id: string, p: string) =>
      p === '.claw/INSTRUCTIONS.md' ? Buffer.from(instructions) : null
    );
    try {
      const config = makeConfig({ workspaceId: 'ws-1' });
      await new ClawRunner(config).runCycle(makeSession({ config }));

      const chatArg = mockChat.mock.calls[0]![0] as string;
      expect(instructions.length).toBe(32_000);
      expect(chatArg).toContain('TAIL_MARK!');
      expect(chatArg).not.toContain('truncated');
    } finally {
      vi.mocked(fw.readSessionWorkspaceFile).mockImplementation(() => null);
    }
  });

  describe('cost', () => {
    it('is reported for a cancelled cycle, and a late part with the next one', async () => {
      const runner = new ClawRunner(makeConfig());
      const stop = new AbortController();
      let spend!: (usd: number) => void;
      mockChat.mockImplementationOnce(() => {
        spend = getClawContext()!.addCost!;
        spend(0.2);
        stop.abort();
        return new Promise(() => {});
      });
      const cancelled = await runner.runCycle(makeSession(), stop.signal);
      expect(cancelled).toMatchObject({ success: false, costUsd: 0.2 });

      spend(0.1); // the call that was cut off
      expect(await runner.runCycle(makeSession())).toMatchObject({ success: true, costUsd: 0.1 });
    });
  });
});
