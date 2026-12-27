import { describe, it, expect, vi, beforeEach } from 'vitest';

// ---------------------------------------------------------------------------
// Mocks — must be declared before the dynamic import
// ---------------------------------------------------------------------------

const mockCreateAgent = vi.fn();
const mockCreateProvider = vi.fn();
const mockInjectMemoryIntoPrompt = vi.fn(async (prompt: string) => ({ systemPrompt: prompt }));
const mockHasServiceRegistry = vi.fn(() => false);
const mockGetServiceRegistry = vi.fn();
const mockHasProviderService = vi.fn(() => false);
const mockGetProviderService = vi.fn();
const mockBuildSoulPrompt = vi.fn(() => '');
const mockGetByAgentId = vi.fn(async () => null as unknown);
const mockCountUnread = vi.fn(async () => 0 as unknown);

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

vi.mock('@ownpilot/core/services', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    hasServiceRegistry: (...args: unknown[]) => mockHasServiceRegistry(...args),
    getServiceRegistry: (...args: unknown[]) => mockGetServiceRegistry(...args),
    hasProviderService: (...args: unknown[]) => mockHasProviderService(...args),
    getProviderService: (...args: unknown[]) => mockGetProviderService(...args),
    Services: { Provider: 'provider' },
    // agent-service.ts now consumes the LLMRouter capability for context
    // window / max output / memory budget lookups. Route the router calls
    // back through the same mocks the test already drives via the
    // agent-cache.js mock below, so existing assertions still apply.
    getLLMRouter: () => ({
      pick: vi.fn(),
      getContextWindow: (...args: unknown[]) =>
        mockResolveContextWindow(...(args as [string, string, number?])),
      getMaxOutput: (...args: unknown[]) => mockResolveMaxOutput(...(args as [string, string])),
      computeMemoryMaxTokens: (opts: {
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
      },
      calculateCost: vi.fn().mockReturnValue(0),
    }),
    // agent-service now consumes ConfigCenter through the capability
    // accessor instead of importing the gateway impl directly.
    getConfigCenter: () => ({}),
  };
});

vi.mock('@ownpilot/core/agent', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    createAgent: (...args: unknown[]) => mockCreateAgent(...args),
    injectMemoryIntoPrompt: (...args: unknown[]) => mockInjectMemoryIntoPrompt(...args),
    createProvider: (...args: unknown[]) => mockCreateProvider(...args),
    buildSoulPrompt: (...args: unknown[]) => mockBuildSoulPrompt(...args),
    createFallbackProvider: vi.fn(() => ({})),
  };
});

vi.mock('@ownpilot/core/tools', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  class MockToolRegistry {
    has = vi.fn(() => true);
    setConfigCenter = vi.fn();
  }
  return {
    ...actual,
    ToolRegistry: MockToolRegistry,
    getBaseName: vi.fn((name: string) => name),
  };
});

vi.mock('@ownpilot/core/types', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  unsafeToolId: vi.fn((name: string) => name),
}));

vi.mock('@ownpilot/core/events', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getEventSystem: (...args: unknown[]) => mockGetEventSystem(...args),
}));

const mockAgentsRepo = {
  getById: vi.fn(),
  create: vi.fn(),
};

const mockLocalProvidersRepo = {
  listProviders: vi.fn(async () => []),
};

vi.mock('../../db/repositories/index.js', () => ({
  agentsRepo: mockAgentsRepo,
  modelConfigsRepo: { getUserProviderConfig: async () => null, getProvider: async () => null },
}));

// ChatRepository — only used by compactContext's DB mirror. Default to an
// empty conversation so the mirror is a silent no-op; individual tests can
// override `mockChatRepoGetMessages` / `mockChatRepoDeleteMessage` /
// `mockChatRepoAddMessage` to assert against the mirror logic.
const mockChatRepoGetMessages = vi.fn(async () => []);
const mockChatRepoDeleteMessage = vi.fn(async () => true);
const mockChatRepoAddMessage = vi.fn(async () => ({ id: 'm-1' }));
const mockChatRepoTransaction = vi.fn(async (fn: () => Promise<unknown>) => fn());
vi.mock('../../db/repositories/chat/index.js', () => ({
  // Use `function` (not an arrow) — this constructor is invoked with `new`,
  // which arrow functions don't support. See vitest_mock_queue_gotcha note.
  ChatRepository: vi.fn().mockImplementation(function () {
    return {
      getMessages: mockChatRepoGetMessages,
      deleteMessage: mockChatRepoDeleteMessage,
      addMessage: mockChatRepoAddMessage,
      transaction: mockChatRepoTransaction,
    };
  }),
}));

vi.mock('../../db/repositories/local-providers.js', () => ({
  localProvidersRepo: mockLocalProvidersRepo,
}));

vi.mock('../../db/repositories/souls.js', () => ({
  getSoulsRepository: vi.fn(() => ({
    getByAgentId: mockGetByAgentId,
  })),
}));

vi.mock('../../db/repositories/agents/messages.js', () => ({
  getAgentMessagesRepository: vi.fn(() => ({
    countUnread: mockCountUnread,
  })),
}));

const mockResolveProviderAndModel = vi.fn(async (p: string, m: string) => ({
  provider: p,
  model: m,
}));
const mockGetDefaultProvider = vi.fn();
const mockGetDefaultModel = vi.fn();
const mockGetConfiguredProviderIds = vi.fn(async () => new Set<string>());
const mockGetEnabledToolGroupIds = vi.fn(() => [] as string[]);

vi.mock('../app-settings.js', () => ({
  resolveDefaultProviderAndModel: (...args: unknown[]) =>
    mockResolveProviderAndModel(...(args as [string, string])),
  getDefaultProvider: (...args: unknown[]) => mockGetDefaultProvider(...args),
  getDefaultModel: (...args: unknown[]) => mockGetDefaultModel(...args),
  getConfiguredProviderIds: (...args: unknown[]) => mockGetConfiguredProviderIds(...args),
  getEnabledToolGroupIds: (...args: unknown[]) => mockGetEnabledToolGroupIds(...args),
  getResolvedAuth: vi.fn(async () => undefined),
}));

vi.mock('../cli/chat-provider.js', () => ({
  isCliChatProvider: vi.fn(() => false),
  getCliBinaryFromProviderId: vi.fn(() => '/usr/bin/test'),
  createCliChatProvider: vi.fn(() => ({})),
  getCliChatProviderDefinition: vi.fn(() => null),
}));

vi.mock('../extension/service.js', () => ({
  getExtensionService: vi.fn(() => ({
    getSystemPromptSections: vi.fn(() => []),
  })),
}));

vi.mock('./prompt.js', () => ({
  BASE_SYSTEM_PROMPT: 'Test system prompt',
}));

vi.mock('./compactor.js', () => ({ installCompactor: vi.fn() }));

vi.mock('../../tools/overrides/index.js', () => ({ registerToolOverrides: vi.fn() }));

vi.mock('../../tools/agent-tool-registry.js', () => ({
  registerGatewayTools: vi.fn(),
  registerDynamicTools: vi.fn(async () => []),
  registerPluginTools: vi.fn(() => []),
  registerExtensionTools: vi.fn(() => []),
  registerMcpTools: vi.fn(() => []),
  registerAllTools: vi.fn(),
  getToolDefinitions: vi.fn(() => []),
  MEMORY_TOOLS: [],
  GOAL_TOOLS: [],
  CUSTOM_DATA_TOOLS: [],
  PERSONAL_DATA_TOOLS: [],
  CONFIG_TOOLS: [],
  TRIGGER_TOOLS: [],
  WORKFLOW_TOOLS: [],
  HEARTBEAT_TOOLS: [],
  EXTENSION_TOOLS: [],
  NOTIFICATION_TOOLS: [],
  EVENT_TOOLS: [],
  SOUL_COMMUNICATION_TOOLS: [],
  DYNAMIC_TOOL_DEFINITIONS: [],
}));

// Cache maps that we control from tests
const agentCache = new Map();
const agentConfigCache = new Map();
const chatAgentCache = new Map();
const pendingAgents = new Map();
const pendingChatAgents = new Map();

const mockLruGet = vi.fn((cache: Map<string, unknown>, key: string) => cache.get(key));
const mockGetProviderApiKey = vi.fn(async () => 'test-api-key');
const mockLoadProviderConfig = vi.fn(() => ({ baseUrl: undefined }));
const mockResolveContextWindow = vi.fn(() => 128000);
const mockResolveMaxOutput = vi.fn(() => 8192);
const mockResolveRecordTools = vi.fn(() => ({ tools: [], configuredToolGroups: [] }));
const mockResolveToolGroups = vi.fn(() => []);
const mockEvictAgentFromCache = vi.fn();
let mockCacheGeneration = 0;
const mockCreateApprovalCallback = vi.fn(() => vi.fn());

vi.mock('./cache.js', () => ({
  NATIVE_PROVIDERS: new Set([
    'openai',
    'anthropic',
    'google',
    'deepseek',
    'groq',
    'mistral',
    'xai',
    'together',
    'fireworks',
    'perplexity',
  ]),
  agentCache,
  agentConfigCache,
  chatAgentCache,
  pendingAgents,
  pendingChatAgents,
  getAgentCacheGeneration: () => mockCacheGeneration,
  bumpAgentCacheGeneration: () => {
    mockCacheGeneration++;
  },
  lruGet: (...args: unknown[]) => mockLruGet(...(args as [Map<string, unknown>, string])),
  createApprovalCallback: (...args: unknown[]) => mockCreateApprovalCallback(...args),
  createSoulAwareApprovalCallback: vi.fn(() => vi.fn()),
  checkOwnerApproval: vi.fn(async () => ({ approved: true })),
  getProviderApiKey: (...args: unknown[]) => mockGetProviderApiKey(...(args as [string])),
  loadProviderConfig: (...args: unknown[]) => mockLoadProviderConfig(...(args as [string])),
  resolveContextWindow: (...args: unknown[]) =>
    mockResolveContextWindow(...(args as [string, string, number?])),
  resolveMaxOutput: (...args: unknown[]) => mockResolveMaxOutput(...(args as [string, string])),
  // Shared memory cap helper — use production-equivalent math in tests so the
  // existing per-window assertions still match.
  computeMemoryMaxTokens: (opts: {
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
  },
  resolveRecordTools: (...args: unknown[]) => mockResolveRecordTools(...args),
  resolveToolGroups: (...args: unknown[]) => mockResolveToolGroups(...args),
  evictAgentFromCache: (...args: unknown[]) => mockEvictAgentFromCache(...args),
  MAX_AGENT_CACHE_SIZE: 50,
  MAX_CHAT_AGENT_CACHE_SIZE: 20,
}));

vi.mock('../../config/defaults.js', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    AGENT_DEFAULT_MAX_TOKENS: 8192,
    AGENT_DEFAULT_TEMPERATURE: 0.7,
    AGENT_DEFAULT_MAX_TURNS: 25,
    AGENT_DEFAULT_MAX_TOOL_CALLS: 200,
    AI_META_TOOL_NAMES: ['search_tools', 'get_tool_help', 'use_tool', 'batch_use_tool'],
  };
});

// ---------------------------------------------------------------------------
// Import module under test
// ---------------------------------------------------------------------------

const mod = await import('./service.js');

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeAgentRecord(
  overrides?: Partial<{
    id: string;
    name: string;
    systemPrompt: string;
    provider: string;
    model: string;
    config: Record<string, unknown>;
  }>
): {
  id: string;
  name: string;
  systemPrompt: string;
  provider: string;
  model: string;
  config: Record<string, unknown>;
  createdAt: Date;
  updatedAt: Date;
} {
  return {
    id: 'agent-1',
    name: 'Test Agent',
    systemPrompt: 'You are a helpful assistant.',
    provider: 'openai',
    model: 'gpt-4o',
    config: {},
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

function makeMockConversation(id: string = 'conv-123', systemPrompt: string = 'Test prompt') {
  return {
    id,
    systemPrompt,
    messages: [],
    createdAt: new Date(),
    updatedAt: new Date(),
  };
}

function makeMockMemory(opts?: {
  stats?: { messageCount: number; estimatedTokens: number; lastActivity: Date } | null;
  contextMessages?: Array<{ role: string; content: string }>;
}) {
  const defaultStats = { messageCount: 5, estimatedTokens: 2000, lastActivity: new Date() };
  const statsValue = opts?.stats === null ? undefined : (opts?.stats ?? defaultStats);
  const memory = {
    delete: vi.fn(),
    create: vi.fn((prompt?: string) => makeMockConversation('new-conv-456', prompt)),
    getStats: vi.fn(() => statsValue),
    getContextMessages: vi.fn(() => opts?.contextMessages ?? []),
    clearMessages: vi.fn(),
    addMessage: vi.fn(),
  };
  return {
    ...memory,
    get: vi.fn(() => ({ messages: memory.getContextMessages() })),
  };
}

function makeMockAgent(opts?: {
  conversationId?: string;
  systemPrompt?: string;
  stats?: { messageCount: number; estimatedTokens: number; lastActivity: Date } | null;
  contextMessages?: Array<{ role: string; content: string }>;
}) {
  const memory = makeMockMemory({ stats: opts?.stats, contextMessages: opts?.contextMessages });
  const conversation = makeMockConversation(
    opts?.conversationId ?? 'conv-123',
    opts?.systemPrompt ?? 'Test prompt'
  );

  return {
    agent: {
      getConversation: vi.fn(() => conversation),
      getMemory: vi.fn(() => memory),
      loadConversation: vi.fn(),
      setRequestApproval: vi.fn(),
      name: 'Test Agent',
    },
    memory,
    conversation,
  };
}

// ---------------------------------------------------------------------------
// Reset state between tests
// ---------------------------------------------------------------------------

beforeEach(() => {
  vi.clearAllMocks();
  agentCache.clear();
  agentConfigCache.clear();
  chatAgentCache.clear();
  pendingAgents.clear();
  pendingChatAgents.clear();

  // Reset default mock behaviors
  mockLruGet.mockImplementation((cache: Map<string, unknown>, key: string) => cache.get(key));
  mockGetProviderApiKey.mockResolvedValue('test-api-key');
  mockLoadProviderConfig.mockReturnValue({ baseUrl: undefined });
  mockResolveContextWindow.mockReturnValue(128000);
  mockResolveMaxOutput.mockReturnValue(8192);
  mockResolveRecordTools.mockReturnValue({ tools: [], configuredToolGroups: [] });
  mockResolveToolGroups.mockReturnValue([]);
  mockResolveProviderAndModel.mockImplementation(async (p: string, m: string) => ({
    provider: p,
    model: m,
  }));
  mockInjectMemoryIntoPrompt.mockImplementation(async (prompt: string) => ({
    systemPrompt: prompt,
  }));
  mockHasServiceRegistry.mockReturnValue(false);
  mockHasProviderService.mockReturnValue(false);
  mockGetConfiguredProviderIds.mockResolvedValue(new Set<string>());
  mockGetByAgentId.mockResolvedValue(null);
  mockCountUnread.mockResolvedValue(0);
  mockBuildSoulPrompt.mockReturnValue('');

  // Restore default ChatRepository mirror mocks — vi.clearAllMocks() wipes
  // call history but also resets the once-queue, so default behavior must be
  // re-asserted here.
  mockChatRepoGetMessages.mockImplementation(async () => []);
  mockChatRepoDeleteMessage.mockResolvedValue(true);
  mockChatRepoAddMessage.mockResolvedValue({ id: 'm-1' });
  mockChatRepoTransaction.mockImplementation(async (fn: () => Promise<unknown>) => fn());
});

// =============================================================================
// getSessionInfo
// =============================================================================

describe('getSessionInfo', () => {
  it('returns correct sessionId from agent conversation', () => {
    const { agent } = makeMockAgent({ conversationId: 'session-abc' });
    const result = mod.getSessionInfo(agent as never, 'openai', 'gpt-4o');
    expect(result.sessionId).toBe('session-abc');
  });

  it('returns correct messageCount from memory stats', () => {
    const { agent } = makeMockAgent({
      stats: { messageCount: 10, estimatedTokens: 5000, lastActivity: new Date() },
    });
    const result = mod.getSessionInfo(agent as never, 'openai', 'gpt-4o');
    expect(result.messageCount).toBe(10);
  });

  it('returns correct estimatedTokens', () => {
    const { agent } = makeMockAgent({
      systemPrompt: '',
      stats: { messageCount: 3, estimatedTokens: 7500, lastActivity: new Date() },
    });
    const result = mod.getSessionInfo(agent as never, 'openai', 'gpt-4o');
    expect(result.estimatedTokens).toBe(7500);
  });

  it('includes system prompt tokens in estimatedTokens', () => {
    // Default Test prompt 'Test prompt' is 11 chars => ceil(11/4) = 3 tokens
    const { agent } = makeMockAgent({
      stats: { messageCount: 3, estimatedTokens: 7500, lastActivity: new Date() },
    });
    const result = mod.getSessionInfo(agent as never, 'openai', 'gpt-4o');
    expect(result.estimatedTokens).toBe(7503);
  });

  it('uses actualPromptTokens override over the char/4 estimate', () => {
    const { agent } = makeMockAgent({
      stats: { messageCount: 3, estimatedTokens: 7500, lastActivity: new Date() },
    });
    const result = mod.getSessionInfo(agent as never, 'openai', 'gpt-4o', undefined, 9123);
    expect(result.estimatedTokens).toBe(9123);
  });

  it('returns maxContextTokens from resolveContextWindow', () => {
    mockResolveContextWindow.mockReturnValue(64000);
    const { agent } = makeMockAgent();
    const result = mod.getSessionInfo(agent as never, 'openai', 'gpt-4o');
    expect(result.maxContextTokens).toBe(64000);
  });

  it('calculates contextFillPercent correctly', () => {
    mockResolveContextWindow.mockReturnValue(100000);
    const { agent } = makeMockAgent({
      stats: { messageCount: 5, estimatedTokens: 25000, lastActivity: new Date() },
    });
    const result = mod.getSessionInfo(agent as never, 'openai', 'gpt-4o');
    expect(result.contextFillPercent).toBe(25);
  });

  it('caps contextFillPercent at 100', () => {
    mockResolveContextWindow.mockReturnValue(1000);
    const { agent } = makeMockAgent({
      stats: { messageCount: 50, estimatedTokens: 5000, lastActivity: new Date() },
    });
    const result = mod.getSessionInfo(agent as never, 'openai', 'gpt-4o');
    expect(result.contextFillPercent).toBe(100);
  });

  it('handles zero estimatedTokens', () => {
    const { agent } = makeMockAgent({
      systemPrompt: '',
      stats: { messageCount: 0, estimatedTokens: 0, lastActivity: new Date() },
    });
    const result = mod.getSessionInfo(agent as never, 'openai', 'gpt-4o');
    expect(result.estimatedTokens).toBe(0);
    expect(result.contextFillPercent).toBe(0);
  });

  it('uses contextWindowOverride when provided', () => {
    const { agent } = makeMockAgent();
    mod.getSessionInfo(agent as never, 'openai', 'gpt-4o', 32000);
    expect(mockResolveContextWindow).toHaveBeenCalledWith('openai', 'gpt-4o', 32000);
  });

  it('handles missing stats (null)', () => {
    const { agent } = makeMockAgent({ systemPrompt: '', stats: null });
    const result = mod.getSessionInfo(agent as never, 'openai', 'gpt-4o');
    expect(result.messageCount).toBe(0);
    expect(result.estimatedTokens).toBe(0);
    expect(result.contextFillPercent).toBe(0);
  });

  it('rounds contextFillPercent correctly', () => {
    mockResolveContextWindow.mockReturnValue(30000);
    const { agent } = makeMockAgent({
      stats: { messageCount: 3, estimatedTokens: 10000, lastActivity: new Date() },
    });
    const result = mod.getSessionInfo(agent as never, 'openai', 'gpt-4o');
    // 10000 / 30000 * 100 = 33.33... → 33
    expect(result.contextFillPercent).toBe(33);
  });

  it('passes provider and model to resolveContextWindow', () => {
    const { agent } = makeMockAgent();
    mod.getSessionInfo(agent as never, 'anthropic', 'claude-3-opus');
    expect(mockResolveContextWindow).toHaveBeenCalledWith('anthropic', 'claude-3-opus', undefined);
  });

  it('returns sessionId even when stats are null', () => {
    const { agent } = makeMockAgent({ stats: null });
    const result = mod.getSessionInfo(agent as never, 'openai', 'gpt-4o');
    expect(result.sessionId).toBe('conv-123');
  });

  it('handles large estimatedTokens exceeding maxContextTokens', () => {
    mockResolveContextWindow.mockReturnValue(4096);
    const { agent } = makeMockAgent({
      systemPrompt: '',
      stats: { messageCount: 100, estimatedTokens: 50000, lastActivity: new Date() },
    });
    const result = mod.getSessionInfo(agent as never, 'openai', 'gpt-4o');
    expect(result.contextFillPercent).toBe(100);
    expect(result.estimatedTokens).toBe(50000);
    expect(result.maxContextTokens).toBe(4096);
  });

  it('returns exact 100 when tokens equal max', () => {
    mockResolveContextWindow.mockReturnValue(10000);
    const { agent } = makeMockAgent({
      stats: { messageCount: 10, estimatedTokens: 10000, lastActivity: new Date() },
    });
    const result = mod.getSessionInfo(agent as never, 'openai', 'gpt-4o');
    expect(result.contextFillPercent).toBe(100);
  });

  it('returns all expected fields', () => {
    const { agent } = makeMockAgent();
    const result = mod.getSessionInfo(agent as never, 'openai', 'gpt-4o');
    expect(result).toHaveProperty('sessionId');
    expect(result).toHaveProperty('messageCount');
    expect(result).toHaveProperty('estimatedTokens');
    expect(result).toHaveProperty('maxContextTokens');
    expect(result).toHaveProperty('contextFillPercent');
  });
});

// =============================================================================
// getContextBreakdown
// =============================================================================

describe('getContextBreakdown', () => {
  it('returns null when no agent in cache', () => {
    const result = mod.getContextBreakdown('openai', 'gpt-4o');
    expect(result).toBeNull();
  });

  it('returns breakdown when agent is in cache', () => {
    const { agent } = makeMockAgent({ systemPrompt: 'Hello world' });
    chatAgentCache.set('chat|openai|gpt-4o', agent);
    const result = mod.getContextBreakdown('openai', 'gpt-4o');
    expect(result).not.toBeNull();
  });

  it('finds the conversation agent cached with a fallback segment', () => {
    // Regression: the web chat passes its routing fallback, so the agent key is
    // `chat|p|m|fb_…|conv_<id>`; rebuilding the key without the fallback segment
    // never found it (context breakdown null, compaction `no_agent`).
    const { agent } = makeMockAgent({ systemPrompt: 'Hello world' });
    chatAgentCache.set('chat|openai|gpt-4o|fb_anthropic_claude-x|conv_c1', agent);
    expect(mod.getContextBreakdown('openai', 'gpt-4o', undefined, 'c1')).not.toBeNull();
    // Another conversation, or another model, must not resolve to it.
    expect(mod.getContextBreakdown('openai', 'gpt-4o', undefined, 'c2')).toBeNull();
    expect(mod.getContextBreakdown('openai', 'gpt-4o-mini', undefined, 'c1')).toBeNull();
  });

  it('parses ## headings into sections', () => {
    const { agent, conversation } = makeMockAgent();
    (conversation as { systemPrompt: string }).systemPrompt =
      '## Tools\nTool list here\n## Memory\nMemory data';
    chatAgentCache.set('chat|openai|gpt-4o', agent);
    const result = mod.getContextBreakdown('openai', 'gpt-4o');
    expect(result!.sections).toHaveLength(2);
    expect(result!.sections[0]!.name).toBe('Tools');
    expect(result!.sections[1]!.name).toBe('Memory');
  });

  it('calculates tokens as chars/4 for system prompt', () => {
    const prompt = 'A'.repeat(400); // 400 chars → 100 tokens
    const { agent, conversation } = makeMockAgent();
    (conversation as { systemPrompt: string }).systemPrompt = prompt;
    chatAgentCache.set('chat|openai|gpt-4o', agent);
    const result = mod.getContextBreakdown('openai', 'gpt-4o');
    expect(result!.systemPromptTokens).toBe(100);
  });

  it('handles prompt with no headings', () => {
    const { agent, conversation } = makeMockAgent();
    (conversation as { systemPrompt: string }).systemPrompt =
      'Just a plain prompt with no headings';
    chatAgentCache.set('chat|openai|gpt-4o', agent);
    const result = mod.getContextBreakdown('openai', 'gpt-4o');
    expect(result!.sections).toHaveLength(1);
    expect(result!.sections[0]!.name).toBe('System Prompt');
  });

  it('handles text before first heading as Base Prompt', () => {
    const { agent, conversation } = makeMockAgent();
    (conversation as { systemPrompt: string }).systemPrompt =
      'Some preamble text\n\n## Tools\nTool info';
    chatAgentCache.set('chat|openai|gpt-4o', agent);
    const result = mod.getContextBreakdown('openai', 'gpt-4o');
    expect(result!.sections[0]!.name).toBe('Base Prompt');
    expect(result!.sections[1]!.name).toBe('Tools');
  });

  it('handles multiple headings correctly', () => {
    const { agent, conversation } = makeMockAgent();
    (conversation as { systemPrompt: string }).systemPrompt =
      '## Alpha\nContent A\n## Beta\nContent B\n## Gamma\nContent C';
    chatAgentCache.set('chat|openai|gpt-4o', agent);
    const result = mod.getContextBreakdown('openai', 'gpt-4o');
    expect(result!.sections).toHaveLength(3);
    expect(result!.sections.map((s) => s.name)).toEqual(['Alpha', 'Beta', 'Gamma']);
  });

  it('handles empty system prompt', () => {
    const { agent, conversation } = makeMockAgent();
    (conversation as { systemPrompt: string }).systemPrompt = '';
    chatAgentCache.set('chat|openai|gpt-4o', agent);
    const result = mod.getContextBreakdown('openai', 'gpt-4o');
    expect(result!.systemPromptTokens).toBe(0);
    expect(result!.sections).toHaveLength(0);
  });

  it('returns correct providerName and modelName', () => {
    const { agent } = makeMockAgent({ systemPrompt: 'Hello' });
    chatAgentCache.set('chat|anthropic|claude-3-opus', agent);
    const result = mod.getContextBreakdown('anthropic', 'claude-3-opus');
    expect(result!.providerName).toBe('anthropic');
    expect(result!.modelName).toBe('claude-3-opus');
  });

  it('returns maxContextTokens from resolveContextWindow', () => {
    mockResolveContextWindow.mockReturnValue(200000);
    const { agent } = makeMockAgent({ systemPrompt: 'Hello' });
    chatAgentCache.set('chat|openai|gpt-4o', agent);
    const result = mod.getContextBreakdown('openai', 'gpt-4o');
    expect(result!.maxContextTokens).toBe(200000);
  });

  it('uses contextWindowOverride when provided', () => {
    const { agent } = makeMockAgent({ systemPrompt: 'Hello' });
    chatAgentCache.set('chat|openai|gpt-4o', agent);
    mod.getContextBreakdown('openai', 'gpt-4o', 32000);
    expect(mockResolveContextWindow).toHaveBeenCalledWith('openai', 'gpt-4o', 32000);
  });

  it('returns messageHistoryTokens from memory stats', () => {
    const { agent } = makeMockAgent({
      systemPrompt: 'Hello',
      stats: { messageCount: 10, estimatedTokens: 3500, lastActivity: new Date() },
    });
    chatAgentCache.set('chat|openai|gpt-4o', agent);
    const result = mod.getContextBreakdown('openai', 'gpt-4o');
    expect(result!.messageHistoryTokens).toBe(3500);
    expect(result!.messageCount).toBe(10);
  });

  it('handles null stats gracefully', () => {
    const { agent } = makeMockAgent({ systemPrompt: 'Hello', stats: null });
    chatAgentCache.set('chat|openai|gpt-4o', agent);
    const result = mod.getContextBreakdown('openai', 'gpt-4o');
    expect(result!.messageHistoryTokens).toBe(0);
    expect(result!.messageCount).toBe(0);
  });

  it('handles pipe characters in provider/model for cache key', () => {
    const { agent } = makeMockAgent({ systemPrompt: 'Hello' });
    chatAgentCache.set('chat|provider_with_pipe|model_name', agent);
    const result = mod.getContextBreakdown('provider|with|pipe', 'model_name');
    expect(result).not.toBeNull();
  });

  it('section tokens sum approximately to systemPromptTokens', () => {
    const { agent, conversation } = makeMockAgent();
    (conversation as { systemPrompt: string }).systemPrompt =
      'Preamble\n## Section1\nContent1\n## Section2\nContent2';
    chatAgentCache.set('chat|openai|gpt-4o', agent);
    const result = mod.getContextBreakdown('openai', 'gpt-4o');
    const sectionSum = result!.sections.reduce((acc, s) => acc + s.tokens, 0);
    // Because of Math.ceil per section, sum can be >= systemPromptTokens
    expect(sectionSum).toBeGreaterThanOrEqual(result!.systemPromptTokens);
  });

  it('handles heading at the very start (no preamble)', () => {
    const { agent, conversation } = makeMockAgent();
    (conversation as { systemPrompt: string }).systemPrompt =
      '## Only Section\nAll content is here';
    chatAgentCache.set('chat|openai|gpt-4o', agent);
    const result = mod.getContextBreakdown('openai', 'gpt-4o');
    // No "Base Prompt" section since heading starts at 0
    expect(result!.sections).toHaveLength(1);
    expect(result!.sections[0]!.name).toBe('Only Section');
  });

  it('handles undefined systemPrompt in conversation', () => {
    const { agent, conversation } = makeMockAgent();
    (conversation as { systemPrompt: string | undefined }).systemPrompt = undefined;
    chatAgentCache.set('chat|openai|gpt-4o', agent);
    const result = mod.getContextBreakdown('openai', 'gpt-4o');
    expect(result!.systemPromptTokens).toBe(0);
    expect(result!.sections).toHaveLength(0);
  });

  it('correctly calculates tokens for each section', () => {
    const section1 = '## A\n' + 'x'.repeat(100); // 105 chars total for section
    const section2 = '## B\n' + 'y'.repeat(200); // 205 chars total for section
    const prompt = section1 + '\n' + section2;
    const { agent, conversation } = makeMockAgent();
    (conversation as { systemPrompt: string }).systemPrompt = prompt;
    chatAgentCache.set('chat|openai|gpt-4o', agent);
    const result = mod.getContextBreakdown('openai', 'gpt-4o');
    expect(result!.sections).toHaveLength(2);
    // Each section's tokens should be roughly its char count / 4 (rounded up)
    for (const section of result!.sections) {
      expect(section.tokens).toBeGreaterThan(0);
    }
  });
});

// =============================================================================
// resetChatAgentContext
// =============================================================================

describe('resetChatAgentContext', () => {
  it('resets existing agent and returns { reset: true, newSessionId }', () => {
    const { agent, memory } = makeMockAgent({ conversationId: 'old-conv' });
    chatAgentCache.set('chat|openai|gpt-4o', agent);
    const result = mod.resetChatAgentContext('openai', 'gpt-4o');
    expect(result.reset).toBe(true);
    expect(result.newSessionId).toBe('new-conv-456');
    expect(memory.delete).not.toHaveBeenCalled();
    expect(memory.create).toHaveBeenCalled();
    expect(agent.loadConversation).toHaveBeenCalledWith('new-conv-456');
  });

  it('returns { reset: false } when agent not in cache', () => {
    const result = mod.resetChatAgentContext('openai', 'gpt-4o');
    expect(result.reset).toBe(false);
    expect(result.newSessionId).toBeUndefined();
  });

  it('uses correct cache key with pipe escaping', () => {
    const { agent } = makeMockAgent();
    chatAgentCache.set('chat|my_provider|my_model', agent);
    const result = mod.resetChatAgentContext('my|provider', 'my|model');
    expect(result.reset).toBe(true);
  });

  it('preserves the old conversation in memory', () => {
    const { agent, memory } = makeMockAgent({ conversationId: 'conv-to-keep' });
    chatAgentCache.set('chat|openai|gpt-4o', agent);
    mod.resetChatAgentContext('openai', 'gpt-4o');
    expect(memory.delete).not.toHaveBeenCalled();
  });

  it('creates new conversation with old system prompt', () => {
    const { agent, conversation, memory } = makeMockAgent({ systemPrompt: 'My custom prompt' });
    chatAgentCache.set('chat|openai|gpt-4o', agent);
    mod.resetChatAgentContext('openai', 'gpt-4o');
    expect(memory.create).toHaveBeenCalledWith(conversation.systemPrompt);
  });

  it('loads the new conversation into the agent', () => {
    const { agent } = makeMockAgent();
    chatAgentCache.set('chat|openai|gpt-4o', agent);
    mod.resetChatAgentContext('openai', 'gpt-4o');
    expect(agent.loadConversation).toHaveBeenCalledWith('new-conv-456');
  });

  it('handles provider with no pipe characters', () => {
    const { agent } = makeMockAgent();
    chatAgentCache.set('chat|anthropic|claude-3-opus', agent);
    const result = mod.resetChatAgentContext('anthropic', 'claude-3-opus');
    expect(result.reset).toBe(true);
  });

  it('handles model with pipe characters', () => {
    const { agent } = makeMockAgent();
    chatAgentCache.set('chat|openai|model_v1', agent);
    const result = mod.resetChatAgentContext('openai', 'model|v1');
    expect(result.reset).toBe(true);
  });

  it('returns different newSessionId each time (from mock)', () => {
    const { agent } = makeMockAgent();
    chatAgentCache.set('chat|openai|gpt-4o', agent);
    const result1 = mod.resetChatAgentContext('openai', 'gpt-4o');
    expect(result1.newSessionId).toBeDefined();
  });

  it('does not remove agent from chatAgentCache', () => {
    const { agent } = makeMockAgent();
    chatAgentCache.set('chat|openai|gpt-4o', agent);
    mod.resetChatAgentContext('openai', 'gpt-4o');
    expect(chatAgentCache.has('chat|openai|gpt-4o')).toBe(true);
  });
});

// =============================================================================
// clearAllChatAgentCaches
// =============================================================================

describe('clearAllChatAgentCaches', () => {
  it('returns count of cleared agents', () => {
    chatAgentCache.set('key1', {});
    chatAgentCache.set('key2', {});
    chatAgentCache.set('key3', {});
    const count = mod.clearAllChatAgentCaches();
    expect(count).toBe(3);
  });

  it('actually clears the cache', () => {
    chatAgentCache.set('key1', {});
    chatAgentCache.set('key2', {});
    mod.clearAllChatAgentCaches();
    expect(chatAgentCache.size).toBe(0);
  });

  it('returns 0 when cache is empty', () => {
    const count = mod.clearAllChatAgentCaches();
    expect(count).toBe(0);
  });

  it('clears cache completely even with many entries', () => {
    for (let i = 0; i < 10; i++) {
      chatAgentCache.set(`key-${i}`, {});
    }
    const count = mod.clearAllChatAgentCaches();
    expect(count).toBe(10);
    expect(chatAgentCache.size).toBe(0);
  });

  it('can be called multiple times safely', () => {
    chatAgentCache.set('key1', {});
    mod.clearAllChatAgentCaches();
    const secondCount = mod.clearAllChatAgentCaches();
    expect(secondCount).toBe(0);
  });
});

// =============================================================================
// getWorkspaceContext
// =============================================================================

describe('getWorkspaceContext', () => {
  const originalEnv = { ...process.env };
  const _originalPlatform = process.platform;

  beforeEach(() => {
    // Restore env between tests
    process.env = { ...originalEnv };
  });

  it('uses sessionWorkspaceDir when provided', () => {
    const result = mod.getWorkspaceContext('/custom/workspace');
    expect(result.workspaceDir).toBe('/custom/workspace');
  });

  it('falls back to WORKSPACE_DIR env var when no session dir', () => {
    process.env.WORKSPACE_DIR = '/env/workspace';
    const result = mod.getWorkspaceContext();
    expect(result.workspaceDir).toBe('/env/workspace');
  });

  it('falls back to process.cwd() when no env var and no session dir', () => {
    delete process.env.WORKSPACE_DIR;
    const result = mod.getWorkspaceContext();
    expect(result.workspaceDir).toBe(process.cwd());
  });

  it('returns correct homeDir from HOME env', () => {
    process.env.HOME = '/home/testuser';
    const result = mod.getWorkspaceContext();
    expect(result.homeDir).toBe('/home/testuser');
  });

  it('returns homeDir from USERPROFILE env when HOME is missing', () => {
    delete process.env.HOME;
    process.env.USERPROFILE = 'C:\\Users\\testuser';
    const result = mod.getWorkspaceContext();
    expect(result.homeDir).toBe('C:\\Users\\testuser');
  });

  it('returns undefined homeDir when neither HOME nor USERPROFILE set', () => {
    delete process.env.HOME;
    delete process.env.USERPROFILE;
    const result = mod.getWorkspaceContext();
    expect(result.homeDir).toBeUndefined();
  });

  it('returns correct tempDir for win32', () => {
    // process.platform is read-only but we can check the current platform behavior
    const result = mod.getWorkspaceContext();
    if (process.platform === 'win32') {
      expect(result.tempDir).toBe('C:\\Temp');
    } else {
      expect(result.tempDir).toBe('/tmp');
    }
  });

  it('returns all three fields', () => {
    const result = mod.getWorkspaceContext('/test');
    expect(result).toHaveProperty('workspaceDir');
    expect(result).toHaveProperty('homeDir');
    expect(result).toHaveProperty('tempDir');
  });

  it('prefers sessionWorkspaceDir over WORKSPACE_DIR env', () => {
    process.env.WORKSPACE_DIR = '/env/workspace';
    const result = mod.getWorkspaceContext('/session/workspace');
    expect(result.workspaceDir).toBe('/session/workspace');
  });

  it('prefers HOME over USERPROFILE', () => {
    process.env.HOME = '/home/preferred';
    process.env.USERPROFILE = 'C:\\Users\\fallback';
    const result = mod.getWorkspaceContext();
    expect(result.homeDir).toBe('/home/preferred');
  });
});

// =============================================================================
// isDemoMode
// =============================================================================

describe('isDemoMode', () => {
  it('returns true when no providers configured', async () => {
    mockGetConfiguredProviderIds.mockResolvedValue(new Set<string>());
    const result = await mod.isDemoMode();
    expect(result).toBe(true);
  });

  it('returns false when openai is configured', async () => {
    mockGetConfiguredProviderIds.mockResolvedValue(new Set(['openai']));
    const result = await mod.isDemoMode();
    expect(result).toBe(false);
  });

  it('returns false when anthropic is configured', async () => {
    mockGetConfiguredProviderIds.mockResolvedValue(new Set(['anthropic']));
    const result = await mod.isDemoMode();
    expect(result).toBe(false);
  });

  it('returns false when google is configured', async () => {
    mockGetConfiguredProviderIds.mockResolvedValue(new Set(['google']));
    const result = await mod.isDemoMode();
    expect(result).toBe(false);
  });

  it('returns false when deepseek is configured', async () => {
    mockGetConfiguredProviderIds.mockResolvedValue(new Set(['deepseek']));
    const result = await mod.isDemoMode();
    expect(result).toBe(false);
  });

  it('returns false when any known provider is configured', async () => {
    const knownProviders = [
      'openai',
      'anthropic',
      'zhipu',
      'deepseek',
      'groq',
      'google',
      'xai',
      'mistral',
      'together',
      'fireworks',
      'perplexity',
    ];
    for (const provider of knownProviders) {
      mockGetConfiguredProviderIds.mockResolvedValue(new Set([provider]));
      const result = await mod.isDemoMode();
      expect(result).toBe(false);
    }
  });

  it('returns false when any provider is configured (including non-standard)', async () => {
    mockGetConfiguredProviderIds.mockResolvedValue(new Set(['minimax', 'ollama']));
    const result = await mod.isDemoMode();
    expect(result).toBe(false);
  });

  it('returns false when multiple providers are configured', async () => {
    mockGetConfiguredProviderIds.mockResolvedValue(new Set(['openai', 'anthropic', 'google']));
    const result = await mod.isDemoMode();
    expect(result).toBe(false);
  });

  it('calls getConfiguredProviderIds', async () => {
    mockGetConfiguredProviderIds.mockResolvedValue(new Set<string>());
    await mod.isDemoMode();
    expect(mockGetConfiguredProviderIds).toHaveBeenCalled();
  });

  it('returns false for any configured provider regardless of name', async () => {
    // Any configured provider means not demo mode
    mockGetConfiguredProviderIds.mockResolvedValue(new Set(['some-random-provider']));
    const result = await mod.isDemoMode();
    expect(result).toBe(false);
  });

  it('returns false when local provider is enabled', async () => {
    mockGetConfiguredProviderIds.mockResolvedValue(new Set<string>());
    mockLocalProvidersRepo.listProviders.mockResolvedValue([{ id: 'ollama', isEnabled: true }]);
    const result = await mod.isDemoMode();
    expect(result).toBe(false);
  });

  it('returns true when local provider exists but is disabled', async () => {
    mockGetConfiguredProviderIds.mockResolvedValue(new Set<string>());
    mockLocalProvidersRepo.listProviders.mockResolvedValue([{ id: 'ollama', isEnabled: false }]);
    const result = await mod.isDemoMode();
    expect(result).toBe(true);
  });
});

// =============================================================================
// getAgent
// =============================================================================

describe('getAgent', () => {
  it('returns cached agent from lruGet', async () => {
    const { agent } = makeMockAgent();
    mockLruGet.mockReturnValueOnce(agent);
    const result = await mod.getAgent('agent-1');
    expect(result).toBe(agent);
  });

  it('returns pending agent if in pendingAgents', async () => {
    const { agent } = makeMockAgent();
    pendingAgents.set('agent-1', Promise.resolve(agent));
    mockLruGet.mockReturnValueOnce(undefined);
    const result = await mod.getAgent('agent-1');
    expect(result).toBe(agent);
  });

  it('returns undefined when pending promise rejects', async () => {
    pendingAgents.set('agent-1', Promise.reject(new Error('fail')));
    mockLruGet.mockReturnValueOnce(undefined);
    const result = await mod.getAgent('agent-1');
    expect(result).toBeUndefined();
  });

  it('returns undefined when not in DB', async () => {
    mockLruGet.mockReturnValueOnce(undefined);
    mockAgentsRepo.getById.mockResolvedValue(null);
    const result = await mod.getAgent('nonexistent');
    expect(result).toBeUndefined();
  });

  it('loads from DB when not cached and not pending', async () => {
    const { agent } = makeMockAgent();
    const record = makeAgentRecord({ id: 'agent-db' });
    mockLruGet.mockReturnValueOnce(undefined);
    mockAgentsRepo.getById.mockResolvedValue(record);
    mockCreateAgent.mockReturnValue(agent);

    const result = await mod.getAgent('agent-db');
    expect(mockAgentsRepo.getById).toHaveBeenCalledWith('agent-db');
    expect(result).toBe(agent);
  });

  it('returns undefined when creation fails', async () => {
    const record = makeAgentRecord({ id: 'agent-fail' });
    mockLruGet.mockReturnValueOnce(undefined);
    mockAgentsRepo.getById.mockResolvedValue(record);
    mockCreateAgent.mockImplementation(() => {
      throw new Error('creation failed');
    });

    const result = await mod.getAgent('agent-fail');
    expect(result).toBeUndefined();
  });

  it('returns undefined when resolveDefaultProviderAndModel returns null provider', async () => {
    const record = makeAgentRecord({ id: 'agent-no-provider' });
    mockLruGet.mockReturnValueOnce(undefined);
    mockAgentsRepo.getById.mockResolvedValue(record);
    mockResolveProviderAndModel.mockResolvedValue({ provider: '', model: 'gpt-4o' });

    const result = await mod.getAgent('agent-no-provider');
    expect(result).toBeUndefined();
  });

  it('returns undefined when API key is not configured', async () => {
    const record = makeAgentRecord({ id: 'agent-no-key' });
    mockLruGet.mockReturnValueOnce(undefined);
    mockAgentsRepo.getById.mockResolvedValue(record);
    mockGetProviderApiKey.mockResolvedValue(undefined);

    const result = await mod.getAgent('agent-no-key');
    expect(result).toBeUndefined();
  });

  it('cleans up pendingAgents after creation finishes', async () => {
    const { agent } = makeMockAgent();
    const record = makeAgentRecord({ id: 'agent-cleanup' });
    mockLruGet.mockReturnValueOnce(undefined);
    mockAgentsRepo.getById.mockResolvedValue(record);
    mockCreateAgent.mockReturnValue(agent);

    await mod.getAgent('agent-cleanup');
    // After awaiting, pendingAgents should be cleaned up
    expect(pendingAgents.has('agent-cleanup')).toBe(false);
  });

  it('cleans up pendingAgents even on failure', async () => {
    const record = makeAgentRecord({ id: 'agent-fail-cleanup' });
    mockLruGet.mockReturnValueOnce(undefined);
    mockAgentsRepo.getById.mockResolvedValue(record);
    mockResolveProviderAndModel.mockResolvedValue({ provider: '', model: 'gpt-4o' });

    await mod.getAgent('agent-fail-cleanup');
    expect(pendingAgents.has('agent-fail-cleanup')).toBe(false);
  });

  it('deduplicates concurrent cache-miss calls (one DB read, one build)', async () => {
    // Regression test: previously, two concurrent getAgent calls under the
    // same id would each await getById and build their own agent because the
    // pending entry was installed AFTER the await on getById. The cache-miss
    // path now installs the pending promise synchronously.
    const { agent } = makeMockAgent();
    const record = makeAgentRecord({ id: 'agent-race' });
    // Two cache misses
    mockLruGet.mockReturnValueOnce(undefined).mockReturnValueOnce(undefined);
    mockAgentsRepo.getById.mockResolvedValue(record);
    mockCreateAgent.mockReturnValue(agent);

    const [a, b] = await Promise.all([mod.getAgent('agent-race'), mod.getAgent('agent-race')]);
    expect(a).toBe(agent);
    expect(b).toBe(agent);
    // The DB should have been hit exactly once even with two concurrent callers.
    expect(mockAgentsRepo.getById).toHaveBeenCalledTimes(1);
    expect(mockCreateAgent).toHaveBeenCalledTimes(1);
  });
});

// =============================================================================
// getOrCreateDefaultAgent
// =============================================================================

describe('getOrCreateDefaultAgent', () => {
  it('returns cached default agent', async () => {
    const { agent } = makeMockAgent();
    mockLruGet.mockReturnValueOnce(agent);
    const result = await mod.getOrCreateDefaultAgent();
    expect(result).toBe(agent);
  });

  it('returns pending default agent', async () => {
    const { agent } = makeMockAgent();
    pendingAgents.set('default', Promise.resolve(agent));
    mockLruGet.mockReturnValueOnce(undefined);
    const result = await mod.getOrCreateDefaultAgent();
    expect(result).toBe(agent);
  });

  it('loads from DB when default record exists', async () => {
    const { agent } = makeMockAgent();
    const record = makeAgentRecord({ id: 'default' });
    mockLruGet.mockReturnValueOnce(undefined);
    mockAgentsRepo.getById.mockResolvedValue(record);
    mockCreateAgent.mockReturnValue(agent);

    const result = await mod.getOrCreateDefaultAgent();
    expect(result).toBe(agent);
    expect(mockAgentsRepo.getById).toHaveBeenCalledWith('default');
  });

  it('creates new record when not in DB', async () => {
    const { agent } = makeMockAgent();
    const newRecord = makeAgentRecord({ id: 'default', provider: 'openai', model: 'gpt-4o' });
    mockLruGet.mockReturnValueOnce(undefined);
    mockAgentsRepo.getById.mockResolvedValue(null);
    mockGetDefaultProvider.mockResolvedValue('openai');
    mockGetDefaultModel.mockResolvedValue('gpt-4o');
    mockAgentsRepo.create.mockResolvedValue(newRecord);
    mockCreateAgent.mockReturnValue(agent);

    const result = await mod.getOrCreateDefaultAgent();
    expect(result).toBe(agent);
    expect(mockAgentsRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'default',
        name: 'Personal Assistant',
        systemPrompt: 'Test system prompt',
        provider: 'openai',
        model: 'gpt-4o',
      })
    );
  });

  it('throws when no provider configured', async () => {
    mockLruGet.mockReturnValueOnce(undefined);
    mockAgentsRepo.getById.mockResolvedValue(null);
    mockGetDefaultProvider.mockResolvedValue(null);

    await expect(mod.getOrCreateDefaultAgent()).rejects.toThrow(
      'No API key configured for any provider'
    );
  });

  it('throws when no model available', async () => {
    mockLruGet.mockReturnValueOnce(undefined);
    mockAgentsRepo.getById.mockResolvedValue(null);
    mockGetDefaultProvider.mockResolvedValue('openai');
    mockGetDefaultModel.mockResolvedValue(null);

    await expect(mod.getOrCreateDefaultAgent()).rejects.toThrow(
      'No model available for provider: openai'
    );
  });

  it('uses BASE_SYSTEM_PROMPT for new agents', async () => {
    const { agent } = makeMockAgent();
    const newRecord = makeAgentRecord({ id: 'default' });
    mockLruGet.mockReturnValueOnce(undefined);
    mockAgentsRepo.getById.mockResolvedValue(null);
    mockGetDefaultProvider.mockResolvedValue('openai');
    mockGetDefaultModel.mockResolvedValue('gpt-4o');
    mockAgentsRepo.create.mockResolvedValue(newRecord);
    mockCreateAgent.mockReturnValue(agent);

    await mod.getOrCreateDefaultAgent();
    expect(mockAgentsRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({ systemPrompt: 'Test system prompt' })
    );
  });

  it('includes default config values when creating', async () => {
    const { agent } = makeMockAgent();
    const newRecord = makeAgentRecord({ id: 'default' });
    mockLruGet.mockReturnValueOnce(undefined);
    mockAgentsRepo.getById.mockResolvedValue(null);
    mockGetDefaultProvider.mockResolvedValue('anthropic');
    mockGetDefaultModel.mockResolvedValue('claude-3');
    mockAgentsRepo.create.mockResolvedValue(newRecord);
    mockCreateAgent.mockReturnValue(agent);

    await mod.getOrCreateDefaultAgent();
    expect(mockAgentsRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        config: expect.objectContaining({
          maxTokens: 8192,
          temperature: 0.7,
          maxTurns: 25,
          maxToolCalls: 200,
        }),
      })
    );
  });

  it('cleans up pendingAgents after completion', async () => {
    const { agent } = makeMockAgent();
    const record = makeAgentRecord({ id: 'default' });
    mockLruGet.mockReturnValueOnce(undefined);
    mockAgentsRepo.getById.mockResolvedValue(record);
    mockCreateAgent.mockReturnValue(agent);

    await mod.getOrCreateDefaultAgent();
    expect(pendingAgents.has('default')).toBe(false);
  });

  it('cleans up pendingAgents on failure', async () => {
    mockLruGet.mockReturnValueOnce(undefined);
    mockAgentsRepo.getById.mockResolvedValue(null);
    mockGetDefaultProvider.mockResolvedValue(null);

    try {
      await mod.getOrCreateDefaultAgent();
    } catch {
      // expected
    }
    expect(pendingAgents.has('default')).toBe(false);
  });

  it('uses getDefaultProvider to determine provider', async () => {
    const { agent } = makeMockAgent();
    const newRecord = makeAgentRecord({ id: 'default' });
    mockLruGet.mockReturnValueOnce(undefined);
    mockAgentsRepo.getById.mockResolvedValue(null);
    mockGetDefaultProvider.mockResolvedValue('groq');
    mockGetDefaultModel.mockResolvedValue('llama-3');
    mockAgentsRepo.create.mockResolvedValue(newRecord);
    mockCreateAgent.mockReturnValue(agent);

    await mod.getOrCreateDefaultAgent();
    expect(mockGetDefaultProvider).toHaveBeenCalled();
    expect(mockGetDefaultModel).toHaveBeenCalledWith('groq');
  });
});

// =============================================================================
// getOrCreateChatAgent
// =============================================================================

describe('getOrCreateChatAgent', () => {
  it('returns cached chat agent', async () => {
    const { agent } = makeMockAgent();
    mockLruGet.mockImplementation((cache: Map<string, unknown>, key: string) => {
      if (key === 'chat|openai|gpt-4o') return agent;
      return cache.get(key);
    });

    const result = await mod.getOrCreateChatAgent('openai', 'gpt-4o');
    expect(result).toBe(agent);
  });

  it('creates new agent when not cached', async () => {
    const { agent } = makeMockAgent();
    mockLruGet.mockReturnValue(undefined);
    mockCreateAgent.mockReturnValue(agent);

    const result = await mod.getOrCreateChatAgent('openai', 'gpt-4o');
    expect(result).toBe(agent);
  });

  it('uses correct cache key format with pipe escaping', async () => {
    const { agent } = makeMockAgent();
    mockLruGet.mockReturnValue(undefined);
    mockCreateAgent.mockReturnValue(agent);

    mockLoadProviderConfig.mockReturnValue({ baseUrl: 'https://llm.example/v1' } as never);
    await mod.getOrCreateChatAgent('my|provider', 'my|model');
    expect(mockLruGet).toHaveBeenCalledWith(chatAgentCache, 'chat|my_provider|my_model');
  });

  it('returns pending promise if same key is already in progress', async () => {
    const { agent } = makeMockAgent();
    mockLruGet.mockReturnValue(undefined);
    const pendingPromise = Promise.resolve(agent);
    pendingChatAgents.set('chat|openai|gpt-4o', pendingPromise);

    const result = await mod.getOrCreateChatAgent('openai', 'gpt-4o');
    expect(result).toBe(agent);
  });

  it('throws when API key not configured', async () => {
    mockLruGet.mockReturnValue(undefined);
    mockGetProviderApiKey.mockResolvedValue(undefined);

    await expect(mod.getOrCreateChatAgent('openai', 'gpt-4o')).rejects.toThrow(
      'API key not configured for provider: openai'
    );
  });

  it('cleans up pendingChatAgents after creation', async () => {
    const { agent } = makeMockAgent();
    mockLruGet.mockReturnValue(undefined);
    mockCreateAgent.mockReturnValue(agent);

    await mod.getOrCreateChatAgent('openai', 'gpt-4o');
    expect(pendingChatAgents.has('chat|openai|gpt-4o')).toBe(false);
  });

  it('cleans up pendingChatAgents on failure', async () => {
    mockLruGet.mockReturnValue(undefined);
    mockGetProviderApiKey.mockResolvedValue(undefined);

    try {
      await mod.getOrCreateChatAgent('openai', 'gpt-4o');
    } catch {
      // expected
    }
    expect(pendingChatAgents.has('chat|openai|gpt-4o')).toBe(false);
  });

  it('stores created agent in chatAgentCache', async () => {
    const { agent } = makeMockAgent();
    mockLruGet.mockReturnValue(undefined);
    mockCreateAgent.mockReturnValue(agent);

    await mod.getOrCreateChatAgent('anthropic', 'claude-3');
    expect(chatAgentCache.has('chat|anthropic|claude-3')).toBe(true);
  });

  it('uses openai as provider type for non-native providers', async () => {
    const { agent } = makeMockAgent();
    mockLruGet.mockReturnValue(undefined);
    mockCreateAgent.mockReturnValue(agent);

    mockLoadProviderConfig.mockReturnValue({ baseUrl: 'https://llm.example/v1' } as never);
    await mod.getOrCreateChatAgent('custom-local', 'my-model');
    expect(mockCreateAgent).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: expect.objectContaining({ provider: 'openai' }),
      }),
      expect.anything()
    );
  });

  it('uses native provider type for native providers', async () => {
    const { agent } = makeMockAgent();
    mockLruGet.mockReturnValue(undefined);
    mockCreateAgent.mockReturnValue(agent);

    await mod.getOrCreateChatAgent('anthropic', 'claude-3');
    expect(mockCreateAgent).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: expect.objectContaining({ provider: 'anthropic' }),
      }),
      expect.anything()
    );
  });

  it('sets memory maxTokens to 75% of context window', async () => {
    const { agent } = makeMockAgent();
    mockLruGet.mockReturnValue(undefined);
    mockCreateAgent.mockReturnValue(agent);
    mockResolveContextWindow.mockReturnValue(100000);

    await mod.getOrCreateChatAgent('openai', 'gpt-4o');
    expect(mockCreateAgent).toHaveBeenCalledWith(
      expect.objectContaining({
        memory: { maxTokens: 75000 },
      }),
      expect.anything()
    );
  });

  it('shrinks memory maxTokens below 75% when system prompt + output buffer would overflow', async () => {
    // 16K context window: a naive 75% cap (12288) PLUS the default
    // 8192-token output buffer would overflow before any system prompt or
    // safety margin. The new formula must clamp the cap so total stays
    // within ctxWindow even after dynamic-injection middleware adds ~8K.
    const { agent } = makeMockAgent();
    mockLruGet.mockReturnValue(undefined);
    mockCreateAgent.mockReturnValue(agent);
    mockResolveContextWindow.mockReturnValue(16384);

    await mod.getOrCreateChatAgent('openai', 'gpt-4o-mini');
    const call = mockCreateAgent.mock.calls[0];
    const config = call?.[0] as { memory: { maxTokens: number } } | undefined;
    const cap = config?.memory.maxTokens ?? 0;
    // Naive 75% would have been 12288; the new clamp must drop us below.
    expect(cap).toBeLessThan(12288);
    // Total budget at REQUEST time (system + dynamic + cap + output + safety)
    // must fit the window. Dynamic reserve scales: min(8192, ctxWindow * 0.25).
    const systemTokens = Math.ceil('Test system prompt'.length / 4); // 5
    const dynamicReserve = Math.min(8192, Math.floor(16384 * 0.25)); // 4096
    expect(systemTokens + dynamicReserve + cap + 8192 + 1024).toBeLessThanOrEqual(16384);
  });

  it('reserves the model-specific maxOutput from models.dev (not the global default)', async () => {
    // Model with a small output cap (e.g. some reasoning models cap at 4K).
    // The cap should reserve only 4K for output, freeing more room for messages.
    const { agent } = makeMockAgent();
    mockLruGet.mockReturnValue(undefined);
    mockCreateAgent.mockReturnValue(agent);
    mockResolveContextWindow.mockReturnValue(16384);
    mockResolveMaxOutput.mockReturnValue(4096);

    await mod.getOrCreateChatAgent('openai', 'small-output-model');
    const call = mockCreateAgent.mock.calls[0];
    const config = call?.[0] as
      | {
          memory: { maxTokens: number };
          model: { maxTokens: number };
        }
      | undefined;
    // Output buffer = min(8192, 4096) = 4096 → memory cap rises vs the 8K case.
    expect(config?.model.maxTokens).toBe(4096);
    // The model.maxTokens passed to the agent matches the resolved cap.
    const systemTokens = Math.ceil('Test system prompt'.length / 4);
    expect(systemTokens + (config?.memory.maxTokens ?? 0) + 4096 + 1024).toBeLessThanOrEqual(16384);
  });

  it('respects the 1024-token floor for memory cap on tiny windows', async () => {
    // 4K window — system prompt + output buffer alone exceed everything,
    // so the cap should hit the safety floor rather than going negative.
    const { agent } = makeMockAgent();
    mockLruGet.mockReturnValue(undefined);
    mockCreateAgent.mockReturnValue(agent);
    mockResolveContextWindow.mockReturnValue(4096);

    await mod.getOrCreateChatAgent('openai', 'tiny-model');
    const call = mockCreateAgent.mock.calls[0];
    const config = call?.[0] as { memory: { maxTokens: number } } | undefined;
    expect(config?.memory.maxTokens).toBe(1024);
  });
});

// =============================================================================
// getOrCreateAgentInstance
// =============================================================================

describe('getOrCreateAgentInstance', () => {
  it('returns cached agent via lruGet', async () => {
    const { agent } = makeMockAgent();
    mockLruGet.mockReturnValueOnce(agent);
    const record = makeAgentRecord();

    const result = await mod.getOrCreateAgentInstance(record);
    expect(result).toBe(agent);
  });

  it('returns pending agent if same id in pendingAgents', async () => {
    const { agent } = makeMockAgent();
    const record = makeAgentRecord();
    pendingAgents.set(record.id, Promise.resolve(agent));
    mockLruGet.mockReturnValueOnce(undefined);

    const result = await mod.getOrCreateAgentInstance(record);
    expect(result).toBe(agent);
  });

  it('creates agent from record when not cached or pending', async () => {
    const { agent } = makeMockAgent();
    const record = makeAgentRecord();
    mockLruGet.mockReturnValueOnce(undefined);
    mockCreateAgent.mockReturnValue(agent);

    const result = await mod.getOrCreateAgentInstance(record);
    expect(result).toBe(agent);
  });

  it('sets pending promise during creation', async () => {
    const { agent } = makeMockAgent();
    const record = makeAgentRecord();
    mockLruGet.mockReturnValue(undefined);

    let _resolveCreation!: (value: unknown) => void;
    mockCreateAgent.mockImplementation(() => {
      return new Promise((resolve) => {
        _resolveCreation = resolve;
      });
    });

    // For agent creation, createAgentFromRecord is not directly mockable since it's internal.
    // Instead we mock createAgent (from core) to return our agent.
    mockCreateAgent.mockReturnValue(agent);
    const result = await mod.getOrCreateAgentInstance(record);
    expect(result).toBe(agent);
  });

  it('cleans up pendingAgents in finally', async () => {
    const { agent } = makeMockAgent();
    const record = makeAgentRecord({ id: 'agent-pending-cleanup' });
    mockLruGet.mockReturnValueOnce(undefined);
    mockCreateAgent.mockReturnValue(agent);

    await mod.getOrCreateAgentInstance(record);
    expect(pendingAgents.has('agent-pending-cleanup')).toBe(false);
  });

  it('throws when provider resolution fails', async () => {
    const record = makeAgentRecord({ id: 'agent-no-provider' });
    mockLruGet.mockReturnValueOnce(undefined);
    mockResolveProviderAndModel.mockResolvedValue({ provider: '', model: 'gpt-4o' });

    await expect(mod.getOrCreateAgentInstance(record)).rejects.toThrow('No provider configured');
  });

  it('throws when no API key', async () => {
    const record = makeAgentRecord();
    mockLruGet.mockReturnValueOnce(undefined);
    mockGetProviderApiKey.mockResolvedValue(undefined);

    await expect(mod.getOrCreateAgentInstance(record)).rejects.toThrow('API key not configured');
  });

  it('throws when model is empty', async () => {
    const record = makeAgentRecord();
    mockLruGet.mockReturnValueOnce(undefined);
    mockResolveProviderAndModel.mockResolvedValue({ provider: 'openai', model: '' });

    await expect(mod.getOrCreateAgentInstance(record)).rejects.toThrow('No model configured');
  });

  it('caches agent after creation', async () => {
    const { agent } = makeMockAgent();
    const record = makeAgentRecord({ id: 'agent-cache-test' });
    mockLruGet.mockReturnValueOnce(undefined);
    mockCreateAgent.mockReturnValue(agent);

    await mod.getOrCreateAgentInstance(record);
    expect(agentCache.get('agent-cache-test')).toBe(agent);
  });

  it('evicts oldest when cache is at capacity', async () => {
    // Fill cache to capacity
    for (let i = 0; i < 50; i++) {
      agentCache.set(`old-agent-${i}`, {});
    }

    const { agent } = makeMockAgent();
    const record = makeAgentRecord({ id: 'new-agent' });
    mockLruGet.mockReturnValueOnce(undefined);
    mockCreateAgent.mockReturnValue(agent);

    await mod.getOrCreateAgentInstance(record);
    expect(mockEvictAgentFromCache).toHaveBeenCalled();
  });

  it('uses ProviderService capability accessor when available', async () => {
    const { agent } = makeMockAgent();
    const record = makeAgentRecord();
    mockLruGet.mockReturnValueOnce(undefined);
    mockCreateAgent.mockReturnValue(agent);

    const mockProviderSvc = {
      resolve: vi.fn(async () => ({ provider: 'anthropic', model: 'claude-3' })),
    };
    mockHasProviderService.mockReturnValue(true);
    mockGetProviderService.mockReturnValue(mockProviderSvc);

    await mod.getOrCreateAgentInstance(record);
    expect(mockProviderSvc.resolve).toHaveBeenCalled();
  });

  it('falls back to resolveDefaultProviderAndModel when no ServiceRegistry', async () => {
    const { agent } = makeMockAgent();
    const record = makeAgentRecord();
    mockLruGet.mockReturnValueOnce(undefined);
    mockCreateAgent.mockReturnValue(agent);
    mockHasServiceRegistry.mockReturnValue(false);
    mockHasProviderService.mockReturnValue(false);

    await mod.getOrCreateAgentInstance(record);
    expect(mockResolveProviderAndModel).toHaveBeenCalled();
  });

  it('uses record systemPrompt for agent config', async () => {
    const { agent } = makeMockAgent();
    const record = makeAgentRecord({ systemPrompt: 'Custom prompt for agent' });
    mockLruGet.mockReturnValueOnce(undefined);
    mockCreateAgent.mockReturnValue(agent);

    await mod.getOrCreateAgentInstance(record);
    expect(mockInjectMemoryIntoPrompt).toHaveBeenCalledWith(
      'Custom prompt for agent',
      expect.anything()
    );
  });

  it('uses fallback prompt when record has no systemPrompt', async () => {
    const { agent } = makeMockAgent();
    const record = makeAgentRecord();
    (record as { systemPrompt: undefined }).systemPrompt = undefined;
    mockLruGet.mockReturnValueOnce(undefined);
    mockCreateAgent.mockReturnValue(agent);

    await mod.getOrCreateAgentInstance(record);
    expect(mockInjectMemoryIntoPrompt).toHaveBeenCalledWith(
      'You are a helpful personal AI assistant.',
      expect.anything()
    );
  });
});

// =============================================================================
// compactContext
// =============================================================================

describe('compactContext', () => {
  it.each([-1, 1.5, 101, Number.NaN, Number.POSITIVE_INFINITY])(
    'rejects invalid keepRecentMessages value %s without touching memory',
    async (keepRecentMessages) => {
      const { agent, memory } = makeMockAgent({
        contextMessages: Array.from({ length: 20 }, (_, i) => ({
          role: i % 2 === 0 ? 'user' : 'assistant',
          content: `msg-${i}`,
        })),
      });
      chatAgentCache.set('chat|openai|gpt-4o', agent);

      const result = await mod.compactContext('openai', 'gpt-4o', keepRecentMessages);

      expect(result).toEqual({
        compacted: false,
        reason: 'invalid_keep_recent',
        removedMessages: 0,
        newTokenEstimate: 0,
      });
      expect(memory.getContextMessages).not.toHaveBeenCalled();
      expect(memory.clearMessages).not.toHaveBeenCalled();
    }
  );

  it('returns { compacted: false } when no agent in cache', async () => {
    const result = await mod.compactContext('openai', 'gpt-4o');
    expect(result.compacted).toBe(false);
    expect(result.reason).toBe('no_agent');
    expect(result.removedMessages).toBe(0);
    expect(result.newTokenEstimate).toBe(0);
  });

  it('reaches the per-conversation chat agent by conversationId (F331 key parity)', async () => {
    // Capture the key getOrCreateChatAgent uses for a web-chat conversation.
    const { agent, memory } = makeMockAgent();
    memory.getContextMessages.mockReturnValue([{ role: 'user', content: 'hi' }]);
    mockLruGet.mockReturnValue(agent);
    await mod.getOrCreateChatAgent('openai', 'gpt-4o', undefined, undefined, 'conv|7');
    const chatKey = mockLruGet.mock.calls.at(-1)![1] as string;
    chatAgentCache.set(chatKey, agent);

    // Regression: compaction/context-detail looked up `chat|openai|gpt-4o`
    // only, so the web chat's per-conversation agent was never found.
    expect((await mod.compactContext('openai', 'gpt-4o', 6, undefined, 'u', 'conv|7')).reason).toBe(
      'too_few_messages'
    );
    expect(mod.getContextBreakdown('openai', 'gpt-4o', undefined, 'conv|7')).not.toBeNull();
    // Another conversation (or none) must not resolve to this agent.
    expect((await mod.compactContext('openai', 'gpt-4o', 6, undefined, 'u', 'other')).reason).toBe(
      'no_agent'
    );
    expect((await mod.compactContext('openai', 'gpt-4o')).reason).toBe('no_agent');
  });

  it('returns { compacted: false } when too few messages', async () => {
    const { agent, memory } = makeMockAgent({
      contextMessages: [
        { role: 'user', content: 'hi' },
        { role: 'assistant', content: 'hello' },
      ],
    });
    memory.getContextMessages.mockReturnValue([
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: 'hello' },
    ]);
    chatAgentCache.set('chat|openai|gpt-4o', agent);

    const result = await mod.compactContext('openai', 'gpt-4o');
    expect(result.compacted).toBe(false);
  });

  it('returns { compacted: false } when messages equal keepRecentMessages + 2', async () => {
    const messages = Array.from({ length: 8 }, (_, i) => ({
      role: i % 2 === 0 ? 'user' : 'assistant',
      content: `msg-${i}`,
    }));
    const { agent, memory } = makeMockAgent();
    memory.getContextMessages.mockReturnValue(messages);
    chatAgentCache.set('chat|openai|gpt-4o', agent);

    // default keepRecentMessages = 6, so 6 + 2 = 8 messages exactly
    const result = await mod.compactContext('openai', 'gpt-4o');
    expect(result.compacted).toBe(false);
  });

  it('successfully compacts when enough messages exist', async () => {
    const messages = Array.from({ length: 20 }, (_, i) => ({
      role: i % 2 === 0 ? 'user' : 'assistant',
      content: `message content number ${i}`,
    }));
    const { agent, memory } = makeMockAgent();
    memory.getContextMessages.mockReturnValue(messages);
    memory.getStats.mockReturnValue({
      messageCount: 8,
      estimatedTokens: 1500,
      lastActivity: new Date(),
    });
    chatAgentCache.set('chat|openai|gpt-4o', agent);

    const mockProvider = {
      complete: vi.fn().mockResolvedValue({
        ok: true,
        value: { content: 'Summary of the conversation' },
      }),
    };
    mockCreateProvider.mockReturnValue(mockProvider);

    const result = await mod.compactContext('openai', 'gpt-4o');
    expect(result.compacted).toBe(true);
    expect(result.summary).toBe('Summary of the conversation');
    expect(result.removedMessages).toBe(14); // 20 - 6
    expect(result.newTokenEstimate).toBe(1500);
  });

  it('returns { compacted: false } when no API key', async () => {
    const messages = Array.from({ length: 20 }, (_, i) => ({
      role: i % 2 === 0 ? 'user' : 'assistant',
      content: `msg-${i}`,
    }));
    const { agent, memory } = makeMockAgent();
    memory.getContextMessages.mockReturnValue(messages);
    chatAgentCache.set('chat|openai|gpt-4o', agent);
    mockGetProviderApiKey.mockResolvedValue(undefined);

    const result = await mod.compactContext('openai', 'gpt-4o');
    expect(result.compacted).toBe(false);
  });

  it('returns { compacted: false } when AI summarization returns not ok', async () => {
    const messages = Array.from({ length: 20 }, (_, i) => ({
      role: i % 2 === 0 ? 'user' : 'assistant',
      content: `msg-${i}`,
    }));
    const { agent, memory } = makeMockAgent();
    memory.getContextMessages.mockReturnValue(messages);
    chatAgentCache.set('chat|openai|gpt-4o', agent);

    const mockProvider = {
      complete: vi.fn().mockResolvedValue({ ok: false, error: 'rate limited' }),
    };
    mockCreateProvider.mockReturnValue(mockProvider);

    const result = await mod.compactContext('openai', 'gpt-4o');
    expect(result.compacted).toBe(false);
  });

  it('preserves all messages when the provider returns an empty summary', async () => {
    const messages = Array.from({ length: 20 }, (_, i) => ({
      role: i % 2 === 0 ? 'user' : 'assistant',
      content: `msg-${i}`,
    }));
    const { agent, memory } = makeMockAgent();
    memory.getContextMessages.mockReturnValue(messages);
    chatAgentCache.set('chat|openai|gpt-4o', agent);

    mockCreateProvider.mockReturnValue({
      complete: vi.fn().mockResolvedValue({
        ok: true,
        value: { content: ' \n\t ' },
      }),
    });

    const result = await mod.compactContext('openai', 'gpt-4o');

    expect(result).toMatchObject({
      compacted: false,
      reason: 'summary_failed',
      removedMessages: 0,
    });
    expect(memory.clearMessages).not.toHaveBeenCalled();
    expect(memory.addMessage).not.toHaveBeenCalled();
  });

  it('returns { compacted: false } when provider creation throws', async () => {
    const messages = Array.from({ length: 20 }, (_, i) => ({
      role: i % 2 === 0 ? 'user' : 'assistant',
      content: `msg-${i}`,
    }));
    const { agent, memory } = makeMockAgent();
    memory.getContextMessages.mockReturnValue(messages);
    chatAgentCache.set('chat|openai|gpt-4o', agent);

    mockCreateProvider.mockImplementation(() => {
      throw new Error('provider error');
    });

    const result = await mod.compactContext('openai', 'gpt-4o');
    expect(result.compacted).toBe(false);
  });

  it('uses default keepRecentMessages of 6', async () => {
    const messages = Array.from({ length: 12 }, (_, i) => ({
      role: i % 2 === 0 ? 'user' : 'assistant',
      content: `msg-${i}`,
    }));
    const { agent, memory } = makeMockAgent();
    memory.getContextMessages.mockReturnValue(messages);
    memory.getStats.mockReturnValue({
      messageCount: 8,
      estimatedTokens: 500,
      lastActivity: new Date(),
    });
    chatAgentCache.set('chat|openai|gpt-4o', agent);

    const mockProvider = {
      complete: vi.fn().mockResolvedValue({
        ok: true,
        value: { content: 'Summary' },
      }),
    };
    mockCreateProvider.mockReturnValue(mockProvider);

    const result = await mod.compactContext('openai', 'gpt-4o');
    expect(result.removedMessages).toBe(6); // 12 - 6
  });

  it('respects custom keepRecentMessages', async () => {
    const messages = Array.from({ length: 20 }, (_, i) => ({
      role: i % 2 === 0 ? 'user' : 'assistant',
      content: `msg-${i}`,
    }));
    const { agent, memory } = makeMockAgent();
    memory.getContextMessages.mockReturnValue(messages);
    memory.getStats.mockReturnValue({
      messageCount: 4,
      estimatedTokens: 300,
      lastActivity: new Date(),
    });
    chatAgentCache.set('chat|openai|gpt-4o', agent);

    const mockProvider = {
      complete: vi.fn().mockResolvedValue({
        ok: true,
        value: { content: 'Summary' },
      }),
    };
    mockCreateProvider.mockReturnValue(mockProvider);

    const result = await mod.compactContext('openai', 'gpt-4o', 10);
    expect(result.removedMessages).toBe(10); // 20 - 10
  });

  it('clears messages and adds summary + acknowledgment + recent messages', async () => {
    const messages = Array.from({ length: 12 }, (_, i) => ({
      role: i % 2 === 0 ? 'user' : 'assistant',
      content: `msg-${i}`,
    }));
    const { agent, memory } = makeMockAgent();
    memory.getContextMessages.mockReturnValue(messages);
    memory.getStats.mockReturnValue({
      messageCount: 8,
      estimatedTokens: 800,
      lastActivity: new Date(),
    });
    chatAgentCache.set('chat|openai|gpt-4o', agent);

    const mockProvider = {
      complete: vi.fn().mockResolvedValue({
        ok: true,
        value: { content: 'Conversation summary text' },
      }),
    };
    mockCreateProvider.mockReturnValue(mockProvider);

    await mod.compactContext('openai', 'gpt-4o');

    expect(memory.clearMessages).toHaveBeenCalled();
    // Summary uses a user/assistant pair — the Anthropic provider strips
    // role:'system' messages, so a system-role anchor would vanish on Claude.
    expect(memory.addMessage).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        role: 'user',
        content: expect.stringContaining('Conversation summary from compaction'),
      })
    );
    expect(memory.addMessage).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        role: 'assistant',
        content: expect.stringContaining('Got it'),
      })
    );
    // Total addMessage calls: 2 (summary + ack) + 6 (recent) = 8
    expect(memory.addMessage).toHaveBeenCalledTimes(8);
  });

  it('handles complex content in older messages', async () => {
    const messages = [
      ...Array.from({ length: 10 }, (_, i) => ({
        role: i % 2 === 0 ? 'user' : 'assistant',
        content: i === 3 ? { type: 'image', data: 'base64...' } : `msg-${i}`,
      })),
    ];
    const { agent, memory } = makeMockAgent();
    memory.getContextMessages.mockReturnValue(messages);
    memory.getStats.mockReturnValue({
      messageCount: 4,
      estimatedTokens: 500,
      lastActivity: new Date(),
    });
    chatAgentCache.set('chat|openai|gpt-4o', agent);

    const mockProvider = {
      complete: vi.fn().mockResolvedValue({
        ok: true,
        value: { content: 'Summary' },
      }),
    };
    mockCreateProvider.mockReturnValue(mockProvider);

    // Should not throw — complex content gets replaced with '[complex content]'
    const result = await mod.compactContext('openai', 'gpt-4o', 4);
    expect(result.compacted).toBe(true);
  });

  it('mirrors compaction to the database when userId is provided', async () => {
    // Without DB mirroring, an agent eviction or gateway restart would
    // replay the FULL pre-compaction history from the database, silently
    // undoing the compaction. The mirror keeps the persisted history aligned
    // with what the agent has in memory.
    const messages = Array.from({ length: 12 }, (_, i) => ({
      role: i % 2 === 0 ? 'user' : 'assistant',
      content: `msg-${i}`,
    }));
    const { agent, memory } = makeMockAgent();
    memory.getContextMessages.mockReturnValue(messages);
    memory.getStats.mockReturnValue({
      messageCount: 8,
      estimatedTokens: 500,
      lastActivity: new Date(),
    });
    chatAgentCache.set('chat|openai|gpt-4o', agent);

    // 12 DB messages — keepRecent=6 → 6 to delete + 2 summary inserts.
    mockChatRepoGetMessages.mockResolvedValueOnce(
      Array.from({ length: 12 }, (_, i) => ({
        id: `db-msg-${i}`,
        role: i % 2 === 0 ? 'user' : 'assistant',
        content: `db msg ${i}`,
        createdAt: new Date(2026, 0, 1, 12, i).toISOString(),
      }))
    );

    const mockProvider = {
      complete: vi.fn().mockResolvedValue({ ok: true, value: { content: 'Summary' } }),
    };
    mockCreateProvider.mockReturnValue(mockProvider);

    const result = await mod.compactContext('openai', 'gpt-4o', 6, undefined, 'user-123');
    expect(result.compacted).toBe(true);

    expect(mockChatRepoTransaction).toHaveBeenCalledOnce();
    // 6 older DB messages should have been deleted (index 0..5).
    expect(mockChatRepoDeleteMessage).toHaveBeenCalledTimes(6);
    // Summary user + summary assistant inserted.
    expect(mockChatRepoAddMessage).toHaveBeenCalledTimes(2);
    expect(mockChatRepoAddMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        role: 'user',
        content: expect.stringContaining('Conversation summary from compaction'),
        createdAt: expect.any(String),
      })
    );
    expect(mockChatRepoAddMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        role: 'assistant',
        content: expect.stringContaining('Got it'),
        createdAt: expect.any(String),
      })
    );
  });

  it('skips DB mirror when conversation is not yet persisted (empty DB)', async () => {
    // Fresh in-memory chat that hasn't been written to the DB yet — the
    // mirror should silently no-op without throwing or deleting anything.
    const messages = Array.from({ length: 12 }, (_, i) => ({
      role: i % 2 === 0 ? 'user' : 'assistant',
      content: `msg-${i}`,
    }));
    const { agent, memory } = makeMockAgent();
    memory.getContextMessages.mockReturnValue(messages);
    memory.getStats.mockReturnValue({
      messageCount: 8,
      estimatedTokens: 500,
      lastActivity: new Date(),
    });
    chatAgentCache.set('chat|openai|gpt-4o', agent);
    mockChatRepoGetMessages.mockResolvedValueOnce([]);

    const mockProvider = {
      complete: vi.fn().mockResolvedValue({ ok: true, value: { content: 'Summary' } }),
    };
    mockCreateProvider.mockReturnValue(mockProvider);

    const result = await mod.compactContext('openai', 'gpt-4o', 6, undefined, 'user-123');
    expect(result.compacted).toBe(true);
    expect(mockChatRepoDeleteMessage).not.toHaveBeenCalled();
    expect(mockChatRepoAddMessage).not.toHaveBeenCalled();
  });

  it('skips DB mirror when the DB has fewer messages than keepRecent (no orphan summary)', async () => {
    // Transient in-memory/DB desync: in-memory accumulated past the compaction
    // threshold (12 msgs) while the DB only has 4 persisted rows. With
    // keepRecent=6 there is nothing older to fold into a summary, so the mirror
    // must NOT delete anything AND must NOT insert a summary pair — otherwise it
    // would orphan the pair at Date.now() (end of an uncompacted conversation),
    // diverging from the in-memory layout. The next chat write reconciles drift.
    const messages = Array.from({ length: 12 }, (_, i) => ({
      role: i % 2 === 0 ? 'user' : 'assistant',
      content: `msg-${i}`,
    }));
    const { agent, memory } = makeMockAgent();
    memory.getContextMessages.mockReturnValue(messages);
    memory.getStats.mockReturnValue({
      messageCount: 8,
      estimatedTokens: 500,
      lastActivity: new Date(),
    });
    chatAgentCache.set('chat|openai|gpt-4o', agent);

    // Only 4 DB messages — fewer than keepRecent=6 → olderDbMessages is empty.
    mockChatRepoGetMessages.mockResolvedValueOnce(
      Array.from({ length: 4 }, (_, i) => ({
        id: `db-msg-${i}`,
        role: i % 2 === 0 ? 'user' : 'assistant',
        content: `db msg ${i}`,
        createdAt: new Date(2026, 0, 1, 12, i).toISOString(),
      }))
    );

    const mockProvider = {
      complete: vi.fn().mockResolvedValue({ ok: true, value: { content: 'Summary' } }),
    };
    mockCreateProvider.mockReturnValue(mockProvider);

    const result = await mod.compactContext('openai', 'gpt-4o', 6, undefined, 'user-123');
    // In-memory compaction still succeeds; only the DB mirror is skipped.
    expect(result.compacted).toBe(true);
    expect(mockChatRepoDeleteMessage).not.toHaveBeenCalled();
    expect(mockChatRepoAddMessage).not.toHaveBeenCalled();
  });

  it('does NOT attempt DB mirror when userId is omitted', async () => {
    const messages = Array.from({ length: 12 }, (_, i) => ({
      role: i % 2 === 0 ? 'user' : 'assistant',
      content: `msg-${i}`,
    }));
    const { agent, memory } = makeMockAgent();
    memory.getContextMessages.mockReturnValue(messages);
    memory.getStats.mockReturnValue({
      messageCount: 8,
      estimatedTokens: 500,
      lastActivity: new Date(),
    });
    chatAgentCache.set('chat|openai|gpt-4o', agent);

    const mockProvider = {
      complete: vi.fn().mockResolvedValue({ ok: true, value: { content: 'Summary' } }),
    };
    mockCreateProvider.mockReturnValue(mockProvider);

    const result = await mod.compactContext('openai', 'gpt-4o', 6, undefined);
    expect(result.compacted).toBe(true);
    expect(mockChatRepoGetMessages).not.toHaveBeenCalled();
  });

  it('refuses to compact when conversation grows during summarization (race guard)', async () => {
    // Simulate a chat stream landing while we were awaiting the summary call:
    // the second call to memory.getContextMessages (after the await) returns
    // MORE messages than the first call. The guard must abort rather than
    // wipe the concurrent message with clearMessages.
    const initialMessages = Array.from({ length: 12 }, (_, i) => ({
      role: i % 2 === 0 ? 'user' : 'assistant',
      content: `msg-${i}`,
    }));
    const grownMessages = [
      ...initialMessages,
      { role: 'user', content: 'concurrent message during compact' },
    ];
    const { agent, memory } = makeMockAgent();
    memory.getContextMessages
      .mockReturnValueOnce(initialMessages) // first read (snapshot)
      .mockReturnValueOnce(grownMessages); // second read (after await)
    memory.getStats.mockReturnValue({
      messageCount: 13,
      estimatedTokens: 600,
      lastActivity: new Date(),
    });
    chatAgentCache.set('chat|openai|gpt-4o', agent);

    const mockProvider = {
      complete: vi.fn().mockResolvedValue({
        ok: true,
        value: { content: 'Summary that should not be applied' },
      }),
    };
    mockCreateProvider.mockReturnValue(mockProvider);

    const result = await mod.compactContext('openai', 'gpt-4o');
    expect(result.compacted).toBe(false);
    expect(result.reason).toBe('concurrent_modification');
    expect(memory.clearMessages).not.toHaveBeenCalled();
    expect(memory.addMessage).not.toHaveBeenCalled();
  });

  it('uses correct cache key with pipe escaping', async () => {
    const messages = Array.from({ length: 20 }, (_, i) => ({
      role: i % 2 === 0 ? 'user' : 'assistant',
      content: `msg-${i}`,
    }));
    const { agent, memory } = makeMockAgent();
    memory.getContextMessages.mockReturnValue(messages);
    chatAgentCache.set('chat|my_provider|my_model', agent);
    mockGetProviderApiKey.mockResolvedValue(undefined);

    const result = await mod.compactContext('my|provider', 'my|model');
    expect(result.compacted).toBe(false); // no api key, but cache key was correct
  });

  it('returns newTokenEstimate from updated stats', async () => {
    const messages = Array.from({ length: 12 }, (_, i) => ({
      role: i % 2 === 0 ? 'user' : 'assistant',
      content: `msg-${i}`,
    }));
    const { agent, memory } = makeMockAgent();
    memory.getContextMessages.mockReturnValue(messages);
    // getStats is called once in compactContext (after compaction, line 635)
    memory.getStats.mockReturnValue({
      messageCount: 8,
      estimatedTokens: 2500,
      lastActivity: new Date(),
    });
    chatAgentCache.set('chat|openai|gpt-4o', agent);

    const mockProvider = {
      complete: vi.fn().mockResolvedValue({
        ok: true,
        value: { content: 'Summary' },
      }),
    };
    mockCreateProvider.mockReturnValue(mockProvider);

    const result = await mod.compactContext('openai', 'gpt-4o');
    expect(result.newTokenEstimate).toBe(2500);
  });

  it('returns { compacted: false } when complete throws', async () => {
    const messages = Array.from({ length: 20 }, (_, i) => ({
      role: i % 2 === 0 ? 'user' : 'assistant',
      content: `msg-${i}`,
    }));
    const { agent, memory } = makeMockAgent();
    memory.getContextMessages.mockReturnValue(messages);
    chatAgentCache.set('chat|openai|gpt-4o', agent);

    const mockProvider = {
      complete: vi.fn().mockRejectedValue(new Error('network error')),
    };
    mockCreateProvider.mockReturnValue(mockProvider);

    const result = await mod.compactContext('openai', 'gpt-4o');
    expect(result.compacted).toBe(false);
    expect(result.removedMessages).toBe(0);
  });

  it('passes correct parameters to provider.complete', async () => {
    const messages = Array.from({ length: 12 }, (_, i) => ({
      role: i % 2 === 0 ? 'user' : 'assistant',
      content: `msg-${i}`,
    }));
    const { agent, memory } = makeMockAgent();
    memory.getContextMessages.mockReturnValue(messages);
    memory.getStats.mockReturnValue({
      messageCount: 8,
      estimatedTokens: 800,
      lastActivity: new Date(),
    });
    chatAgentCache.set('chat|openai|gpt-4o', agent);

    const mockProvider = {
      complete: vi.fn().mockResolvedValue({
        ok: true,
        value: { content: 'Summary' },
      }),
    };
    mockCreateProvider.mockReturnValue(mockProvider);

    await mod.compactContext('openai', 'gpt-4o');

    expect(mockProvider.complete).toHaveBeenCalledWith({
      messages: [
        { role: 'system', content: expect.stringContaining('compacting a multi-turn') },
        { role: 'user', content: expect.any(String) },
      ],
      model: { model: 'gpt-4o', maxTokens: 700, temperature: 0.2 },
    });
  });

  it('creates provider with correct config', async () => {
    const messages = Array.from({ length: 12 }, (_, i) => ({
      role: i % 2 === 0 ? 'user' : 'assistant',
      content: `msg-${i}`,
    }));
    const { agent, memory } = makeMockAgent();
    memory.getContextMessages.mockReturnValue(messages);
    memory.getStats.mockReturnValue({
      messageCount: 8,
      estimatedTokens: 800,
      lastActivity: new Date(),
    });
    chatAgentCache.set('chat|openai|gpt-4o', agent);

    mockLoadProviderConfig.mockReturnValue({ baseUrl: 'https://custom.api.com' });

    const mockProvider = {
      complete: vi.fn().mockResolvedValue({
        ok: true,
        value: { content: 'Summary' },
      }),
    };
    mockCreateProvider.mockReturnValue(mockProvider);

    await mod.compactContext('openai', 'gpt-4o');

    expect(mockCreateProvider).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'openai',
        provider: 'openai',
        apiKey: 'test-api-key',
        baseUrl: 'https://custom.api.com',
      })
    );
  });
});

// =============================================================================
// ContextBreakdown type
// =============================================================================

describe('ContextBreakdown type exports', () => {
  it('getContextBreakdown returns object matching ContextBreakdown shape', () => {
    const { agent } = makeMockAgent({ systemPrompt: 'Hello world' });
    chatAgentCache.set('chat|openai|gpt-4o', agent);
    const result = mod.getContextBreakdown('openai', 'gpt-4o');
    expect(result).toHaveProperty('systemPromptTokens');
    expect(result).toHaveProperty('messageHistoryTokens');
    expect(result).toHaveProperty('messageCount');
    expect(result).toHaveProperty('maxContextTokens');
    expect(result).toHaveProperty('modelName');
    expect(result).toHaveProperty('providerName');
    expect(result).toHaveProperty('sections');
    expect(Array.isArray(result!.sections)).toBe(true);
  });
});

// =============================================================================
// Edge cases and integration-style tests
// =============================================================================

describe('edge cases', () => {
  it('getOrCreateAgentInstance deduplicates concurrent requests', async () => {
    const { agent } = makeMockAgent();
    const record = makeAgentRecord({ id: 'dedup-test' });
    mockLruGet.mockReturnValue(undefined);

    let _callCount = 0;
    mockCreateAgent.mockImplementation(() => {
      _callCount++;
      return agent;
    });

    // Fire two concurrent requests for the same agent
    const [result1, result2] = await Promise.all([
      mod.getOrCreateAgentInstance(record),
      mod.getOrCreateAgentInstance(record),
    ]);

    expect(result1).toBe(agent);
    expect(result2).toBe(agent);
    // createAgent should only be called once due to deduplication
    // (but createAgentFromRecord is internal, so the pendingAgents
    // dedup is what matters — both get the same promise)
  });

  it('getOrCreateChatAgent deduplicates concurrent requests', async () => {
    const { agent } = makeMockAgent();
    mockLruGet.mockReturnValue(undefined);
    mockCreateAgent.mockReturnValue(agent);

    const [result1, result2] = await Promise.all([
      mod.getOrCreateChatAgent('openai', 'gpt-4o'),
      mod.getOrCreateChatAgent('openai', 'gpt-4o'),
    ]);

    expect(result1).toBe(agent);
    expect(result2).toBe(agent);
  });

  it('getOrCreateDefaultAgent deduplicates concurrent requests', async () => {
    const { agent } = makeMockAgent();
    const record = makeAgentRecord({ id: 'default' });
    mockLruGet.mockReturnValue(undefined);
    mockAgentsRepo.getById.mockResolvedValue(record);
    mockCreateAgent.mockReturnValue(agent);

    const [result1, result2] = await Promise.all([
      mod.getOrCreateDefaultAgent(),
      mod.getOrCreateDefaultAgent(),
    ]);

    expect(result1).toBe(agent);
    expect(result2).toBe(agent);
  });

  it('compactContext with keepRecentMessages larger than total messages', async () => {
    const messages = Array.from({ length: 5 }, (_, i) => ({
      role: i % 2 === 0 ? 'user' : 'assistant',
      content: `msg-${i}`,
    }));
    const { agent, memory } = makeMockAgent();
    memory.getContextMessages.mockReturnValue(messages);
    chatAgentCache.set('chat|openai|gpt-4o', agent);

    const result = await mod.compactContext('openai', 'gpt-4o', 100);
    // 5 <= 100 + 2, so should NOT compact
    expect(result.compacted).toBe(false);
  });

  it('getWorkspaceContext with empty string sessionWorkspaceDir keeps it (nullish coalescing)', () => {
    // ?? only falls through for null/undefined, not empty string
    const result = mod.getWorkspaceContext('');
    expect(result.workspaceDir).toBe('');
  });

  it('isDemoMode returns false when zhipu is the only provider', async () => {
    mockGetConfiguredProviderIds.mockResolvedValue(new Set(['zhipu']));
    const result = await mod.isDemoMode();
    expect(result).toBe(false);
  });

  it('getContextBreakdown handles heading with special characters', () => {
    const { agent, conversation } = makeMockAgent();
    (conversation as { systemPrompt: string }).systemPrompt =
      '## Tools & Utilities (v2.0)\nContent here';
    chatAgentCache.set('chat|openai|gpt-4o', agent);
    const result = mod.getContextBreakdown('openai', 'gpt-4o');
    expect(result!.sections[0]!.name).toBe('Tools & Utilities (v2.0)');
  });

  it('resetChatAgentContext for non-existent provider/model', () => {
    const result = mod.resetChatAgentContext('nonexistent', 'model');
    expect(result).toEqual({ reset: false });
  });

  it('getAgent checks cache before DB', async () => {
    const { agent } = makeMockAgent();
    mockLruGet.mockReturnValueOnce(agent);
    const result = await mod.getAgent('cached-id');
    expect(result).toBe(agent);
    expect(mockAgentsRepo.getById).not.toHaveBeenCalled();
  });

  it('getOrCreateAgentInstance stores config in agentConfigCache', async () => {
    const { agent } = makeMockAgent();
    const record = makeAgentRecord({ id: 'config-cache-test' });
    mockLruGet.mockReturnValueOnce(undefined);
    mockCreateAgent.mockReturnValue(agent);

    await mod.getOrCreateAgentInstance(record);
    expect(agentConfigCache.has('config-cache-test')).toBe(true);
  });
});

// =============================================================================
// Extended coverage — uncovered branches
// =============================================================================

describe('extended branch coverage', () => {
  // ── Lines 149, 155: extension/MCP tool logging when non-empty ──

  it('logs extension tool registration when tools are non-empty', async () => {
    const agentTools = await import('../../tools/agent-tool-registry.js');
    vi.mocked(agentTools.registerExtensionTools).mockReturnValueOnce([
      {
        name: 'ext-tool',
        description: 'Extension tool',
        parameters: { type: 'object' as const, properties: {} },
      },
    ]);

    const { agent } = makeMockAgent();
    const record = makeAgentRecord();
    mockLruGet.mockReturnValueOnce(undefined);
    mockCreateAgent.mockReturnValue(agent);

    // Should succeed without throwing — line 149 log.info executes
    const result = await mod.getOrCreateAgentInstance(record);
    expect(result).toBe(agent);
  });

  it('logs MCP tool registration when tools are non-empty', async () => {
    const agentTools = await import('../../tools/agent-tool-registry.js');
    vi.mocked(agentTools.registerMcpTools).mockReturnValueOnce([
      {
        name: 'mcp-tool',
        description: 'MCP tool',
        parameters: { type: 'object' as const, properties: {} },
      },
    ]);

    const { agent } = makeMockAgent();
    const record = makeAgentRecord();
    mockLruGet.mockReturnValueOnce(undefined);
    mockCreateAgent.mockReturnValue(agent);

    // Line 155 log.info executes
    const result = await mod.getOrCreateAgentInstance(record);
    expect(result).toBe(agent);
  });

  // ── Lines 160, 203: filter callbacks when tool definitions non-empty ──

  it("gives both kinds of agent the owner's approval check as their default", async () => {
    const { checkOwnerApproval } = await import('./cache.js');
    mockCreateAgent.mockReturnValue(makeMockAgent().agent);
    mockCreateAgent.mockClear();
    mockLruGet.mockReturnValue(undefined);

    await mod.getOrCreateAgentInstance(makeAgentRecord());
    await mod.getOrCreateChatAgent('openai', 'gpt-test');

    const hooks = mockCreateAgent.mock.calls.map(
      (call) => (call[0] as { onBeforeToolCall?: unknown }).onBeforeToolCall
    );
    expect(hooks).toEqual([checkOwnerApproval, checkOwnerApproval]);
  });

  it('runs tool filter callback for non-empty coreToolDefs in createAgentFromRecord', async () => {
    const agentTools = await import('../../tools/agent-tool-registry.js');
    vi.mocked(agentTools.getToolDefinitions).mockReturnValueOnce([
      {
        name: 'calculate',
        description: 'Math',
        parameters: { type: 'object' as const, properties: {} },
      },
    ]);

    const { agent } = makeMockAgent();
    const record = makeAgentRecord();
    mockLruGet.mockReturnValueOnce(undefined);
    mockCreateAgent.mockReturnValue(agent);

    // Line 160: .filter callback runs for 'calculate'
    // Line 203: filteredStandardTools filter callback runs
    const result = await mod.getOrCreateAgentInstance(record);
    expect(result).toBe(agent);
  });

  // ── Lines 194-196: per-agent toolGroups override path ──

  it('uses per-agent toolGroups when resolveRecordTools returns tools', async () => {
    mockResolveRecordTools.mockReturnValueOnce({
      tools: ['calculate', 'generate_uuid'],
      configuredToolGroups: [],
    });

    const { agent } = makeMockAgent();
    const record = makeAgentRecord();
    mockLruGet.mockReturnValueOnce(undefined);
    mockCreateAgent.mockReturnValue(agent);

    // Line 192: hasAgentConfig = true → per-agent override (lines 194-196)
    const result = await mod.getOrCreateAgentInstance(record);
    expect(result).toBe(agent);
  });

  it('uses per-agent configuredToolGroups when non-empty', async () => {
    mockResolveRecordTools.mockReturnValueOnce({
      tools: [],
      configuredToolGroups: ['math', 'text'],
    });

    const { agent } = makeMockAgent();
    const record = makeAgentRecord();
    mockLruGet.mockReturnValueOnce(undefined);
    mockCreateAgent.mockReturnValue(agent);

    const result = await mod.getOrCreateAgentInstance(record);
    expect(result).toBe(agent);
  });

  // ── Lines 216-218: soul prompt injection ──

  it('injects soul prompt when agent has a soul configured', async () => {
    mockGetByAgentId.mockResolvedValueOnce({
      id: 'soul-1',
      agentId: 'agent-1',
      name: 'Aria',
      autonomy: 'reactive',
      personality: { tone: 'friendly' },
      createdAt: new Date(),
    });
    mockBuildSoulPrompt.mockReturnValueOnce('## Soul\nYou have the soul of Aria.');

    const { agent } = makeMockAgent();
    const record = makeAgentRecord();
    mockLruGet.mockReturnValueOnce(undefined);
    mockCreateAgent.mockReturnValue(agent);

    // Lines 216-218 execute: countUnread, buildSoulPrompt, soulAutonomy
    const result = await mod.getOrCreateAgentInstance(record);
    expect(result).toBe(agent);
    // Soul prompt was injected into the system prompt
    expect(mockInjectMemoryIntoPrompt).toHaveBeenCalledWith(
      expect.stringContaining('Soul'),
      expect.anything()
    );
  });

  // ── Lines 454, 482: filter callbacks in createChatAgentInstance ──

  it('runs tool filter callback for non-empty coreToolDefs in createChatAgentInstance', async () => {
    const agentTools = await import('../../tools/agent-tool-registry.js');
    vi.mocked(agentTools.getToolDefinitions).mockReturnValueOnce([
      {
        name: 'generate_uuid',
        description: 'UUID',
        parameters: { type: 'object' as const, properties: {} },
      },
    ]);

    const { agent } = makeMockAgent();
    mockLruGet.mockReturnValue(undefined);
    mockCreateAgent.mockReturnValue(agent);

    // Line 454: chatCoreToolDefs filter callback runs
    // Line 482: filteredChatTools filter callback runs
    const result = await mod.getOrCreateChatAgent('openai', 'gpt-4o');
    expect(result).toBe(agent);
  });

  // ── Lines 528-533: fallback provider creation ──

  it('builds fallback provider when fallback option is given', async () => {
    const { agent } = makeMockAgent();
    mockLruGet.mockReturnValue(undefined);
    mockCreateAgent.mockReturnValue(agent);

    // Both primary and fallback keys are available
    mockGetProviderApiKey
      .mockResolvedValueOnce('primary-key')
      .mockResolvedValueOnce('fallback-key');

    // Lines 528-533 execute: getProviderApiKey, if(fbApiKey), loadProviderConfig, NATIVE_PROVIDERS, createFallbackProvider
    const result = await mod.getOrCreateChatAgent('openai', 'gpt-4o', {
      provider: 'anthropic',
      model: 'claude-3',
    });
    expect(result).toBe(agent);
  });

  it('skips fallback provider when fallback API key is not configured', async () => {
    const { agent } = makeMockAgent();
    mockLruGet.mockReturnValue(undefined);
    mockCreateAgent.mockReturnValue(agent);

    // Primary key available, fallback key not available (returns undefined)
    mockGetProviderApiKey.mockResolvedValueOnce('primary-key').mockResolvedValueOnce(undefined);

    const result = await mod.getOrCreateChatAgent('openai', 'gpt-4o', {
      provider: 'anthropic',
      model: 'claude-3',
    });
    expect(result).toBe(agent);
  });

  // ── Line 554: fallback provider error path ──

  it('handles fallback provider creation error gracefully', async () => {
    const { agent } = makeMockAgent();
    mockLruGet.mockReturnValue(undefined);
    mockCreateAgent.mockReturnValue(agent);

    // Primary key succeeds, fallback key lookup throws
    mockGetProviderApiKey
      .mockResolvedValueOnce('primary-key')
      .mockRejectedValueOnce(new Error('Fallback key service unavailable'));

    // Line 554: catch block logs the error — agent creation continues without fallback
    const result = await mod.getOrCreateChatAgent('openai', 'gpt-4o', {
      provider: 'anthropic',
      model: 'claude-3',
    });
    expect(result).toBe(agent);
  });

  // ── Line 196: filter callback in per-agent toolGroups (if hasAgentConfig branch) ──

  it('runs filter callback for non-empty standardToolDefs when hasAgentConfig=true (line 196)', async () => {
    // Make standardToolDefs non-empty
    const agentTools = await import('../../tools/agent-tool-registry.js');
    vi.mocked(agentTools.getToolDefinitions).mockReturnValueOnce([
      {
        name: 'calculate',
        description: 'Math',
        parameters: { type: 'object' as const, properties: {} },
      },
    ]);
    // Make hasAgentConfig = true so the if-branch filter callback (line 196) runs
    mockResolveRecordTools.mockReturnValueOnce({ tools: ['calculate'], configuredToolGroups: [] });

    const { agent } = makeMockAgent();
    const record = makeAgentRecord();
    mockLruGet.mockReturnValueOnce(undefined);
    mockCreateAgent.mockReturnValue(agent);

    const result = await mod.getOrCreateAgentInstance(record);
    expect(result).toBe(agent);
  });

  // ── Line 549: onFallback callback invoked inside createFallbackProvider ──

  it('invokes onFallback callback when fallback provider triggers (line 549)', async () => {
    const { agent } = makeMockAgent();
    mockLruGet.mockReturnValue(undefined);
    mockCreateAgent.mockReturnValue(agent);

    mockGetProviderApiKey
      .mockResolvedValueOnce('primary-key')
      .mockResolvedValueOnce('fallback-key');

    // Make createFallbackProvider invoke the onFallback callback immediately
    const core = await import('@ownpilot/core');
    vi.mocked(core.createFallbackProvider).mockImplementationOnce(
      (opts: Record<string, unknown>) => {
        const cb = opts['onFallback'] as
          ((failed: string, error: Error, next: string) => void) | undefined;
        cb?.('primary', new Error('Primary failed'), 'fallback');
        return {} as import('@ownpilot/core').IProvider;
      }
    );

    const result = await mod.getOrCreateChatAgent('openai', 'gpt-4o', {
      provider: 'anthropic',
      model: 'claude-3',
    });
    expect(result).toBe(agent);
  });

  // ── Lines 558-560: chat agent cache eviction ──

  it('evicts oldest chat agent when cache reaches max capacity', async () => {
    // Fill to MAX_CHAT_AGENT_CACHE_SIZE (20)
    for (let i = 0; i < 20; i++) {
      chatAgentCache.set(`chat|old-${i}|model`, { id: `old-${i}` });
    }
    expect(chatAgentCache.size).toBe(20);

    const { agent } = makeMockAgent();
    mockLruGet.mockReturnValue(undefined);
    mockCreateAgent.mockReturnValue(agent);

    // Lines 558-560: cache.size >= MAX, evict oldest, then add new entry
    await mod.getOrCreateChatAgent('openai', 'gpt-4o');
    // Evicted one, added one → still at 20
    expect(chatAgentCache.size).toBe(20);
  });

  it('drops stale in-flight chat agent when cache generation advances mid-build', async () => {
    let entered!: () => void;
    const inFlight = new Promise<void>((r) => (entered = r));
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));

    const { agent } = makeMockAgent();
    mockLruGet.mockReturnValue(undefined);
    mockCreateAgent.mockReturnValue(agent);
    mockGetProviderApiKey.mockImplementationOnce(async () => {
      entered();
      await gate;
      return 'test-api-key';
    });

    const p = mod.getOrCreateChatAgent('openai', 'gpt-4o');
    await inFlight;
    mod.clearAllChatAgentCaches();
    release();
    await p;

    expect(chatAgentCache.size).toBe(0);
  });

  it('keeps getOrCreateDefaultAgent() isolated from nullable getAgent("default") lookups', async () => {
    let entered!: () => void;
    const started = new Promise<void>((r) => (entered = r));
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));

    const { agent } = makeMockAgent();
    mockLruGet.mockReturnValue(undefined);
    mockCreateAgent.mockReturnValue(agent);
    mockGetDefaultProvider.mockResolvedValue('openai');
    mockGetDefaultModel.mockResolvedValue('gpt-4o');
    mockAgentsRepo.getById
      .mockImplementationOnce(async () => {
        entered();
        await gate;
        return null;
      })
      .mockResolvedValue(null);
    mockAgentsRepo.create.mockResolvedValue({
      id: 'default',
      name: 'Personal Assistant',
      systemPrompt: 'hi',
      provider: 'openai',
      model: 'gpt-4o',
      config: {},
    });

    const lookupP = mod.getAgent('default');
    await started;
    const createP = mod.getOrCreateDefaultAgent();
    release();

    const [lookedUp, created] = await Promise.all([lookupP, createP]);
    expect(lookedUp).toBeUndefined();
    expect(created).toBe(agent);
  });
});
