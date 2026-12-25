/**
 * Chat Routes Tests
 *
 * Comprehensive test suite for chat endpoints, conversation history,
 * logs, and context management.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Hono } from 'hono';

// ─── Mock Repository Instances ───────────────────────────────────

// Use hoisted refs so the second mock (line ~415) can reference the same object
const mockChatRepo = vi.hoisted(() => ({
  listConversations: vi.fn(),
  countConversations: vi.fn(),
  getConversation: vi.fn(),
  getConversationWithMessages: vi.fn(),
  deleteConversation: vi.fn(),
  deleteConversations: vi.fn(),
  deleteOldConversations: vi.fn(),
  archiveConversations: vi.fn(),
  updateConversation: vi.fn(),
  saveConversation: vi.fn(),
  saveMessage: vi.fn(),
}));

const mockLogsRepo = vi.hoisted(() => ({
  list: vi.fn(),
  getStats: vi.fn(),
  getLog: vi.fn(),
  clearAll: vi.fn(),
  deleteOldLogs: vi.fn(),
  create: vi.fn(),
}));

// ─── Mock Dependencies ───────────────────────────────────────────

vi.mock('../../db/repositories/index.js', () => ({
  ChatRepository: vi.fn(function () {
    return mockChatRepo;
  }),
  LogsRepository: vi.fn(function () {
    return mockLogsRepo;
  }),
}));

const mockAgent = {
  getMemory: vi.fn(() => ({
    get: vi.fn(),
    delete: vi.fn(() => true),
  })),
  getConversation: vi.fn(() => ({ id: 'conv-1', systemPrompt: 'test' })),
  loadConversation: vi.fn(() => true),
  setWorkspaceDir: vi.fn(),
  updateSystemPrompt: vi.fn(),
  getTools: vi.fn(() => []),
  chat: vi.fn(async () => ({
    response: 'AI response',
    toolCalls: [],
    usage: { promptTokens: 10, completionTokens: 20, totalTokens: 30 },
    finishReason: 'stop',
  })),
  reset: vi.fn(() => ({ id: 'new-conv' })),
  setExecutionPermissions: vi.fn(),
  setRequestApproval: vi.fn(),
  setMaxToolCalls: vi.fn(),
  setAdditionalTools: vi.fn(),
  clearAdditionalTools: vi.fn(),
  getAllToolDefinitions: vi.fn(() => []),
};

vi.mock('../agents/index.js', () => ({
  getAgent: vi.fn(),
  getCliCorrelationId: vi.fn(() => undefined),
  getOrCreateDefaultAgent: vi.fn(async () => mockAgent),
  getOrCreateChatAgent: vi.fn(async () => mockAgent),
  isDemoMode: vi.fn(async () => false),
  getDefaultModel: vi.fn(async () => 'gpt-4'),
  getWorkspaceContext: vi.fn(() => ({
    workspaceDir: '/tmp/test',
    homeDir: '/home/test',
    tempDir: '/tmp',
  })),
  getSessionInfo: vi.fn(() => ({
    sessionId: 'conv-1',
    messageCount: 2,
    estimatedTokens: 500,
    maxContextTokens: 128000,
    contextFillPercent: 1,
  })),
  resetChatAgentContext: vi.fn(() => ({ reset: true, newSessionId: 'new-session-1' })),
  clearAllChatAgentCaches: vi.fn(() => 3),
}));

vi.mock('../../services/usage-tracking.js', () => ({
  usageTracker: {
    record: vi.fn(),
  },
  checkBudget: vi.fn(async () => ({ allowed: true })),
}));

// Pull the SAME checkBudget reference that the route under test sees, so
// we can override it per-test. `vi.mock` is hoisted above this import
// (vitest's auto-hoist) and replaces the module's exports; importing here
// gets the mocked object, not the real one.
import { checkBudget as mockCheckBudget } from '../../services/usage-tracking.js';

vi.mock('../../audit/index.js', () => ({
  logChatEvent: vi.fn(async () => {}),
}));

vi.mock('../../workspace/file-workspace.js', () => ({
  getOrCreateSessionWorkspacePath: vi.fn(() => '/tmp/ws/session-1'),
  getOrCreateSessionWorkspace: vi.fn(() => ({ id: 'session-1', path: '/tmp/ws/session-1' })),
  getSessionWorkspace: vi.fn(),
}));

vi.mock('../../utils/index.js', () => ({
  extractSuggestions: vi.fn((content: string) => ({ content, suggestions: [] })),
  extractMemoriesFromResponse: vi.fn((content: string) => ({ content, memories: [] })),
  normalizeChatWidgets: vi.fn((content: string) => content),
}));

vi.mock('../../ws/server.js', () => ({
  wsGateway: {
    broadcast: vi.fn(),
  },
}));

// Mock transitive dependencies that get loaded by non-mocked modules
vi.mock('../custom-tools.js', () => ({
  executeCustomToolTool: vi.fn(),
  executeActiveCustomTool: vi.fn(),
  getActiveCustomToolDefinitions: vi.fn(async () => []),
}));

vi.mock('../memories.js', () => ({
  executeMemoryTool: vi.fn(),
}));

vi.mock('../goals.js', () => ({
  executeGoalTool: vi.fn(),
}));

vi.mock('../custom-data.js', () => ({
  executeCustomDataTool: vi.fn(),
}));

vi.mock('../../tools/personal-data-tools.js', () => ({
  executePersonalDataTool: vi.fn(),
}));

vi.mock('../../tools/index.js', () => ({
  TRIGGER_TOOLS: [],
  executeTriggerTool: vi.fn(),
  PLAN_TOOLS: [],
  executePlanTool: vi.fn(),
  SOUL_COMMUNICATION_TOOLS: [],
  executeSoulCommunicationTool: vi.fn(),
}));

// Mock the usage-tracking service so tests can flip budget decisions per-case.
// (mockCheckBudget is imported once at the top of the file — see line ~104.)

vi.mock('../../db/repositories/model-configs.js', () => ({
  modelConfigsRepo: {
    getModel: vi.fn(async () => null),
    saveModel: vi.fn(),
    listModels: vi.fn(async () => []),
    deleteModel: vi.fn(),
  },
  ModelConfigsRepository: vi.fn(),
}));

vi.mock('../../tools/config-tools.js', () => ({
  CONFIG_TOOLS: [],
  executeConfigTool: vi.fn(),
}));

const mockResolveForProcess = vi.hoisted(() =>
  vi.fn(async () => ({
    provider: 'openai',
    model: 'gpt-4',
    fallbackProvider: null,
    fallbackModel: null,
    source: 'global',
  }))
);

vi.mock('../../services/llm/model-routing.js', () => ({
  resolveForProcess: mockResolveForProcess,
}));

vi.mock('../settings.js', () => ({
  hasApiKey: vi.fn(() => true),
  getApiKey: vi.fn(() => 'test-key'),
  resolveDefaultProviderAndModel: vi.fn(async (p: string, m: string) => ({
    provider: p,
    model: m,
  })),
  getDefaultProvider: vi.fn(() => 'openai'),
  getDefaultModel: vi.fn(() => 'gpt-4'),
}));

vi.mock('../../db/seeds/default-agents.js', () => ({
  getDefaultAgents: vi.fn(() => []),
}));

vi.mock('@ownpilot/core/agent', () => ({
  getDefaultModelForProvider: vi.fn(() => ({ id: 'catalog-default' })),
  debugLog: {
    getRecent: vi.fn(() => []),
  },
  DEFAULT_EXECUTION_PERMISSIONS: {
    enabled: false,
    mode: 'local',
    execute_javascript: 'blocked',
    execute_python: 'blocked',
    execute_shell: 'blocked',
    compile_code: 'blocked',
    package_manager: 'blocked',
  },
  createDynamicToolRegistry: vi.fn(() => ({
    register: vi.fn(),
    execute: vi.fn(),
    getAllTools: vi.fn(() => []),
    getDefinitions: vi.fn(() => []),
  })),
  getToolDefinitions: vi.fn(() => []),
  ToolRegistry: vi.fn(function () {
    return {
      register: vi.fn(),
      has: vi.fn(),
      getDefinitions: vi.fn(() => []),
      setConfigCenter: vi.fn(),
    };
  }),
  registerAllTools: vi.fn(),
  registerCoreTools: vi.fn(),
  injectMemoryIntoPrompt: vi.fn(async (prompt: string) => ({ systemPrompt: prompt })),
  createAgent: vi.fn(),
  MEMORY_TOOLS: [],
  GOAL_TOOLS: [],
  CUSTOM_DATA_TOOLS: [],
  PERSONAL_DATA_TOOLS: [],
  DYNAMIC_TOOL_DEFINITIONS: [],
  ALL_TOOLS: [],
  TOOL_GROUPS: {},
  TOOL_SEARCH_TAGS: {},
  TOOL_MAX_LIMITS: {},
  applyToolLimits: vi.fn((_n: string, a: unknown) => a),
  getProviderConfig: vi.fn(() => null),
  Agent: vi.fn(),
}));

// Stands in for the message pipeline: runs the agent and answers the way the
// agent-execution stage does.
const mockBus = vi.hoisted(() => ({ process: vi.fn() }));

async function runAgentLikeTheBus(
  message: { content: string },
  options: { context: { agent: { chat: (text: string) => Promise<unknown> } } }
) {
  const result = (await options.context.agent.chat(message.content)) as {
    ok: boolean;
    value?: { id: string; content: string; toolCalls: unknown[]; usage?: Record<string, number> };
    error?: { message: string };
  };
  const usage = result.value?.usage;
  return {
    response: {
      id: result.value?.id ?? 'failed',
      content: result.value?.content ?? '',
      metadata: {
        toolCalls: result.value?.toolCalls,
        tokens: usage && { input: usage.promptTokens, output: usage.completionTokens },
        error: result.error?.message,
      },
    },
    stages: ['agent-execution'],
  };
}

vi.mock('@ownpilot/core/services', () => ({
  getMessageBus: () => mockBus,
  hasServiceRegistry: vi.fn(() => true),
  getServiceRegistry: vi.fn(() => ({
    tryGet: vi.fn(() => null),
    get: vi.fn((token: { name: string }) => {
      const services: Record<string, unknown> = {
        database: { listTables: vi.fn(async () => []) },
      };
      return services[token.name];
    }),
  })),
  Services: {
    MessageBus: { name: 'messageBus' },
    Provider: { name: 'provider' },
    Database: { name: 'database' },
  },
  // routes/chat.ts migrated from resolveForProcess() to
  // getLLMRouter().pick({ process }). Route the new accessor through the
  // existing mockResolveForProcess so test overrides via
  // vi.mocked(resolveForProcess).mockResolvedValue(...) still take effect.
  getLLMRouter: () => ({
    pick: (_opts: { process: string }) => mockResolveForProcess(),
    getContextWindow: vi.fn(() => 128000),
    getMaxOutput: vi.fn(() => 4096),
    computeMemoryMaxTokens: vi.fn(() => 8192),
    calculateCost: vi.fn(() => 0),
  }),
}));

vi.mock('@ownpilot/core/plugins', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getDefaultPluginRegistry: vi.fn(async () => ({ getAllTools: () => [] })),
}));

vi.mock('@ownpilot/core/costs', () => ({
  // BUDGET-001: chat route's pre-spend check uses these from @ownpilot/core.
  // Returning a tiny positive cost keeps the budget check on the happy path
  // in the pre-existing tests; the dedicated budget tests mock checkBudget
  // directly to override the result.
  estimateCost: vi.fn((_provider: string, _model: string, text: string, outTokens = 500) => ({
    provider: _provider,
    model: _model,
    estimatedInputTokens: Math.ceil((text ?? '').length / 4),
    estimatedOutputTokens: outTokens,
    estimatedCost: 0.001,
    withinBudget: true,
  })),
  formatCost: vi.fn((n: number) => `${n.toFixed(4)}`),
}));

vi.mock('../../services/memory-service.js', () => ({
  getMemoryService: vi.fn(() => ({
    extractMemories: vi.fn(async () => []),
  })),
}));

vi.mock('../../services/goal-service.js', () => ({
  getGoalService: vi.fn(() => ({
    updateProgress: vi.fn(async () => {}),
  })),
}));

vi.mock('../../tracing/index.js', () => ({
  traceToolCallStart: vi.fn(() => Date.now()),
  traceToolCallEnd: vi.fn(),
  traceMemoryOp: vi.fn(),
  traceDbWrite: vi.fn(),
  traceDbRead: vi.fn(),
  createTraceContext: vi.fn(() => ({
    duration: 0,
    toolCalls: [],
    modelCalls: [],
    autonomyChecks: [],
    dbOperations: { reads: 0, writes: 0 },
    memoryOps: { adds: 0, recalls: 0 },
    triggersFired: [],
    errors: [],
    events: [],
    request: {},
    response: {},
    retries: [],
  })),
  withTraceContextAsync: vi.fn(async (_ctx: unknown, fn: () => Promise<unknown>) => fn()),
  traceInfo: vi.fn(),
  traceError: vi.fn(),
  traceModelCall: vi.fn(),
  traceAutonomyCheck: vi.fn(),
  getTraceSummary: vi.fn(() => ({
    totalDuration: 100,
    toolCalls: [],
    modelCalls: [
      { provider: 'openai', model: 'gpt-4', tokens: { input: 10, output: 20 }, duration: 100 },
    ],
    autonomyChecks: [],
    dbOperations: [],
    memoryOps: [],
    triggersFired: [],
    errors: [],
    events: [],
  })),
}));

vi.mock('../../db/repositories/model-configs.js', () => ({
  modelConfigsRepo: {
    getModel: vi.fn(async () => null),
  },
}));

const mockExecPermRepo = vi.hoisted(() => ({
  get: vi.fn(async () => ({
    enabled: false,
    mode: 'local',
    execute_javascript: 'blocked',
    execute_python: 'blocked',
    execute_shell: 'blocked',
    compile_code: 'blocked',
    package_manager: 'blocked',
  })),
}));

vi.mock('../../db/repositories/execution-permissions.js', () => ({
  executionPermissionsRepo: mockExecPermRepo,
}));

vi.mock('../../services/log.js', () => ({
  getLog: vi.fn(() => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  })),
}));

vi.mock('../../assistant/index.js', () => ({
  buildEnhancedSystemPrompt: vi.fn(async (prompt: string) => ({
    prompt,
    stats: { memoriesUsed: 0, goalsUsed: 0 },
  })),
  checkToolCallApproval: vi.fn(async () => ({ approved: true })),
  extractMemories: vi.fn(async () => []),
  updateGoalProgress: vi.fn(async () => {}),
  evaluateTriggers: vi.fn(async () => []),
}));

const mockSaveStreamingChat = vi.fn(async () => {});
const mockRunPostChatProcessing = vi.fn();

vi.mock('../../services/conversation-service.js', () => ({
  ConversationService: vi.fn(function () {
    return {
      saveLog: vi.fn(async () => {}),
      saveStreamingChat: (...args: unknown[]) => mockSaveStreamingChat(...args),
      saveStreamingLog: vi.fn(async () => {}),
    };
  }),
  runPostChatProcessing: (...args: unknown[]) => mockRunPostChatProcessing(...args),
  toAttachmentMeta: (attachments: Array<Record<string, unknown>> | undefined) =>
    attachments?.map((a) => ({
      type: a.type,
      mimeType: a.mimeType,
      filename: a.filename,
      size: a.size,
    })),
}));

vi.mock('../../services/chat/prompt.js', () => ({
  buildExecutionSystemPrompt: vi.fn(() => '\n\n## Code Execution\nCode execution is DISABLED.'),
  buildToolCatalog: vi.fn(async () => null),
  generateDemoResponse: vi.fn((_msg: string, _p: string, _m: string) => 'This is a demo response.'),
}));

vi.mock('../../services/chat/streaming.js', () => ({
  processStreamingViaBus: vi.fn(),
  wireStreamApproval: vi.fn(),
}));

vi.mock('../../services/chat/state.js', () => ({
  promptInitializedConversations: new Set(),
  lastExecPermHash: new Map(),
  execPermHash: vi.fn(() => 'hash-1'),
  boundedSetAdd: vi.fn(),
  boundedMapSet: vi.fn(),
}));

const mockIsBlockedUrl = vi.hoisted(() => vi.fn(() => false));
const mockIsPrivateUrlAsync = vi.hoisted(() => vi.fn(async () => false));
// H-S4 fix added isPrivateUrlAsyncFresh — uncached re-validation right
// before the actual fetch. Same default as isPrivateUrlAsync.
const mockIsPrivateUrlAsyncFresh = vi.hoisted(() => vi.fn(async () => false));

vi.mock('../../utils/ssrf.js', () => ({
  isBlockedUrl: (...args: unknown[]) => mockIsBlockedUrl(...args),
  isPrivateUrlAsync: (...args: unknown[]) => mockIsPrivateUrlAsync(...args),
  isPrivateUrlAsyncFresh: (...args: unknown[]) => mockIsPrivateUrlAsyncFresh(...args),
  resolvePublicAddressesFresh: async (...args: unknown[]) =>
    (await mockIsPrivateUrlAsyncFresh(...args)) ? null : [{ address: '93.184.216.34', family: 4 }],
}));

// ─── Import route + mocked modules ──────────────────────────────

import { chatRoutes } from './index.js';
import { processStreamingViaBus } from '../../services/chat/streaming.js';
import { errorHandler } from '../../middleware/error-handler.js';
import {
  getAgent,
  getOrCreateDefaultAgent,
  getOrCreateChatAgent,
  isDemoMode,
  getDefaultModel,
  resetChatAgentContext,
  clearAllChatAgentCaches,
} from '../agents/index.js';
import { promptInitializedConversations } from '../../services/chat/state.js';
import { resolveForProcess } from '../../services/llm/model-routing.js';

// ─── Helpers ─────────────────────────────────────────────────────

function mockConversation(
  overrides: Partial<{
    id: string;
    userId: string;
    title: string;
    agentId: string;
    agentName: string;
    provider: string;
    model: string;
    messageCount: number;
    isArchived: boolean;
    createdAt: Date;
    updatedAt: Date;
  }> = {}
) {
  return {
    id: overrides.id ?? 'conv-1',
    userId: overrides.userId ?? 'user-1',
    title: overrides.title ?? 'Test Conversation',
    agentId: overrides.agentId ?? 'agent-1',
    agentName: overrides.agentName ?? 'Test Agent',
    provider: overrides.provider ?? 'openai',
    model: overrides.model ?? 'gpt-4',
    messageCount: overrides.messageCount ?? 5,
    isArchived: overrides.isArchived ?? false,
    createdAt: overrides.createdAt ?? new Date('2024-01-01'),
    updatedAt: overrides.updatedAt ?? new Date('2024-01-02'),
  };
}

function mockLog(
  overrides: Partial<{
    id: string;
    type: string;
    conversationId: string;
    provider: string;
    model: string;
    statusCode: number;
    durationMs: number;
    inputTokens: number;
    outputTokens: number;
    error: string | null;
    createdAt: Date;
  }> = {}
) {
  return {
    id: overrides.id ?? 'log-1',
    type: overrides.type ?? 'chat',
    conversationId: overrides.conversationId ?? 'conv-1',
    provider: overrides.provider ?? 'openai',
    model: overrides.model ?? 'gpt-4',
    statusCode: overrides.statusCode ?? 200,
    durationMs: overrides.durationMs ?? 150,
    inputTokens: overrides.inputTokens ?? 100,
    outputTokens: overrides.outputTokens ?? 50,
    error: overrides.error ?? null,
    createdAt: overrides.createdAt ?? new Date('2024-01-01'),
  };
}

// ─── Tests ───────────────────────────────────────────────────────

describe('Chat Routes', () => {
  let app: Hono;

  beforeEach(() => {
    app = new Hono();
    app.onError(errorHandler);
    app.route('/chat', chatRoutes);
    vi.clearAllMocks();

    // Reset default mock returns
    vi.mocked(isDemoMode).mockResolvedValue(false);
    vi.mocked(getDefaultModel).mockResolvedValue('gpt-4');
    vi.mocked(getAgent).mockResolvedValue(undefined);
    vi.mocked(getOrCreateDefaultAgent).mockResolvedValue(mockAgent);
    vi.mocked(getOrCreateChatAgent).mockResolvedValue(mockAgent);
    vi.mocked(resetChatAgentContext).mockReturnValue({
      reset: true,
      newSessionId: 'new-session-1',
    });
    vi.mocked(clearAllChatAgentCaches).mockReturnValue(3);
    vi.mocked(resolveForProcess).mockResolvedValue({
      provider: 'openai',
      model: 'gpt-4',
      fallbackProvider: null,
      fallbackModel: null,
      source: 'global',
    });

    // Reset repository mocks
    mockChatRepo.listConversations.mockResolvedValue([]);
    mockChatRepo.countConversations.mockResolvedValue(0);
    mockChatRepo.getConversation.mockResolvedValue(null);
    mockChatRepo.getConversationWithMessages.mockResolvedValue(null);
    mockChatRepo.deleteConversation.mockResolvedValue(false);
    mockChatRepo.deleteConversations.mockResolvedValue(0);
    mockChatRepo.deleteOldConversations.mockResolvedValue(0);
    mockChatRepo.archiveConversations.mockResolvedValue(0);
    mockChatRepo.updateConversation.mockResolvedValue(null);

    mockLogsRepo.list.mockResolvedValue([]);
    mockLogsRepo.getLog.mockResolvedValue(null);
    mockLogsRepo.getStats.mockResolvedValue({});
    mockLogsRepo.clearAll.mockResolvedValue(0);
    mockLogsRepo.deleteOldLogs.mockResolvedValue(0);

    // Reset agent mock
    mockAgent.getMemory.mockReturnValue({
      get: vi.fn(),
      delete: vi.fn(() => true),
    });
    mockAgent.loadConversation.mockReturnValue(true);
    mockBus.process.mockImplementation(runAgentLikeTheBus);
    mockAgent.chat.mockResolvedValue({
      ok: true,
      value: {
        id: 'msg-1',
        content: 'AI response',
        toolCalls: [],
        usage: { promptTokens: 10, completionTokens: 20, totalTokens: 30 },
        finishReason: 'stop',
      },
    });
  });

  // ─── POST / - Send Chat Message ──────────────────────────────

  describe('POST /chat - Send message', () => {
    it('should return demo response in demo mode', async () => {
      vi.mocked(isDemoMode).mockResolvedValue(true);

      const res = await app.request('/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: 'Hello!' }),
      });

      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.success).toBe(true);
      expect(data.data.conversationId).toBe('demo');
      expect(data.data.response).toBeDefined();
      expect(typeof data.data.response).toBe('string');
      expect(data.data.model).toBeDefined();
    });

    it('should return 400 when message is missing', async () => {
      const res = await app.request('/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });

      expect(res.status).toBe(400);
      const data = await res.json();
      expect(data.success).toBe(false);
    });

    it('should return 400 for invalid JSON', async () => {
      const res = await app.request('/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: 'invalid json',
      });

      expect(res.status).toBe(400);
    });

    it('should return 400 when no model available in non-demo mode', async () => {
      vi.mocked(resolveForProcess).mockResolvedValue({
        provider: 'unknown-provider',
        model: null,
        fallbackProvider: null,
        fallbackModel: null,
        source: 'global',
      });

      const res = await app.request('/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: 'Hello' }),
      });

      expect(res.status).toBe(400);
      const data = await res.json();
      expect(data.success).toBe(false);
      expect(data.error.message).toContain('No model available');
    });

    it('should return 404 when agentId not found', async () => {
      vi.mocked(getAgent).mockResolvedValue(undefined);

      const res = await app.request('/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: 'Hello', agentId: 'nonexistent' }),
      });

      expect(res.status).toBe(404);
      const data = await res.json();
      expect(data.error.message).toContain('Agent not found');
    });
  });

  // ─── GET /conversations/:id ──────────────────────────────────

  describe('GET /chat/conversations/:id - Get conversation', () => {
    it('should return empty conversation in demo mode', async () => {
      vi.mocked(isDemoMode).mockResolvedValue(true);

      const res = await app.request('/chat/conversations/conv-1');

      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.success).toBe(true);
      expect(data.data.id).toBe('conv-1');
      expect(data.data.messages).toEqual([]);
    });

    it('should return 404 when agent not found', async () => {
      mockChatRepo.getConversation.mockResolvedValue(mockConversation());
      vi.mocked(getAgent).mockResolvedValue(undefined);

      const res = await app.request('/chat/conversations/conv-1?agentId=nonexistent');

      expect(res.status).toBe(404);
      const data = await res.json();
      expect(data.error.message).toContain('Agent not found');
    });

    it('should return 404 when conversation not found', async () => {
      mockAgent.getMemory.mockReturnValue({
        get: vi.fn(() => undefined),
        delete: vi.fn(),
      });

      const res = await app.request('/chat/conversations/nonexistent');

      expect(res.status).toBe(404);
      const data = await res.json();
      expect(data.success).toBe(false);
      expect(data.error.code).toBe('NOT_FOUND');
    });

    it('should return conversation with messages', async () => {
      mockChatRepo.getConversation.mockResolvedValue(mockConversation());
      const mockConv = {
        id: 'conv-1',
        systemPrompt: 'Be helpful.',
        messages: [
          { role: 'user', content: 'Hello', toolCalls: undefined, toolResults: undefined },
          { role: 'assistant', content: 'Hi!', toolCalls: undefined, toolResults: undefined },
        ],
        createdAt: new Date('2024-01-01'),
        updatedAt: new Date('2024-01-02'),
      };

      mockAgent.getMemory.mockReturnValue({
        get: vi.fn(() => mockConv),
        delete: vi.fn(),
      });

      const res = await app.request('/chat/conversations/conv-1');

      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.success).toBe(true);
      expect(data.data.id).toBe('conv-1');
      expect(data.data.systemPrompt).toBe('Be helpful.');
      expect(data.data.messages).toHaveLength(2);
    });
  });

  // ─── DELETE /conversations/:id ────────────────────────────────

  describe('DELETE /chat/conversations/:id - Delete conversation', () => {
    it('should return success in demo mode', async () => {
      vi.mocked(isDemoMode).mockResolvedValue(true);

      const res = await app.request('/chat/conversations/conv-1', {
        method: 'DELETE',
      });

      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.success).toBe(true);
    });

    it('should return 404 when agent not found', async () => {
      vi.mocked(getAgent).mockResolvedValue(undefined);

      const res = await app.request('/chat/conversations/conv-1?agentId=nonexistent', {
        method: 'DELETE',
      });

      expect(res.status).toBe(404);
    });

    it('should delete conversation successfully', async () => {
      mockChatRepo.getConversation.mockResolvedValue(mockConversation());
      mockAgent.getMemory.mockReturnValue({
        get: vi.fn(() => ({ id: 'conv-1', messages: [] })),
        delete: vi.fn(() => true),
      });
      mockChatRepo.deleteConversation.mockResolvedValue(true);

      const res = await app.request('/chat/conversations/conv-1', {
        method: 'DELETE',
      });

      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.success).toBe(true);
    });

    it('should return 404 when conversation not found in memory', async () => {
      mockAgent.getMemory.mockReturnValue({
        get: vi.fn(),
        delete: vi.fn(() => false),
      });

      const res = await app.request('/chat/conversations/nonexistent', {
        method: 'DELETE',
      });

      expect(res.status).toBe(404);
    });
  });

  // ─── GET /history ─────────────────────────────────────────────

  describe('GET /chat/history - List conversations', () => {
    it('should return empty list', async () => {
      mockChatRepo.listConversations.mockResolvedValue([]);

      const res = await app.request('/chat/history');

      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.success).toBe(true);
      expect(data.data.conversations).toEqual([]);
      expect(data.data.total).toBe(0);
    });

    it('should return conversations with pagination', async () => {
      const convs = [mockConversation(), mockConversation({ id: 'conv-2', title: 'Second' })];
      mockChatRepo.listConversations.mockResolvedValue(convs);

      const res = await app.request('/chat/history?limit=10&offset=0');

      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.data.conversations).toHaveLength(2);
      expect(data.data.conversations[0].id).toBe('conv-1');
      expect(data.data.conversations[0].title).toBe('Test Conversation');
      expect(data.data.conversations[0].createdAt).toBe('2024-01-01T00:00:00.000Z');
      expect(data.data.limit).toBe(10);
      expect(data.data.offset).toBe(0);
    });

    it('should pass search and filter params', async () => {
      mockChatRepo.listConversations.mockResolvedValue([]);

      await app.request('/chat/history?search=test&agentId=agent-1&archived=true');

      expect(mockChatRepo.listConversations).toHaveBeenCalledWith(
        expect.objectContaining({
          search: 'test',
          agentId: 'agent-1',
          isArchived: true,
        })
      );
    });
  });

  // ─── GET /history/:id ─────────────────────────────────────────

  describe('GET /chat/history/:id - Get conversation detail', () => {
    it('should return 404 when conversation not found', async () => {
      mockChatRepo.getConversationWithMessages.mockResolvedValue(null);

      const res = await app.request('/chat/history/nonexistent');

      expect(res.status).toBe(404);
      const data = await res.json();
      expect(data.error.code).toBe('NOT_FOUND');
    });

    it('should return conversation with messages', async () => {
      const conv = mockConversation();
      const msgs = [
        {
          id: 'msg-1',
          role: 'user',
          content: 'Hello',
          provider: 'openai',
          model: 'gpt-4',
          toolCalls: null,
          trace: null,
          isError: false,
          createdAt: new Date('2024-01-01'),
        },
        {
          id: 'msg-2',
          role: 'assistant',
          content: 'Hi!',
          provider: 'openai',
          model: 'gpt-4',
          toolCalls: null,
          trace: null,
          isError: false,
          createdAt: new Date('2024-01-01'),
        },
      ];
      mockChatRepo.getConversationWithMessages.mockResolvedValue({
        conversation: conv,
        messages: msgs,
      });

      const res = await app.request('/chat/history/conv-1');

      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.data.conversation.id).toBe('conv-1');
      expect(data.data.conversation.title).toBe('Test Conversation');
      expect(data.data.messages).toHaveLength(2);
      expect(data.data.messages[0].role).toBe('user');
      expect(data.data.messages[1].content).toBe('Hi!');
    });
  });

  // ─── DELETE /history/:id ───────────────────────────────────────

  describe('DELETE /chat/history/:id - Delete from history', () => {
    it('should delete conversation successfully', async () => {
      mockChatRepo.deleteConversation.mockResolvedValue(true);

      const res = await app.request('/chat/history/conv-1', {
        method: 'DELETE',
      });

      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.success).toBe(true);
      expect(data.data.deleted).toBe(true);
    });

    it('should return 404 when conversation not found', async () => {
      mockChatRepo.deleteConversation.mockResolvedValue(false);

      const res = await app.request('/chat/history/nonexistent', {
        method: 'DELETE',
      });

      expect(res.status).toBe(404);
      const data = await res.json();
      expect(data.error.code).toBe('NOT_FOUND');
    });
  });

  // ─── PATCH /history/:id/archive ────────────────────────────────

  describe('PATCH /chat/history/:id/archive - Archive conversation', () => {
    it('should archive conversation', async () => {
      mockChatRepo.updateConversation.mockResolvedValue({
        ...mockConversation(),
        isArchived: true,
      });

      const res = await app.request('/chat/history/conv-1/archive', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ archived: true }),
      });

      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.success).toBe(true);
      expect(data.data.archived).toBe(true);
    });

    it('should unarchive conversation', async () => {
      mockChatRepo.updateConversation.mockResolvedValue({
        ...mockConversation(),
        isArchived: false,
      });

      const res = await app.request('/chat/history/conv-1/archive', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ archived: false }),
      });

      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.data.archived).toBe(false);
    });

    it('should return 404 when conversation not found', async () => {
      mockChatRepo.updateConversation.mockResolvedValue(null);

      const res = await app.request('/chat/history/nonexistent/archive', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ archived: true }),
      });

      expect(res.status).toBe(404);
    });
  });

  // ─── GET /logs ─────────────────────────────────────────────────

  describe('GET /chat/logs - Get logs', () => {
    it('should return empty log list', async () => {
      mockLogsRepo.list.mockResolvedValue([]);

      const res = await app.request('/chat/logs');

      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.success).toBe(true);
      expect(data.data.logs).toEqual([]);
      expect(data.data.total).toBe(0);
    });

    it('should return logs with pagination', async () => {
      const logs = [mockLog(), mockLog({ id: 'log-2', type: 'tool' })];
      mockLogsRepo.list.mockResolvedValue(logs);

      const res = await app.request('/chat/logs?limit=50&offset=10');

      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.data.logs).toHaveLength(2);
      expect(data.data.logs[0].id).toBe('log-1');
      expect(data.data.logs[0].type).toBe('chat');
      expect(data.data.logs[0].statusCode).toBe(200);
    });

    it('should pass filter params', async () => {
      mockLogsRepo.list.mockResolvedValue([]);

      await app.request('/chat/logs?type=chat&errors=true&conversationId=conv-1');

      expect(mockLogsRepo.list).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'chat',
          hasError: true,
          conversationId: 'conv-1',
        })
      );
    });
  });

  // ─── GET /logs/stats ───────────────────────────────────────────

  describe('GET /chat/logs/stats - Get log stats', () => {
    it('should return stats', async () => {
      const stats = { totalRequests: 100, averageDuration: 200 };
      mockLogsRepo.getStats.mockResolvedValue(stats);

      const res = await app.request('/chat/logs/stats?days=14');

      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.success).toBe(true);
      expect(data.data.totalRequests).toBe(100);
    });

    it('should default to 7 days', async () => {
      mockLogsRepo.getStats.mockResolvedValue({});

      await app.request('/chat/logs/stats');

      expect(mockLogsRepo.getStats).toHaveBeenCalledWith(expect.any(Date));
    });
  });

  // ─── GET /logs/:id ─────────────────────────────────────────────

  describe('GET /chat/logs/:id - Get log detail', () => {
    it('should return log detail', async () => {
      const log = mockLog();
      mockLogsRepo.getLog.mockResolvedValue(log);

      const res = await app.request('/chat/logs/log-1');

      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.success).toBe(true);
      expect(data.data.id).toBe('log-1');
    });

    it('should return 404 when log not found', async () => {
      mockLogsRepo.getLog.mockResolvedValue(null);

      const res = await app.request('/chat/logs/nonexistent');

      expect(res.status).toBe(404);
      const data = await res.json();
      expect(data.error.code).toBe('NOT_FOUND');
    });
  });

  // ─── DELETE /logs ──────────────────────────────────────────────

  describe('DELETE /chat/logs - Clear logs', () => {
    it('should clear all logs', async () => {
      mockLogsRepo.clearAll.mockResolvedValue(50);

      const res = await app.request('/chat/logs?all=true', {
        method: 'DELETE',
      });

      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.data.deleted).toBe(50);
      expect(data.data.mode).toBe('all');
    });

    it('should clear old logs with default days', async () => {
      mockLogsRepo.deleteOldLogs.mockResolvedValue(10);

      const res = await app.request('/chat/logs', {
        method: 'DELETE',
      });

      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.data.deleted).toBe(10);
      expect(data.data.mode).toContain('30 days');
    });

    it('should clear logs older than specified days', async () => {
      mockLogsRepo.deleteOldLogs.mockResolvedValue(5);

      const res = await app.request('/chat/logs?olderThanDays=7', {
        method: 'DELETE',
      });

      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.data.deleted).toBe(5);
      expect(data.data.mode).toContain('7 days');
    });
  });

  // ─── POST /history/bulk-delete ─────────────────────────────────

  describe('POST /chat/history/bulk-delete - Bulk delete', () => {
    it('should delete conversations by IDs', async () => {
      mockChatRepo.deleteConversations.mockResolvedValue(3);

      const res = await app.request('/chat/history/bulk-delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids: ['conv-1', 'conv-2', 'conv-3'] }),
      });

      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.data.deleted).toBe(3);
      expect(mockChatRepo.deleteConversations).toHaveBeenCalledWith(['conv-1', 'conv-2', 'conv-3']);
    });

    it('should delete all conversations', async () => {
      const convs = [mockConversation({ id: 'c1' }), mockConversation({ id: 'c2' })];
      mockChatRepo.listConversations.mockResolvedValue(convs);
      mockChatRepo.deleteConversations.mockResolvedValue(2);

      const res = await app.request('/chat/history/bulk-delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ all: true }),
      });

      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.data.deleted).toBe(2);
    });

    it('should delete old conversations', async () => {
      // Create 5 old conversations (more than 30 days ago)
      const oldDate = new Date();
      oldDate.setDate(oldDate.getDate() - 31);
      const oldConversations = Array.from({ length: 5 }, (_, i) => ({
        id: `old-conv-${i}`,
        title: `Old Chat ${i}`,
        agentId: null,
        agentName: null,
        provider: 'openai',
        model: 'gpt-4',
        messageCount: 5,
        isArchived: false,
        createdAt: oldDate,
        updatedAt: oldDate,
      }));
      mockChatRepo.listConversations.mockResolvedValue(oldConversations);
      mockChatRepo.deleteConversations.mockResolvedValue(5);

      const res = await app.request('/chat/history/bulk-delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ olderThanDays: 30 }),
      });

      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.data.deleted).toBe(5);
      expect(mockChatRepo.deleteConversations).toHaveBeenCalledWith([
        'old-conv-0',
        'old-conv-1',
        'old-conv-2',
        'old-conv-3',
        'old-conv-4',
      ]);
    });

    it('should return 400 for empty body', async () => {
      const res = await app.request('/chat/history/bulk-delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });

      expect(res.status).toBe(400);
    });

    it('should return 400 when IDs exceed 500', async () => {
      const ids = Array.from({ length: 501 }, (_, i) => `conv-${i}`);

      const res = await app.request('/chat/history/bulk-delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids }),
      });

      expect(res.status).toBe(400);
      const data = await res.json();
      expect(data.error.message).toContain('500');
    });
  });

  // ─── POST /history/bulk-archive ──────────────────────────────

  describe('POST /chat/history/bulk-archive - Bulk archive', () => {
    it('should archive conversations', async () => {
      mockChatRepo.archiveConversations.mockResolvedValue(2);

      const res = await app.request('/chat/history/bulk-archive', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids: ['conv-1', 'conv-2'], archived: true }),
      });

      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.data.updated).toBe(2);
      expect(data.data.archived).toBe(true);
      expect(mockChatRepo.archiveConversations).toHaveBeenCalledWith(['conv-1', 'conv-2'], true);
    });

    it('should unarchive conversations', async () => {
      mockChatRepo.archiveConversations.mockResolvedValue(1);

      const res = await app.request('/chat/history/bulk-archive', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids: ['conv-1'], archived: false }),
      });

      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.data.archived).toBe(false);
    });

    it('should return 400 for invalid body', async () => {
      const res = await app.request('/chat/history/bulk-archive', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids: ['conv-1'] }), // missing archived
      });

      expect(res.status).toBe(400);
    });

    it('should return 400 when IDs exceed 500', async () => {
      const ids = Array.from({ length: 501 }, (_, i) => `conv-${i}`);

      const res = await app.request('/chat/history/bulk-archive', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids, archived: true }),
      });

      expect(res.status).toBe(400);
    });
  });

  // ─── POST /reset-context ──────────────────────────────────────

  describe('POST /chat/reset-context - Reset context', () => {
    it('should clear all chat agent caches', async () => {
      const res = await app.request('/chat/reset-context', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clearAll: true }),
      });

      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.data.cleared).toBe(3);
      expect(data.data.message).toContain('Cleared 3');
      expect(clearAllChatAgentCaches).toHaveBeenCalled();
    });

    it('should reset specific provider/model context', async () => {
      const res = await app.request('/chat/reset-context', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider: 'anthropic', model: 'claude-3' }),
      });

      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.data.reset).toBe(true);
      expect(data.data.provider).toBe('anthropic');
      expect(data.data.model).toBe('claude-3');
      expect(resetChatAgentContext).toHaveBeenCalledWith('anthropic', 'claude-3');
    });

    it('should use default provider and model when not specified', async () => {
      const res = await app.request('/chat/reset-context', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });

      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.data.provider).toBe('openai');
      expect(data.data.model).toBe('gpt-4');
    });

    it('should handle case when no cached agent found', async () => {
      vi.mocked(resetChatAgentContext).mockReturnValue({ reset: false });

      const res = await app.request('/chat/reset-context', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider: 'openai', model: 'gpt-4' }),
      });

      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.data.reset).toBe(false);
      expect(data.data.message).toContain('No cached agent');
    });
  });

  // ─── POST /chat - Additional Coverage ──────────────────────────

  describe('POST /chat - Conversation loading', () => {
    it('should auto-create conversation for unknown client-generated conversationId', async () => {
      const mockMemory = {
        get: vi.fn(),
        delete: vi.fn(() => true),
        createWithId: vi.fn(),
      };
      mockAgent.getMemory.mockReturnValue(mockMemory);
      // First loadConversation returns false (not in memory),
      // DB fallback also fails, then createWithId + second loadConversation succeeds
      mockAgent.loadConversation
        .mockReturnValueOnce(false) // first attempt (not in memory)
        .mockReturnValueOnce(true); // after createWithId

      const res = await app.request('/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: 'Hello',
          conversationId: 'client-generated-uuid',
        }),
      });

      // Should NOT return 404 — client-generated IDs are now accepted
      expect(res.status).not.toBe(404);
      expect(mockMemory.createWithId).toHaveBeenCalledWith(
        'client-generated-uuid',
        'test',
        expect.objectContaining({ source: 'client-generated' })
      );
    });

    it('should return 400 when getOrCreateChatAgent throws', async () => {
      vi.mocked(getOrCreateChatAgent).mockRejectedValue(new Error('Provider not configured'));

      const res = await app.request('/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: 'Hello' }),
      });

      expect(res.status).toBe(400);
      const data = await res.json();
      expect(data.success).toBe(false);
      expect(data.error.message).toContain('Provider not configured');
    });

    it('should use explicit provider and model from request body', async () => {
      vi.mocked(isDemoMode).mockResolvedValue(true);

      const res = await app.request('/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: 'Hello',
          provider: 'anthropic',
          model: 'claude-3',
        }),
      });

      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.data.model).toBe('claude-3');
    });

    it('should default to openai provider when not specified', async () => {
      vi.mocked(isDemoMode).mockResolvedValue(true);

      const res = await app.request('/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: 'Hello' }),
      });

      expect(res.status).toBe(200);
      // Uses getDefaultModel('openai') which returns 'gpt-4' in the mock
    });

    it('should fall back to gpt-4o when getDefaultModel returns null but model in body', async () => {
      vi.mocked(getDefaultModel).mockResolvedValue(null as unknown as string);

      const res = await app.request('/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: 'Hello', model: 'gpt-4-turbo' }),
      });

      // model = body.model ?? getDefaultModel() ?? 'gpt-4o'
      // body.model = 'gpt-4-turbo', so requestedModel = 'gpt-4-turbo'
      // Since requestedModel is truthy, no 400 error
      expect(res.status).not.toBe(400);
    });
  });

  describe('POST /chat - Non-streaming with agentId', () => {
    it('should use getAgent when agentId is provided and agent exists', async () => {
      vi.mocked(getAgent).mockResolvedValue(mockAgent);
      mockAgent.chat.mockResolvedValue({
        ok: true,
        value: {
          id: 'msg-1',
          content: 'AI response',
          toolCalls: [],
          usage: { promptTokens: 10, completionTokens: 20, totalTokens: 30 },
          finishReason: 'stop',
        },
      });

      const res = await app.request('/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: 'Hello',
          agentId: 'my-agent',
        }),
      });

      // agentId provided and getAgent returns mockAgent
      expect(vi.mocked(getAgent)).toHaveBeenCalledWith('my-agent');
      // Should not error - returns a response
      expect(res.status).toBe(200);
    });
  });

  describe('POST /chat - Non-streaming answer', () => {
    beforeEach(() => {
      // Clear the set so prompt init runs
      promptInitializedConversations.clear();

      mockAgent.chat.mockResolvedValue({
        ok: true,
        value: {
          id: 'msg-1',
          content: 'Hello from AI',
          toolCalls: [],
          usage: { promptTokens: 10, completionTokens: 20, totalTokens: 30 },
          finishReason: 'stop',
        },
      });
    });

    it('should return successful non-streaming response', async () => {
      const res = await app.request('/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: 'Hello' }),
      });

      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.success).toBe(true);
      expect(data.data.response).toBeDefined();
      expect(data.data.model).toBe('gpt-4');
      expect(data.data.finishReason).toBe('stop');
      expect(data.data.session).toBeDefined();
      expect(data.meta).toBeDefined();
      expect(data.meta.processingTime).toBeDefined();
    });

    it('sets the prompt up again for a conversation reloaded into another agent', async () => {
      // Set up earlier by an agent that has been evicted since
      promptInitializedConversations.add('conv-1');
      mockAgent.loadConversation.mockReturnValueOnce(false).mockReturnValueOnce(true);
      mockChatRepo.getConversationWithMessages.mockResolvedValueOnce({
        conversation: { id: 'conv-1' },
        messages: [],
      });
      mockAgent.getMemory.mockReturnValueOnce({ createWithId: vi.fn() });
      mockAgent.getMemory.mockReturnValueOnce({});
      mockAgent.updateSystemPrompt.mockClear();

      const res = await app.request('/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: 'Hello again', conversationId: 'conv-1' }),
      });

      expect(res.status).toBe(200);
      const prompts = mockAgent.updateSystemPrompt.mock.calls.map(([prompt]) => String(prompt));
      expect(prompts.some((prompt) => prompt.includes('## File Operations'))).toBe(true);
      expect(prompts.some((prompt) => prompt.includes('## Code Execution'))).toBe(true);
    });

    it('should handle chat error', async () => {
      mockAgent.chat.mockResolvedValue({
        ok: false,
        error: { message: 'Model overloaded', stack: 'Error: ...' },
      });

      const res = await app.request('/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: 'Hello' }),
      });

      expect(res.status).toBe(500);
      const data = await res.json();
      expect(data.success).toBe(false);
      expect(data.error.message).toContain('Model overloaded');
    });

    it('leaves goal progress and triggers to the pipeline, which already ran them', async () => {
      const res = await app.request('/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: 'Hello' }),
      });

      expect(res.status).toBe(200);
      expect(mockBus.process).toHaveBeenCalledOnce();
      expect(mockRunPostChatProcessing).not.toHaveBeenCalled();
    });

    it('runs two messages of one conversation one after the other', async () => {
      const log: string[] = [];
      mockBus.process.mockImplementation(async (message, options) => {
        log.push(`${message.content} starts`);
        await new Promise((resolve) => setTimeout(resolve, 5));
        log.push(`${message.content} ends`);
        return runAgentLikeTheBus(message, options);
      });
      const send = (message: string) =>
        app.request('/chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ message, conversationId: 'conv-1' }),
        });

      const answers = await Promise.all([send('first'), send('second')]);

      expect(answers.map((res) => res.status)).toEqual([200, 200]);
      expect(log).toEqual(['first starts', 'first ends', 'second starts', 'second ends']);
    });

    it('lets the next message through after a failed one', async () => {
      mockBus.process.mockRejectedValueOnce(new Error('pipeline broke'));
      const send = () =>
        app.request('/chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ message: 'Hello', conversationId: 'conv-1' }),
        });

      expect((await send()).status).toBe(500);
      expect((await send()).status).toBe(200);
    });

    it('holds the lane until a streamed answer is complete', async () => {
      const log: string[] = [];
      vi.mocked(processStreamingViaBus).mockImplementation(async (_bus, _stream, params) => {
        log.push(`${params.chatMessage} starts`);
        await new Promise((resolve) => setTimeout(resolve, 5));
        log.push(`${params.chatMessage} ends`);
      });
      const send = async (message: string) => {
        const res = await app.request('/chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ message, conversationId: 'conv-1', stream: true }),
        });
        await res.text();
      };

      await Promise.all([send('first'), send('second')]);

      expect(log).toEqual(['first starts', 'first ends', 'second starts', 'second ends']);
    });

    it('should handle response with tool calls', async () => {
      mockAgent.chat.mockResolvedValue({
        ok: true,
        value: {
          id: 'msg-1',
          content: 'Used a tool',
          toolCalls: [{ id: 'tc-1', name: 'search', arguments: '{"q":"test"}' }],
          usage: { promptTokens: 10, completionTokens: 20, totalTokens: 30 },
          finishReason: 'stop',
        },
      });

      const res = await app.request('/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: 'Search for test' }),
      });

      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.data.toolCalls).toBeDefined();
      expect(data.data.toolCalls).toHaveLength(1);
      expect(data.data.toolCalls[0].name).toBe('search');
      expect(data.data.toolCalls[0].arguments).toEqual({ q: 'test' });
    });

    it('should handle tool calls with malformed JSON arguments', async () => {
      mockAgent.chat.mockResolvedValue({
        ok: true,
        value: {
          id: 'msg-1',
          content: 'Used a tool',
          toolCalls: [{ id: 'tc-1', name: 'search', arguments: 'not-json' }],
          usage: { promptTokens: 10, completionTokens: 20, totalTokens: 30 },
          finishReason: 'stop',
        },
      });

      const res = await app.request('/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: 'Hello' }),
      });

      expect(res.status).toBe(200);
      const data = await res.json();
      // Malformed JSON falls back to empty object
      expect(data.data.toolCalls[0].arguments).toEqual({});
    });

    it('should handle response without usage data', async () => {
      mockAgent.chat.mockResolvedValue({
        ok: true,
        value: {
          id: 'msg-1',
          content: 'Hello',
          toolCalls: [],
          usage: undefined,
          finishReason: 'stop',
        },
      });

      const res = await app.request('/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: 'Hello' }),
      });

      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.data.usage).toBeUndefined();
    });

    it('should set maxToolCalls when provided in body', async () => {
      await app.request('/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: 'Hello', maxToolCalls: 5 }),
      });

      expect(mockAgent.setMaxToolCalls).toHaveBeenCalledWith(5);
    });

    it('should pass directTools to the pipeline', async () => {
      await app.request('/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: 'Hello', directTools: ['tool1', 'tool2'] }),
      });

      const [, options] = mockBus.process.mock.calls[0]!;
      expect(options.context.directTools).toEqual(['tool1', 'tool2']);
    });

    it('should clean up execution permissions after non-streaming response', async () => {
      await app.request('/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: 'Hello' }),
      });

      expect(mockAgent.setExecutionPermissions).toHaveBeenCalledWith(undefined);
      expect(mockAgent.setMaxToolCalls).toHaveBeenCalledWith(undefined);
    });
  });

  describe('POST /chat - Execution permissions fallback', () => {
    it('should use default permissions when DB lookup fails', async () => {
      mockExecPermRepo.get.mockRejectedValue(new Error('DB error'));

      const res = await app.request('/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: 'Hello' }),
      });

      // Should not crash - uses DEFAULT_EXECUTION_PERMISSIONS
      expect(mockAgent.setExecutionPermissions).toHaveBeenCalled();
      expect(res.status).toBe(200);
    });
  });

  describe('GET /chat/conversations/:id - with agentId returning agent', () => {
    it('should look up agent when agentId is provided and found', async () => {
      mockChatRepo.getConversation.mockResolvedValue(mockConversation());
      vi.mocked(getAgent).mockResolvedValue(mockAgent);
      const mockConv = {
        id: 'conv-1',
        systemPrompt: 'Prompt',
        messages: [],
        createdAt: new Date('2024-01-01'),
        updatedAt: new Date('2024-01-02'),
      };
      mockAgent.getMemory.mockReturnValue({
        get: vi.fn(() => mockConv),
        delete: vi.fn(),
      });

      const res = await app.request('/chat/conversations/conv-1?agentId=my-agent');

      expect(res.status).toBe(200);
      expect(vi.mocked(getAgent)).toHaveBeenCalledWith('my-agent');
      const data = await res.json();
      expect(data.data.id).toBe('conv-1');
    });
  });

  describe('DELETE /chat/conversations/:id - with agentId returning agent', () => {
    it('should look up agent when agentId is provided and found', async () => {
      mockChatRepo.getConversation.mockResolvedValue(mockConversation());
      vi.mocked(getAgent).mockResolvedValue(mockAgent);
      mockAgent.getMemory.mockReturnValue({
        get: vi.fn(() => ({ id: 'conv-1', messages: [] })),
        delete: vi.fn(() => true),
      });
      mockChatRepo.deleteConversation.mockResolvedValue(true);

      const res = await app.request('/chat/conversations/conv-1?agentId=my-agent', {
        method: 'DELETE',
      });

      expect(res.status).toBe(200);
      expect(vi.mocked(getAgent)).toHaveBeenCalledWith('my-agent');
    });
  });

  // =========================================================================
  // GET /chat/fetch-url
  // =========================================================================

  describe('GET /chat/fetch-url', () => {
    const mockFetch = vi.fn();

    beforeEach(() => {
      mockIsBlockedUrl.mockReturnValue(false);
      mockIsPrivateUrlAsync.mockResolvedValue(false);
      vi.stubGlobal('fetch', mockFetch);
    });

    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it('returns 400 when url param is missing', async () => {
      const res = await app.request('/chat/fetch-url');
      expect(res.status).toBe(400);
    });

    it('returns 400 for non-HTTP/S protocol', async () => {
      const res = await app.request('/chat/fetch-url?url=ftp%3A%2F%2Fexample.com');
      expect(res.status).toBe(400);
    });

    it('returns 400 for invalid URL string', async () => {
      const res = await app.request('/chat/fetch-url?url=not-a-url');
      expect(res.status).toBe(400);
    });

    it('returns 400 when isBlockedUrl returns true', async () => {
      mockIsBlockedUrl.mockReturnValue(true);
      const res = await app.request('/chat/fetch-url?url=http%3A%2F%2Flocalhost%2Fadmin');
      expect(res.status).toBe(400);
    });

    it('returns 400 when isPrivateUrlAsync returns true', async () => {
      mockIsPrivateUrlAsync.mockResolvedValue(true);
      const res = await app.request('/chat/fetch-url?url=https%3A%2F%2Fprivate-host.example.com');
      expect(res.status).toBe(400);
    });

    it('returns 400 when upstream responds with non-ok status', async () => {
      mockFetch.mockResolvedValue({ ok: false, status: 403, text: async () => '' });
      const res = await app.request('/chat/fetch-url?url=https%3A%2F%2Fexample.com%2Fpage');
      expect(res.status).toBe(400);
    });

    it('returns 200 with title and text on success', async () => {
      mockFetch.mockResolvedValue({
        ok: true,
        status: 200,
        headers: { get: () => null },
        text: async () =>
          '<html><head><title>Hello World</title></head><body><p>Content here</p></body></html>',
      });
      const res = await app.request('/chat/fetch-url?url=https%3A%2F%2Fexample.com%2Fpage');
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.data.title).toBe('Hello World');
      expect(json.data.text).toContain('Content here');
      expect(json.data.charCount).toBeGreaterThan(0);
    });

    it('falls back to hostname as title when <title> is absent', async () => {
      mockFetch.mockResolvedValue({
        ok: true,
        status: 200,
        headers: { get: () => null },
        text: async () => '<html><body>No title here</body></html>',
      });
      const res = await app.request('/chat/fetch-url?url=https%3A%2F%2Fexample.com');
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.data.title).toBe('example.com');
    });

    it('returns 400 when fetch throws (e.g. timeout)', async () => {
      mockFetch.mockRejectedValue(new Error('AbortError'));
      const res = await app.request('/chat/fetch-url?url=https%3A%2F%2Fexample.com');
      expect(res.status).toBe(400);
    });
  });
});

// =====================================================================
// Budget enforcement (BUDGET-001)
//
// Verifies the chat route consults checkBudget() before any
// LLM call is dispatched, and that:
//   - allowed=true   → request proceeds (no extra header, no audit noise)
//   - allowed=false  → request is rejected with 429 and a structured body
//   - checkBudget() throws → request is allowed through (fail-open) and a
//                          warning is logged. We don't assert on the log.
// =====================================================================
describe('Chat route — pre-spend budget enforcement', () => {
  const baseBody = {
    message: 'hello world',
    provider: 'openai',
    model: 'gpt-4o',
  };

  // Local Hono app — the outer describe('Chat Routes') owns its own `app`
  // and these tests need to be runnable in isolation as well.
  let app: Hono;

  beforeEach(() => {
    (mockCheckBudget as ReturnType<typeof vi.fn>).mockReset();
    app = new Hono();
    app.onError(errorHandler);
    app.route('/chat', chatRoutes);
    // Make sure demo mode is off — the chat route short-circuits in demo
    // mode, which would mask the budget check.
    vi.mocked(isDemoMode).mockResolvedValue(false);
    mockBus.process.mockImplementation(runAgentLikeTheBus);
  });

  it('allows the request when checkBudget returns allowed=true', async () => {
    (mockCheckBudget as ReturnType<typeof vi.fn>).mockResolvedValue({
      allowed: true,
    });
    const res = await app.request('/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(baseBody),
    });
    expect(res.status).toBe(200);
    expect(mockCheckBudget).toHaveBeenCalledTimes(1);
    expect(mockCheckBudget).toHaveBeenCalledWith('openai', expect.any(String), 3);
    // No X-Budget-* headers when allowed
    expect(res.headers.get('X-Budget-Blocked')).toBeNull();
    expect(res.headers.get('X-Budget-Warning')).toBeNull();
  });

  it('blocks the request with 429 when checkBudget returns allowed=false', async () => {
    (mockCheckBudget as ReturnType<typeof vi.fn>).mockResolvedValue({
      allowed: false,
      reason: 'Daily budget exceeded ($5.10 > $5.00)',
      recommendation: 'Wait until tomorrow or increase daily limit',
    });
    const res = await app.request('/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(baseBody),
    });
    expect(res.status).toBe(429);
    expect(res.headers.get('X-Budget-Blocked')).toBe('true');
    expect(res.headers.get('X-Budget-Reason')).toContain('Daily budget exceeded');
    const body = await res.json();
    expect(body.error.message).toContain('Daily budget exceeded');
    expect(body.error.recommendation).toContain('Wait until tomorrow');
  });

  it('emits an X-Budget-Warning header (but does not block) on warn-mode overage', async () => {
    (mockCheckBudget as ReturnType<typeof vi.fn>).mockResolvedValue({
      allowed: true,
      reason: 'Daily budget exceeded but soft limit is on',
    });
    const res = await app.request('/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(baseBody),
    });
    // allowed=true ⇒ no block, but the reason is surfaced so the client can warn
    expect(res.status).toBe(200);
    expect(res.headers.get('X-Budget-Blocked')).toBeNull();
    expect(res.headers.get('X-Budget-Warning')).toContain('soft limit');
  });

  it('fails open (allows the request) when canSpend throws', async () => {
    (mockCheckBudget as ReturnType<typeof vi.fn>).mockRejectedValue(
      new Error('budget service unavailable')
    );
    const res = await app.request('/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(baseBody),
    });
    // Fail-open: a misconfigured budget must not break the chat API.
    expect(res.status).toBe(200);
  });

  it('does not consult the budget manager for CLI providers (no real spend)', async () => {
    (mockCheckBudget as ReturnType<typeof vi.fn>).mockClear();
    const res = await app.request('/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...baseBody, provider: 'cli-claude', model: 'cli-default' }),
    });
    expect(res.status).toBe(200);
    // CLI providers have no cost — the budget gate must skip them entirely
    expect(mockCheckBudget).not.toHaveBeenCalled();
  });
});
