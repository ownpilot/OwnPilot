/**
 * Agent Runner Utils Tests
 *
 * Tests for shared utilities used by ClawRunner.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

// ============================================================================
// Hoisted mocks
// ============================================================================

const mockRegisterAllTools = vi.hoisted(() => vi.fn());
const mockGetServiceRegistry = vi.hoisted(() =>
  vi.fn(() => ({
    get: vi.fn(() => ({
      getToolDefinitions: vi.fn(() => [
        { name: 'search', extensionId: 'smart-search', format: 'ownpilot' },
        { name: 'review', extensionId: 'code-review', format: 'agentskills' },
      ]),
    })),
  }))
);
const mockQualifyToolName = vi.hoisted(() =>
  vi.fn((name: string, ns: string, id: string) => `${ns}.${id}.${name}`)
);
const mockCalculateCost = vi.hoisted(() => vi.fn(() => 0.005));
const mockResolveForProcess = vi.hoisted(() =>
  vi.fn(() => ({ provider: 'openai', model: 'gpt-4o' }))
);
const mockDefaultModelForRoutedProvider = vi.hoisted(() =>
  vi.fn(async (provider: string) => `${provider}-default-model`)
);
const mockGetProviderApiKey = vi.hoisted(() => vi.fn(() => 'test-api-key'));
const mockLoadProviderConfig = vi.hoisted(() => vi.fn(() => null));
const mockNativeProviders = vi.hoisted(() => new Set(['openai', 'anthropic']));
const mockRegisterGatewayTools = vi.hoisted(() => vi.fn());
const mockRegisterDynamicTools = vi.hoisted(() => vi.fn());
const mockRegisterPluginTools = vi.hoisted(() => vi.fn());
const mockRegisterExtensionTools = vi.hoisted(() => vi.fn());
const mockRegisterMcpTools = vi.hoisted(() => vi.fn());
const mockGatewayConfigCenter = vi.hoisted(() => ({}));
const mockSetWorkspaceDir = vi.hoisted(() => vi.fn());

// ============================================================================
// Module mocks
// ============================================================================

vi.mock('@ownpilot/core/agent', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@ownpilot/core')>()),
  Agent: vi.fn().mockImplementation(function () {
    return { setPreflightCompactor: vi.fn() };
  }),
}));

vi.mock('@ownpilot/core/tools', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  ToolRegistry: vi.fn().mockImplementation(function () {
    return {
      setConfigCenter: vi.fn(),
      setWorkspaceDir: mockSetWorkspaceDir,
      updateExecutor: vi.fn(),
      get: vi.fn(),
      getDefinitionsByNames: vi.fn(() => []),
    };
  }),
  registerAllTools: mockRegisterAllTools,
  qualifyToolName: mockQualifyToolName,
}));

vi.mock('@ownpilot/core/services', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getServiceRegistry: mockGetServiceRegistry,
  getExtensionService: vi.fn(() => ({
    getToolDefinitions: vi.fn(() => [
      { name: 'search', extensionId: 'smart-search', format: 'ownpilot' },
      { name: 'review', extensionId: 'code-review', format: 'agentskills' },
    ]),
  })),
  getErrorMessage: (e: unknown) => (e instanceof Error ? e.message : String(e)),
  resetServiceRegistrySync: vi.fn(),
  // Cap helpers now live on the LLMRouter capability. Mirror production
  // behavior so the Agent constructor still sees a sensible memory/output
  // budget regardless of which route a runner takes.
  getLLMRouter: () => ({
    pick: vi.fn(),
    getContextWindow: vi.fn(() => 128000),
    getMaxOutput: vi.fn(() => 8192),
    computeMemoryMaxTokens: vi.fn(
      (opts: {
        ctxWindow: number;
        systemPromptTokens: number;
        outputBuffer: number;
        dynamicInjectionReserve?: number;
      }) => {
        const reserve =
          opts.dynamicInjectionReserve ?? Math.min(8192, Math.floor(opts.ctxWindow * 0.25));
        return Math.max(
          1024,
          Math.min(
            Math.floor(opts.ctxWindow * 0.75),
            opts.ctxWindow - opts.systemPromptTokens - reserve - opts.outputBuffer - 1024
          )
        );
      }
    ),
    calculateCost: vi.fn(),
  }),
  // agent-runner-utils now reads ConfigCenter through the capability
  // accessor instead of importing the gateway impl directly.
  getConfigCenter: () => mockGatewayConfigCenter,
}));

vi.mock('@ownpilot/core/costs', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  calculateCost: mockCalculateCost,
}));

vi.mock('../llm/model-routing.js', () => ({
  resolveForProcess: mockResolveForProcess,
  getDefaultModelForRoutedProvider: mockDefaultModelForRoutedProvider,
}));

vi.mock('../../db/repositories/index.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  modelConfigsRepo: { getUserProviderConfig: async () => null, getProvider: async () => null },
}));
vi.mock('./cache.js', () => ({
  getProviderApiKey: mockGetProviderApiKey,
  loadProviderConfig: mockLoadProviderConfig,
  NATIVE_PROVIDERS: mockNativeProviders,
}));

vi.mock('../../tools/overrides/index.js', () => ({ registerToolOverrides: vi.fn() }));

vi.mock('../../tools/agent-tool-registry.js', () => ({
  registerGatewayTools: mockRegisterGatewayTools,
  registerDynamicTools: mockRegisterDynamicTools,
  registerPluginTools: mockRegisterPluginTools,
  registerExtensionTools: mockRegisterExtensionTools,
  registerMcpTools: mockRegisterMcpTools,
}));

vi.mock('../log.js', () => ({
  getLog: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  }),
}));

// BIZ-001: budget pre-spend check in executeAgentPipeline.
const mockCanSpend = vi.hoisted(() => vi.fn());
vi.mock('../usage-tracking.js', () => ({
  checkBudget: mockCanSpend,
}));

// ============================================================================
// Import after mocks
// ============================================================================

import {
  resolveProviderAndModel,
  resolveToolFilter,
  createTimeoutPromise,
  safeParseJson,
  createToolCallCollector,
  buildDateTimeContext,
  calculateExecutionCost,
  registerAllToolSources,
  createConfiguredAgent,
  executeAgentPipeline,
  BudgetExceededError,
} from './runner-utils.js';

// ============================================================================
// Tests
// ============================================================================

describe('agent-runner-utils', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // --------------------------------------------------------------------------
  // resolveProviderAndModel
  // --------------------------------------------------------------------------

  describe('resolveProviderAndModel()', () => {
    it('resolves default provider and model sentinels through the process route', async () => {
      expect(await resolveProviderAndModel('default', 'default', 'pulse')).toMatchObject({
        provider: 'openai',
        model: 'gpt-4o',
      });
    });
    it('resolves the default model sentinel for an explicitly selected provider', async () => {
      expect(await resolveProviderAndModel('anthropic', 'default')).toMatchObject({
        provider: 'anthropic',
        model: 'anthropic-default-model',
      });
    });
    it('preserves an explicit model while resolving the default provider sentinel', async () => {
      expect(await resolveProviderAndModel('default', 'custom-model')).toMatchObject({
        provider: 'openai',
        model: 'custom-model',
      });
    });

    it('returns explicit provider and model when both provided', async () => {
      const result = await resolveProviderAndModel('anthropic', 'claude-3-opus');
      expect(result).toEqual({ provider: 'anthropic', model: 'claude-3-opus' });
      expect(mockResolveForProcess).not.toHaveBeenCalled();
    });

    it('falls back to model routing when provider not specified', async () => {
      const result = await resolveProviderAndModel(undefined, undefined, 'pulse');
      expect(result).toEqual({ provider: 'openai', model: 'gpt-4o' });
      expect(mockResolveForProcess).toHaveBeenCalledWith('pulse');
    });

    it('uses the explicit provider default model, never the routed provider model', async () => {
      // Routed pair is openai/gpt-4o — gpt-4o must not be sent to anthropic.
      const result = await resolveProviderAndModel('anthropic', undefined);
      expect(result.provider).toBe('anthropic');
      expect(result.model).toBe('anthropic-default-model');
      expect(mockDefaultModelForRoutedProvider).toHaveBeenCalledWith('anthropic');
    });

    it('keeps the routed model when the explicit provider equals the routed provider', async () => {
      const result = await resolveProviderAndModel('openai', undefined);
      expect(result).toMatchObject({ provider: 'openai', model: 'gpt-4o' });
      expect(mockDefaultModelForRoutedProvider).not.toHaveBeenCalled();
    });

    it('uses resolved provider with explicit model', async () => {
      const result = await resolveProviderAndModel(undefined, 'custom-model');
      expect(result.provider).toBe('openai'); // from resolver
      expect(result.model).toBe('custom-model');
    });

    it('throws when no provider available', async () => {
      mockResolveForProcess.mockResolvedValueOnce({ provider: null, model: null });
      await expect(resolveProviderAndModel(undefined, undefined)).rejects.toThrow(
        /No AI provider configured/
      );
    });

    it('includes error context in message', async () => {
      mockResolveForProcess.mockResolvedValueOnce({ provider: null, model: null });
      await expect(
        resolveProviderAndModel(undefined, undefined, 'pulse', 'heartbeat')
      ).rejects.toThrow(/for heartbeat/);
    });
  });

  // --------------------------------------------------------------------------
  // resolveToolFilter
  // --------------------------------------------------------------------------

  describe('resolveToolFilter()', () => {
    it('returns undefined when no tools or skills', () => {
      expect(resolveToolFilter(undefined, undefined, 'test')).toBeUndefined();
    });

    it('returns undefined for empty arrays', () => {
      expect(resolveToolFilter([], [], 'test')).toBeUndefined();
    });

    it('returns allowed tools as-is when no skills', () => {
      const result = resolveToolFilter(['tool_a', 'tool_b'], undefined, 'test');
      expect(result).toContain('tool_a');
      expect(result).toContain('tool_b');
    });

    it('resolves skill IDs to qualified tool names', () => {
      const result = resolveToolFilter(undefined, ['smart-search'], 'test');
      expect(result).toContain('ext.smart-search.search');
    });

    it('uses skill namespace for agentskills format', () => {
      const result = resolveToolFilter(undefined, ['code-review'], 'test');
      expect(result).toContain('skill.code-review.review');
    });

    it('merges allowed tools with resolved skills', () => {
      const result = resolveToolFilter(['existing_tool'], ['smart-search'], 'test');
      expect(result).toContain('existing_tool');
      expect(result).toContain('ext.smart-search.search');
    });

    it('handles service registry errors gracefully', () => {
      mockGetServiceRegistry.mockImplementationOnce(() => ({
        get: () => {
          throw new Error('Not registered');
        },
      }));
      const result = resolveToolFilter(undefined, ['some-skill'], 'test');
      expect(result).toBeUndefined();
    });
  });

  // --------------------------------------------------------------------------
  // createTimeoutPromise
  // --------------------------------------------------------------------------

  describe('createTimeoutPromise()', () => {
    it('rejects after timeout', async () => {
      vi.useFakeTimers();
      const { promise } = createTimeoutPromise(1000, 'Test op');
      vi.advanceTimersByTime(1000);
      await expect(promise).rejects.toThrow('Test op timed out after 1000ms');
      vi.useRealTimers();
    });

    it('uses default label', async () => {
      vi.useFakeTimers();
      const { promise } = createTimeoutPromise(500);
      vi.advanceTimersByTime(500);
      await expect(promise).rejects.toThrow('Operation timed out after 500ms');
      vi.useRealTimers();
    });

    it('cancel() prevents the timeout from firing', async () => {
      vi.useFakeTimers();
      const { promise, cancel } = createTimeoutPromise(1000, 'Test');
      cancel();
      vi.advanceTimersByTime(2000);
      // The promise should remain pending forever after cancel — race a
      // tick-based sentinel to confirm it does not reject.
      const sentinel = Promise.resolve('not-rejected');
      const winner = await Promise.race([promise.catch(() => 'rejected'), sentinel]);
      expect(winner).toBe('not-rejected');
      vi.useRealTimers();
    });
  });

  // --------------------------------------------------------------------------
  // safeParseJson
  // --------------------------------------------------------------------------

  describe('safeParseJson()', () => {
    it('parses valid JSON', () => {
      expect(safeParseJson('{"key":"value"}')).toEqual({ key: 'value' });
    });

    it('returns _raw for invalid JSON', () => {
      expect(safeParseJson('not json')).toEqual({ _raw: 'not json' });
    });

    it('returns empty object for empty string', () => {
      expect(safeParseJson('')).toEqual({});
    });
  });

  // --------------------------------------------------------------------------
  // createToolCallCollector
  // --------------------------------------------------------------------------

  describe('createToolCallCollector()', () => {
    it('returns empty toolCalls array', () => {
      const { toolCalls } = createToolCallCollector();
      expect(toolCalls).toEqual([]);
    });

    it('collects tool calls via onToolEnd', () => {
      const { toolCalls, onToolEnd } = createToolCallCollector();

      onToolEnd({ name: 'search_web', arguments: '{"query":"test"}' } as never, {
        content: 'results',
        isError: false,
        durationMs: 150,
      });

      expect(toolCalls).toHaveLength(1);
      expect(toolCalls[0]).toEqual({
        tool: 'search_web',
        args: { query: 'test' },
        result: 'results',
        success: true,
        durationMs: 150,
      });
    });

    it('marks error tool calls as unsuccessful', () => {
      const { toolCalls, onToolEnd } = createToolCallCollector();

      onToolEnd({ name: 'fail_tool', arguments: '{}' } as never, {
        content: 'Error occurred',
        isError: true,
        durationMs: 50,
      });

      expect(toolCalls[0]!.success).toBe(false);
    });

    it('handles invalid JSON arguments', () => {
      const { toolCalls, onToolEnd } = createToolCallCollector();

      onToolEnd({ name: 'raw_tool', arguments: 'not json' } as never, {
        content: 'ok',
        isError: false,
        durationMs: 10,
      });

      expect(toolCalls[0]!.args).toEqual({ _raw: 'not json' });
    });
  });

  // --------------------------------------------------------------------------
  // buildDateTimeContext
  // --------------------------------------------------------------------------

  describe('buildDateTimeContext()', () => {
    it('returns a string with day of week', () => {
      const result = buildDateTimeContext();
      const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
      expect(days.some((d) => result.startsWith(d))).toBe(true);
    });

    it('includes year', () => {
      const result = buildDateTimeContext();
      expect(result).toContain(String(new Date().getFullYear()));
    });
  });

  // --------------------------------------------------------------------------
  // calculateExecutionCost
  // --------------------------------------------------------------------------

  describe('calculateExecutionCost()', () => {
    it('returns 0 when usage is null', () => {
      expect(calculateExecutionCost('openai', 'gpt-4', null)).toBe(0);
    });

    it('returns 0 when usage is undefined', () => {
      expect(calculateExecutionCost('openai', 'gpt-4', undefined)).toBe(0);
    });

    it('delegates to core calculateCost', () => {
      const result = calculateExecutionCost('openai', 'gpt-4', {
        promptTokens: 100,
        completionTokens: 50,
        cachedTokens: 80,
      });
      expect(mockCalculateCost).toHaveBeenCalledWith(
        'openai',
        'gpt-4',
        100,
        50,
        undefined,
        expect.objectContaining({ cachedTokens: 80 })
      );
      expect(result).toBe(0.005);
    });

    it('defaults missing token counts to 0', () => {
      calculateExecutionCost('openai', 'gpt-4', {});
      expect(mockCalculateCost).toHaveBeenCalledWith('openai', 'gpt-4', 0, 0, undefined, {});
    });
  });

  // --------------------------------------------------------------------------
  // registerAllToolSources
  // --------------------------------------------------------------------------

  describe('registerAllToolSources()', () => {
    it('registers all 6 tool source types', async () => {
      const mockTools = { setConfigCenter: vi.fn() } as never;

      await registerAllToolSources(mockTools, 'user-1', 'conv-1', 'Test');

      expect(mockRegisterAllTools).toHaveBeenCalledWith(mockTools);
      expect(mockRegisterGatewayTools).toHaveBeenCalledWith(mockTools, 'user-1');
      expect(mockRegisterDynamicTools).toHaveBeenCalledWith(mockTools, 'user-1', 'conv-1');
      expect(mockRegisterPluginTools).toHaveBeenCalledWith(mockTools);
      expect(mockRegisterExtensionTools).toHaveBeenCalledWith(mockTools, 'user-1');
      expect(mockRegisterMcpTools).toHaveBeenCalledWith(mockTools);
    });

    it('continues when dynamic tools registration fails', async () => {
      mockRegisterDynamicTools.mockRejectedValueOnce(new Error('DB error'));
      const mockTools = { setConfigCenter: vi.fn() } as never;

      await registerAllToolSources(mockTools, 'user-1', 'conv-1', 'Test');

      // Should still register plugins, extensions, and MCP
      expect(mockRegisterPluginTools).toHaveBeenCalled();
      expect(mockRegisterExtensionTools).toHaveBeenCalled();
      expect(mockRegisterMcpTools).toHaveBeenCalled();
    });

    it('continues when plugin tools registration fails', async () => {
      mockRegisterPluginTools.mockImplementationOnce(() => {
        throw new Error('Plugin error');
      });
      const mockTools = { setConfigCenter: vi.fn() } as never;

      await registerAllToolSources(mockTools, 'user-1', 'conv-1', 'Test');

      expect(mockRegisterExtensionTools).toHaveBeenCalled();
      expect(mockRegisterMcpTools).toHaveBeenCalled();
    });
  });

  // --------------------------------------------------------------------------
  // createConfiguredAgent
  // --------------------------------------------------------------------------

  describe('createConfiguredAgent()', () => {
    it('creates agent with all options', async () => {
      const agent = await createConfiguredAgent({
        name: 'TestAgent',
        provider: 'openai',
        model: 'gpt-4',
        systemPrompt: 'You are a test agent.',
        userId: 'user-1',
        conversationId: 'conv-1',
      });

      expect(agent).toBeDefined();
      expect(mockGetProviderApiKey).toHaveBeenCalledWith('openai');
    });

    it('installs a headless preflight compactor on the agent', async () => {
      const agent = await createConfiguredAgent({
        name: 'TestAgent',
        provider: 'openai',
        model: 'gpt-4',
        systemPrompt: 'You are a test agent.',
        userId: 'user-1',
        conversationId: 'conv-1',
      });

      expect(agent.setPreflightCompactor).toHaveBeenCalledTimes(1);
      const [fn, opts] = (agent.setPreflightCompactor as ReturnType<typeof vi.fn>).mock.calls[0];
      expect(typeof fn).toBe('function');
      expect(opts).toMatchObject({ threshold: 0.75, keepRecent: 6 });
    });

    it('resolves the fallback provider key when fallback options are given', async () => {
      await createConfiguredAgent({
        name: 'TestAgent',
        provider: 'openai',
        model: 'gpt-4',
        systemPrompt: 'You are a test agent.',
        userId: 'user-1',
        conversationId: 'conv-1',
        fallbackProvider: 'anthropic',
        fallbackModel: 'claude-sonnet-4-6',
      });

      // Primary + fallback keys both resolved → fallback path exercised.
      expect(mockGetProviderApiKey).toHaveBeenCalledWith('openai');
      expect(mockGetProviderApiKey).toHaveBeenCalledWith('anthropic');
    });

    it('does not resolve a fallback key when no fallback is configured', async () => {
      await createConfiguredAgent({
        name: 'TestAgent',
        provider: 'openai',
        model: 'gpt-4',
        systemPrompt: 'You are a test agent.',
        userId: 'user-1',
        conversationId: 'conv-1',
      });

      expect(mockGetProviderApiKey).not.toHaveBeenCalledWith('anthropic');
    });

    it('scopes the tool registry to workspaceDir when supplied', async () => {
      mockSetWorkspaceDir.mockClear();
      await createConfiguredAgent({
        name: 'TestAgent',
        provider: 'openai',
        model: 'gpt-4',
        systemPrompt: 'You are a test agent.',
        userId: 'user-1',
        conversationId: 'conv-1',
        workspaceDir: '/srv/data/workspaces/claw-42',
      });

      expect(mockSetWorkspaceDir).toHaveBeenCalledTimes(1);
      expect(mockSetWorkspaceDir).toHaveBeenCalledWith('/srv/data/workspaces/claw-42');
    });

    it('does not scope the registry when workspaceDir is omitted', async () => {
      mockSetWorkspaceDir.mockClear();
      await createConfiguredAgent({
        name: 'TestAgent',
        provider: 'openai',
        model: 'gpt-4',
        systemPrompt: 'You are a test agent.',
        userId: 'user-1',
        conversationId: 'conv-1',
      });

      expect(mockSetWorkspaceDir).not.toHaveBeenCalled();
    });

    it('throws when API key not found', async () => {
      mockGetProviderApiKey.mockResolvedValueOnce(null);

      await expect(
        createConfiguredAgent({
          name: 'Test',
          provider: 'missing',
          model: 'model',
          systemPrompt: '',
          userId: 'u',
          conversationId: 'c',
        })
      ).rejects.toThrow(/API key not configured/);
    });

    it('uses openai provider type for non-native providers', async () => {
      const { Agent } = await import('@ownpilot/core');

      // Configured non-native provider — has a providerConfig entry (so the
      // fail-fast guard passes) but is not in NATIVE_PROVIDERS, so it must
      // fall through to the 'openai' wire protocol.
      mockLoadProviderConfig.mockReturnValueOnce({
        baseUrl: 'https://api.groq.com/openai/v1',
      });

      await createConfiguredAgent({
        name: 'Test',
        provider: 'groq',
        model: 'llama-3',
        systemPrompt: '',
        userId: 'u',
        conversationId: 'c',
      });

      // groq is not in NATIVE_PROVIDERS, so should use 'openai' as provider type
      expect(Agent).toHaveBeenCalledWith(
        expect.objectContaining({
          provider: expect.objectContaining({ provider: 'openai' }),
        }),
        expect.any(Object)
      );
    });
  });
});

// =============================================================================
// Cleanup — reset singleton state after each test to prevent cross-test pollution
// =============================================================================

afterEach(async () => {
  vi.clearAllMocks();

  // Reset all legacy singletons to prevent state pollution across tests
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

describe('executeAgentPipeline() — budget enforcement (BIZ-001)', () => {
  beforeEach(() => {
    mockCanSpend.mockReset();
  });

  it('throws BudgetExceededError and never calls the LLM when budget blocks', async () => {
    mockCanSpend.mockResolvedValueOnce({ allowed: false, reason: 'daily limit reached' });
    const chat = vi.fn();
    await expect(
      executeAgentPipeline('anthropic', 'claude-3-opus', {
        agent: { chat } as never,
        message: 'do something expensive',
        timeoutMs: 5000,
        agentId: 'claw-1',
      })
    ).rejects.toBeInstanceOf(BudgetExceededError);
    expect(mockCanSpend).toHaveBeenCalledTimes(1);
    expect(chat).not.toHaveBeenCalled();
  });

  it('proceeds (fail-open) when the budget subsystem throws', async () => {
    mockCanSpend.mockRejectedValueOnce(new Error('db down'));
    const chat = vi.fn().mockResolvedValue({
      ok: true,
      value: { content: 'ok', usage: { promptTokens: 1, completionTokens: 1 } },
    });
    const res = await executeAgentPipeline('anthropic', 'claude-3-opus', {
      agent: { chat } as never,
      message: 'hi',
      timeoutMs: 5000,
      agentId: 'claw-1',
    });
    expect(chat).toHaveBeenCalledTimes(1);
    expect(res.content).toBe('ok');
  });

  it('skips the budget check for cli- providers', async () => {
    const chat = vi
      .fn()
      .mockResolvedValue({ ok: true, value: { content: 'cli', usage: undefined } });
    await executeAgentPipeline('cli-claude', 'sonnet', {
      agent: { chat } as never,
      message: 'hi',
      timeoutMs: 5000,
      agentId: 'claw-1',
    });
    expect(mockCanSpend).not.toHaveBeenCalled();
    expect(chat).toHaveBeenCalledTimes(1);
  });
});
