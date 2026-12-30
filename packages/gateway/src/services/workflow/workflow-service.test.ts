/**
 * Tests for workflow-service.ts — WorkflowService class.
 *
 * Covers:
 * - executeWorkflow: full DAG execution, error handling, abort, condition branching
 * - cancelExecution / isRunning
 * - executeWithRetryAndTimeout: retry logic, timeouts, vm node bypass
 * - getWorkflowService: singleton
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type {
  WorkflowNode,
  WorkflowEdge,
  NodeResult,
  WorkflowLog,
} from '../../db/repositories/workflows/index.js';

// ---------------------------------------------------------------------------
// Hoisted mocks
// ---------------------------------------------------------------------------

const mockRepo = vi.hoisted(() => ({
  get: vi.fn(),
  createLog: vi.fn(),
  updateLog: vi.fn(),
  markRun: vi.fn(),
  getLog: vi.fn(),
  getRunOptions: vi.fn(async () => ({})),
}));

const mockToolService = vi.hoisted(() => ({
  execute: vi.fn(),
  has: vi.fn(),
  getDefinitions: vi.fn(),
  getDefinition: vi.fn(),
  getDefinitionsBySource: vi.fn(),
  getNames: vi.fn(),
  use: vi.fn(),
  getCount: vi.fn(),
}));

const mockExecuteNode = vi.hoisted(() => vi.fn());
const mockExecuteLlmNode = vi.hoisted(() => vi.fn());
const mockExecuteConditionNode = vi.hoisted(() => vi.fn());
const mockExecuteCodeNode = vi.hoisted(() => vi.fn());
const mockExecuteTransformerNode = vi.hoisted(() => vi.fn());
const mockExecuteForEachNode = vi.hoisted(() => vi.fn());
const mockExecuteHttpRequestNode = vi.hoisted(() => vi.fn());
const mockExecuteDelayNode = vi.hoisted(() => vi.fn());
const mockExecuteSwitchNode = vi.hoisted(() => vi.fn());
const mockExecuteNotificationNode = vi.hoisted(() => vi.fn());
const mockExecuteMergeNode = vi.hoisted(() => vi.fn());
const mockExecuteDataStoreNode = vi.hoisted(() => vi.fn());
const mockExecuteSchemaValidatorNode = vi.hoisted(() => vi.fn());
const mockExecuteFilterNode = vi.hoisted(() => vi.fn());
const mockExecuteMapNode = vi.hoisted(() => vi.fn());
const mockExecuteAggregateNode = vi.hoisted(() => vi.fn());
const mockExecuteWebhookResponseNode = vi.hoisted(() => vi.fn());

const mockApprovalsRepo = vi.hoisted(() => ({
  create: vi.fn(),
}));

const mockWsBroadcast = vi.hoisted(() => vi.fn());

// Shared test locks map — used to seed active executions in tests that need to
// bypass executeWorkflow's normal lock acquisition.
const { testLocks } = vi.hoisted(() => {
  const locks = new Map<string, AbortController>();
  return { testLocks: locks };
});

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

vi.mock('../../db/repositories/workflows/index.js', () => ({
  createWorkflowsRepository: vi.fn(() => mockRepo),
}));

vi.mock('./execution-locks.js', () => ({
  WorkflowExecutionLocks: class MockWorkflowExecutionLocks {
    tryAcquire(id: string) {
      if (testLocks.has(id)) return null;
      const c = new AbortController();
      testLocks.set(id, c);
      return c;
    }
    release(id: string) {
      testLocks.delete(id);
    }
    cancel(id: string) {
      const c = testLocks.get(id);
      if (!c) return false;
      c.abort();
      return true; // does NOT delete from map (matches original semantics)
    }
    isRunning(id: string) {
      return testLocks.has(id);
    }
  },
}));

vi.mock('@ownpilot/core/services', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@ownpilot/core')>();
  return {
    ...actual,
    getServiceRegistry: vi.fn(() => ({
      get: () => mockToolService,
    })),
    getToolService: vi.fn(() => mockToolService),
  };
});

vi.mock('@ownpilot/core/types', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    sleep: vi.fn(async () => {}),
    withTimeout: vi.fn(async (promise: Promise<unknown>) => promise),
  };
});

vi.mock('../../routes/helpers.js', () => ({
  getErrorMessage: vi.fn((err: unknown, fallback: string) =>
    err instanceof Error ? err.message : fallback
  ),
}));

vi.mock('../log.js', () => ({
  getLog: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  }),
}));

vi.mock('./dag-utils.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./dag-utils.js')>();
  return {
    ...actual,
  };
});

vi.mock('./node-executors.js', () => ({
  executeNode: mockExecuteNode,
  executeLlmNode: mockExecuteLlmNode,
  executeConditionNode: mockExecuteConditionNode,
  executeCodeNode: mockExecuteCodeNode,
  executeTransformerNode: mockExecuteTransformerNode,
  executeHttpRequestNode: mockExecuteHttpRequestNode,
  executeDelayNode: mockExecuteDelayNode,
  executeSwitchNode: mockExecuteSwitchNode,
  executeNotificationNode: mockExecuteNotificationNode,
  executeMergeNode: mockExecuteMergeNode,
  executeDataStoreNode: mockExecuteDataStoreNode,
  executeSchemaValidatorNode: mockExecuteSchemaValidatorNode,
  executeFilterNode: mockExecuteFilterNode,
  executeMapNode: mockExecuteMapNode,
  executeAggregateNode: mockExecuteAggregateNode,
  executeWebhookResponseNode: mockExecuteWebhookResponseNode,
}));

vi.mock('../../db/repositories/workflows/approvals.js', () => ({
  createWorkflowApprovalsRepository: vi.fn(() => mockApprovalsRepo),
}));

vi.mock('../../ws/server.js', () => ({
  wsGateway: { broadcast: mockWsBroadcast },
}));

vi.mock('./foreach-executor.js', () => ({
  executeForEachNode: mockExecuteForEachNode,
}));

vi.mock('./template-resolver.js', () => ({
  resolveTemplates: vi.fn((args: Record<string, unknown>) => args),
}));

// ---------------------------------------------------------------------------
// Import under test
// ---------------------------------------------------------------------------

import { WorkflowService, getWorkflowService } from './workflow-service.js';
import { executeWithRetryAndTimeout } from './workflow-dispatch.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeNode(id: string, type: string, data: Record<string, unknown> = {}): WorkflowNode {
  return {
    id,
    type,
    position: { x: 0, y: 0 },
    data: { label: id, ...data } as WorkflowNode['data'],
  };
}

function makeEdge(source: string, target: string, sourceHandle?: string): WorkflowEdge {
  return { id: `${source}-${target}`, source, target, sourceHandle };
}

function makeLog(overrides: Partial<WorkflowLog> = {}): WorkflowLog {
  return {
    id: 'log-1',
    workflowId: 'wf-1',
    workflowName: 'Test Workflow',
    status: 'running',
    nodeResults: {},
    error: null,
    durationMs: null,
    startedAt: new Date(),
    completedAt: null,
    ...overrides,
  };
}

function makeNodeResult(
  nodeId: string,
  output: unknown,
  status: NodeResult['status'] = 'success'
): NodeResult {
  return {
    nodeId,
    status,
    output,
    durationMs: 10,
    startedAt: new Date().toISOString(),
    completedAt: new Date().toISOString(),
  };
}

// ---------------------------------------------------------------------------
// Setup
// ---------------------------------------------------------------------------

let service: WorkflowService;

beforeEach(() => {
  testLocks.clear();
  vi.clearAllMocks();
  // Run in inline mode so node execution flows through dispatchNode and the
  // mocked executor functions (no JobQueueService worker running in tests).
  service = new WorkflowService({
    inlineExecution: true,
    jobifiedPollIntervalMs: 1,
    jobifiedMaxWaitMs: 50,
  });

  // Default mock implementations
  mockRepo.createLog.mockResolvedValue(makeLog());
  mockRepo.updateLog.mockResolvedValue(undefined);
  mockRepo.markRun.mockResolvedValue(undefined);
  mockRepo.getLog.mockResolvedValue(null);
});

// ============================================================================
// getWorkflowService (singleton)
// ============================================================================

describe('getWorkflowService', () => {
  it('returns a WorkflowService instance', () => {
    const svc = getWorkflowService();
    expect(svc).toBeInstanceOf(WorkflowService);
  });

  it('returns the same instance on subsequent calls', () => {
    const svc1 = getWorkflowService();
    const svc2 = getWorkflowService();
    expect(svc1).toBe(svc2);
  });
});

// ============================================================================
// isRunning / cancelExecution
// ============================================================================

describe('isRunning', () => {
  it('returns false when no workflow is running', () => {
    expect(service.isRunning('wf-1')).toBe(false);
  });

  it('returns false for empty string', () => {
    expect(service.isRunning('')).toBe(false);
  });
});

describe('cancelExecution', () => {
  it('returns false when workflow is not running', () => {
    expect(service.cancelExecution('wf-1')).toBe(false);
  });

  it('aborts an active execution and returns true', () => {
    // Seed the mock locks map directly (bypassing executeWorkflow)
    const controller = new AbortController();
    testLocks.set('wf-1', controller);

    expect(service.isRunning('wf-1')).toBe(true);
    expect(service.cancelExecution('wf-1')).toBe(true);
    expect(controller.signal.aborted).toBe(true);
    // Entry remains in map until release() is called by the finally block
    expect(service.isRunning('wf-1')).toBe(true);
  });

  it('does not affect other workflows', () => {
    // Seed two concurrent executions directly in the mock locks map
    const controllerA = new AbortController();
    const controllerB = new AbortController();
    testLocks.set('wf-a', controllerA);
    testLocks.set('wf-b', controllerB);

    expect(service.isRunning('wf-a')).toBe(true);
    expect(service.isRunning('wf-b')).toBe(true);

    service.cancelExecution('wf-a');

    expect(controllerA.signal.aborted).toBe(true);
    expect(controllerB.signal.aborted).toBe(false);
    // wf-a entry still in map (only release() in finally removes it)
    expect(service.isRunning('wf-a')).toBe(true);
    expect(service.isRunning('wf-b')).toBe(true);
  });
});

// ============================================================================
// executeWorkflow
// ============================================================================

describe('executeWorkflow', () => {
  it('throws when workflow is not found', async () => {
    mockRepo.get.mockResolvedValue(null);
    await expect(service.executeWorkflow('wf-1', 'user1')).rejects.toThrow('Workflow not found');
  });

  it('throws when workflow has no nodes', async () => {
    mockRepo.get.mockResolvedValue({ id: 'wf-1', nodes: [], edges: [] });
    await expect(service.executeWorkflow('wf-1', 'user1')).rejects.toThrow('Workflow has no nodes');
  });

  it('releases the execution lock when createLog throws (no permanent wedge)', async () => {
    mockRepo.get.mockResolvedValue({ id: 'wf-1', nodes: [makeNode('n1', 'toolNode')], edges: [] });
    // createLog runs AFTER the lock is acquired but BEFORE the main try/finally.
    mockRepo.createLog.mockRejectedValueOnce(new Error('DB down'));

    await expect(service.executeWorkflow('wf-1', 'user1')).rejects.toThrow('DB down');

    // Without releasing the lock on this path the workflow is wedged forever:
    // every later run throws "Workflow is already running" until restart.
    expect(service.isRunning('wf-1')).toBe(false);
  });

  it('throws when workflow is already running', async () => {
    // Seed the mock locks map directly to simulate an already-running workflow
    testLocks.set('wf-1', new AbortController());

    mockRepo.get.mockResolvedValue({ id: 'wf-1', nodes: [makeNode('n1', 'toolNode')], edges: [] });
    await expect(service.executeWorkflow('wf-1', 'user1')).rejects.toThrow(
      'Workflow is already running'
    );
  });

  it('executes a single tool node successfully', async () => {
    const nodes = [makeNode('n1', 'toolNode', { toolName: 'test_tool', toolArgs: {} })];
    mockRepo.get.mockResolvedValue({
      id: 'wf-1',
      name: 'Test',
      nodes,
      edges: [],
      variables: {},
    });

    const nodeResult = makeNodeResult('n1', 'tool output');
    mockExecuteNode.mockResolvedValue(nodeResult);
    mockRepo.getLog.mockResolvedValue(makeLog({ status: 'completed' }));

    const log = await service.executeWorkflow('wf-1', 'user1');

    expect(log.status).toBe('completed');
    expect(mockExecuteNode).toHaveBeenCalled();
    expect(mockRepo.updateLog).toHaveBeenCalled();
    expect(mockRepo.markRun).toHaveBeenCalledWith('wf-1');
    // The active execution should be cleaned up
    expect(service.isRunning('wf-1')).toBe(false);
  });

  it('executes a single LLM node', async () => {
    const nodes = [
      makeNode('llm1', 'llmNode', {
        provider: 'openai',
        model: 'gpt-4',
        userMessage: 'Hello',
      }),
    ];
    mockRepo.get.mockResolvedValue({
      id: 'wf-1',
      name: 'Test',
      nodes,
      edges: [],
      variables: {},
    });

    mockExecuteLlmNode.mockResolvedValue(makeNodeResult('llm1', 'AI response'));
    mockRepo.getLog.mockResolvedValue(makeLog({ status: 'completed' }));

    const log = await service.executeWorkflow('wf-1', 'user1');

    expect(log.status).toBe('completed');
    expect(mockExecuteLlmNode).toHaveBeenCalled();
  });

  it('executes a single condition node', async () => {
    const nodes = [makeNode('cond1', 'conditionNode', { expression: 'true' })];
    mockRepo.get.mockResolvedValue({
      id: 'wf-1',
      name: 'Test',
      nodes,
      edges: [],
      variables: {},
    });

    mockExecuteConditionNode.mockReturnValue(makeNodeResult('cond1', true));
    mockRepo.getLog.mockResolvedValue(makeLog({ status: 'completed' }));

    await service.executeWorkflow('wf-1', 'user1');

    expect(mockExecuteConditionNode).toHaveBeenCalled();
  });

  it('executes a code node', async () => {
    const nodes = [makeNode('code1', 'codeNode', { language: 'javascript', code: 'return 1;' })];
    mockRepo.get.mockResolvedValue({
      id: 'wf-1',
      name: 'Test',
      nodes,
      edges: [],
      variables: {},
    });

    mockExecuteCodeNode.mockResolvedValue(makeNodeResult('code1', 'code output'));
    mockRepo.getLog.mockResolvedValue(makeLog({ status: 'completed' }));

    await service.executeWorkflow('wf-1', 'user1');

    expect(mockExecuteCodeNode).toHaveBeenCalled();
  });

  it('executes a transformer node', async () => {
    const nodes = [makeNode('tf1', 'transformerNode', { expression: '42' })];
    mockRepo.get.mockResolvedValue({
      id: 'wf-1',
      name: 'Test',
      nodes,
      edges: [],
      variables: {},
    });

    mockExecuteTransformerNode.mockReturnValue(makeNodeResult('tf1', 42));
    mockRepo.getLog.mockResolvedValue(makeLog({ status: 'completed' }));

    await service.executeWorkflow('wf-1', 'user1');

    expect(mockExecuteTransformerNode).toHaveBeenCalled();
  });

  it('executes a forEach node', async () => {
    const nodes = [makeNode('fe1', 'forEachNode', { arrayExpression: '{{n1.output}}' })];
    mockRepo.get.mockResolvedValue({
      id: 'wf-1',
      name: 'Test',
      nodes,
      edges: [],
      variables: {},
    });

    mockExecuteForEachNode.mockResolvedValue(makeNodeResult('fe1', { results: [], count: 0 }));
    mockRepo.getLog.mockResolvedValue(makeLog({ status: 'completed' }));

    await service.executeWorkflow('wf-1', 'user1');

    expect(mockExecuteForEachNode).toHaveBeenCalled();
  });

  it('filters out trigger nodes before execution', async () => {
    const nodes = [
      makeNode('trigger1', 'triggerNode', { triggerType: 'manual', label: 'Start' }),
      makeNode('n1', 'toolNode', { toolName: 'test', toolArgs: {} }),
    ];
    mockRepo.get.mockResolvedValue({
      id: 'wf-1',
      name: 'Test',
      nodes,
      edges: [makeEdge('trigger1', 'n1')],
      variables: {},
    });

    mockExecuteNode.mockResolvedValue(makeNodeResult('n1', 'result'));
    mockRepo.getLog.mockResolvedValue(makeLog({ status: 'completed' }));

    await service.executeWorkflow('wf-1', 'user1');

    expect(mockExecuteNode).toHaveBeenCalled();
    // trigger node should not be executed
    expect(mockExecuteNode).toHaveBeenCalledTimes(1);
  });

  it('executes nodes in topological order (two levels)', async () => {
    const nodes = [
      makeNode('n1', 'toolNode', { toolName: 'tool1', toolArgs: {} }),
      makeNode('n2', 'toolNode', { toolName: 'tool2', toolArgs: {} }),
    ];
    mockRepo.get.mockResolvedValue({
      id: 'wf-1',
      name: 'Test',
      nodes,
      edges: [makeEdge('n1', 'n2')],
      variables: {},
    });

    const callOrder: string[] = [];
    mockExecuteNode
      .mockImplementationOnce(async (node: WorkflowNode) => {
        callOrder.push(node.id);
        return makeNodeResult('n1', 'result1');
      })
      .mockImplementationOnce(async (node: WorkflowNode) => {
        callOrder.push(node.id);
        return makeNodeResult('n2', 'result2');
      });
    mockRepo.getLog.mockResolvedValue(makeLog({ status: 'completed' }));

    await service.executeWorkflow('wf-1', 'user1');

    expect(callOrder).toEqual(['n1', 'n2']);
  });

  it('skips downstream nodes when a node fails', async () => {
    const nodes = [
      makeNode('n1', 'toolNode', { toolName: 'tool1', toolArgs: {} }),
      makeNode('n2', 'toolNode', { toolName: 'tool2', toolArgs: {} }),
    ];
    mockRepo.get.mockResolvedValue({
      id: 'wf-1',
      name: 'Test',
      nodes,
      edges: [makeEdge('n1', 'n2')],
      variables: {},
    });

    mockExecuteNode.mockResolvedValueOnce({
      nodeId: 'n1',
      status: 'error',
      error: 'Node failed',
      completedAt: new Date().toISOString(),
    });
    mockRepo.getLog.mockResolvedValue(makeLog({ status: 'failed' }));

    const log = await service.executeWorkflow('wf-1', 'user1');

    expect(log.status).toBe('failed');
    // n2 should not be executed because n1 failed
    expect(mockExecuteNode).toHaveBeenCalledTimes(1);
  });

  it('marks workflow as failed when any node has errors', async () => {
    const nodes = [makeNode('n1', 'toolNode', { toolName: 'tool1', toolArgs: {} })];
    mockRepo.get.mockResolvedValue({
      id: 'wf-1',
      name: 'Test',
      nodes,
      edges: [],
      variables: {},
    });

    mockExecuteNode.mockResolvedValue({
      nodeId: 'n1',
      status: 'error',
      error: 'Tool failed',
      completedAt: new Date().toISOString(),
    });
    mockRepo.getLog.mockResolvedValue(makeLog({ status: 'failed' }));

    await service.executeWorkflow('wf-1', 'user1');

    expect(mockRepo.updateLog).toHaveBeenCalledWith(
      'log-1',
      expect.objectContaining({ status: 'failed' })
    );
  });

  it('calls onProgress with node_start and node_complete events', async () => {
    const nodes = [makeNode('n1', 'toolNode', { toolName: 'test_tool', toolArgs: {} })];
    mockRepo.get.mockResolvedValue({
      id: 'wf-1',
      name: 'Test',
      nodes,
      edges: [],
      variables: {},
    });

    const nodeResult = makeNodeResult('n1', 'output');
    mockExecuteNode.mockResolvedValue(nodeResult);
    mockRepo.getLog.mockResolvedValue(makeLog({ status: 'completed' }));

    const progressEvents: Array<Record<string, unknown>> = [];
    await service.executeWorkflow('wf-1', 'user1', (e) => progressEvents.push(e));

    expect(progressEvents.some((e) => e.type === 'node_start' && e.nodeId === 'n1')).toBe(true);
    expect(progressEvents.some((e) => e.type === 'node_complete' && e.nodeId === 'n1')).toBe(true);
    expect(progressEvents.some((e) => e.type === 'done')).toBe(true);
  });

  it('emits node_error event on node failure', async () => {
    const nodes = [makeNode('n1', 'toolNode', { toolName: 'test', toolArgs: {} })];
    mockRepo.get.mockResolvedValue({
      id: 'wf-1',
      name: 'Test',
      nodes,
      edges: [],
      variables: {},
    });

    mockExecuteNode.mockResolvedValue({
      nodeId: 'n1',
      status: 'error',
      error: 'Boom',
      completedAt: new Date().toISOString(),
    });
    mockRepo.getLog.mockResolvedValue(makeLog({ status: 'failed' }));

    const progressEvents: Array<Record<string, unknown>> = [];
    await service.executeWorkflow('wf-1', 'user1', (e) => progressEvents.push(e));

    expect(progressEvents.some((e) => e.type === 'node_error' && e.error === 'Boom')).toBe(true);
  });

  it('handles condition branching by skipping the not-taken branch', async () => {
    // cond -> trueTarget (via "true"), cond -> falseTarget (via "false")
    const nodes = [
      makeNode('cond', 'conditionNode', { expression: 'true' }),
      makeNode('trueTarget', 'toolNode', { toolName: 't1', toolArgs: {} }),
      makeNode('falseTarget', 'toolNode', { toolName: 't2', toolArgs: {} }),
    ];
    const edges = [
      makeEdge('cond', 'trueTarget', 'true'),
      makeEdge('cond', 'falseTarget', 'false'),
    ];
    mockRepo.get.mockResolvedValue({
      id: 'wf-1',
      name: 'Test',
      nodes,
      edges,
      variables: {},
    });

    mockExecuteConditionNode.mockReturnValue({
      ...makeNodeResult('cond', true),
      branchTaken: 'true',
    });
    mockExecuteNode.mockResolvedValue(makeNodeResult('trueTarget', 'true path'));
    mockRepo.getLog.mockResolvedValue(makeLog({ status: 'completed' }));

    const progressEvents: Array<Record<string, unknown>> = [];
    await service.executeWorkflow('wf-1', 'user1', (e) => progressEvents.push(e));

    // falseTarget should be skipped
    const falseSkipped = progressEvents.find(
      (e) => e.nodeId === 'falseTarget' && e.status === 'skipped'
    );
    expect(falseSkipped).toBeDefined();

    // trueTarget should execute normally
    expect(mockExecuteNode).toHaveBeenCalled();
  });

  it('cleans up active execution entry in finally block', async () => {
    mockRepo.get.mockResolvedValue({
      id: 'wf-1',
      name: 'Test',
      nodes: [makeNode('n1', 'toolNode', { toolName: 'test', toolArgs: {} })],
      edges: [],
      variables: {},
    });

    mockExecuteNode.mockResolvedValue(makeNodeResult('n1', 'done'));
    mockRepo.getLog.mockResolvedValue(makeLog({ status: 'completed' }));

    await service.executeWorkflow('wf-1', 'user1');

    expect(service.isRunning('wf-1')).toBe(false);
  });

  it('cleans up active execution even when an error occurs', async () => {
    mockRepo.get.mockResolvedValue({
      id: 'wf-1',
      name: 'Test',
      nodes: [makeNode('n1', 'toolNode', { toolName: 'test', toolArgs: {} })],
      edges: [],
      variables: {},
    });

    // Simulate an unexpected error in executeNode
    mockExecuteNode.mockRejectedValue(new Error('Unexpected'));
    mockRepo.getLog.mockResolvedValue(makeLog({ status: 'failed' }));

    await service.executeWorkflow('wf-1', 'user1');

    expect(service.isRunning('wf-1')).toBe(false);
  });

  it.each(['started', 'node_start', 'node_complete', 'done'])(
    'keeps the run outcome when the %s observer throws',
    async (phase) => {
      mockRepo.get.mockResolvedValue(makeWorkflow([makeNode('n1', 'toolNode')]));
      mockExecuteNode.mockResolvedValue(makeNodeResult('n1', 'ok'));
      mockRepo.getLog.mockResolvedValue(makeLog({ status: 'completed' }));
      const events: string[] = [];

      const result = await service.executeWorkflow('wf-1', 'user1', (event) => {
        events.push(event.type);
        if (event.type === phase) throw new Error('disconnected');
      });

      expect(events).toEqual(['started', 'node_start', 'node_complete', 'done']);
      expect(mockExecuteNode).toHaveBeenCalledTimes(1);
      expect(mockRepo.updateLog).toHaveBeenLastCalledWith(
        'log-1',
        expect.objectContaining({ status: 'completed' })
      );
      expect(result.status).toBe('completed');
      expect(service.isRunning('wf-1')).toBe(false);
    }
  );

  it.each(['counter', 'read'])(
    'keeps the recovered completion if the final %s fails',
    async (failure) => {
      mockRepo.get.mockResolvedValue(makeWorkflow([makeNode('n1', 'toolNode')]));
      mockRepo.getLog.mockResolvedValueOnce(makeLog());
      mockExecuteNode.mockResolvedValue(makeNodeResult('n1', 'ok'));
      if (failure === 'counter')
        mockRepo.markRun.mockRejectedValueOnce(new Error('counter failed'));
      else mockRepo.getLog.mockRejectedValueOnce(new Error('read failed'));

      await service.resumeInterrupted('log-1', 'user1');

      const statuses = mockRepo.updateLog.mock.calls
        .map(([, patch]) => patch.status)
        .filter(Boolean);
      expect(statuses).toEqual(['completed']);
      expect(mockExecuteNode).toHaveBeenCalledTimes(1);
    }
  );

  it('returns the final log from repo if available', async () => {
    mockRepo.get.mockResolvedValue({
      id: 'wf-1',
      name: 'Test',
      nodes: [makeNode('n1', 'toolNode', { toolName: 'test', toolArgs: {} })],
      edges: [],
      variables: {},
    });

    mockExecuteNode.mockResolvedValue(makeNodeResult('n1', 'done'));
    const finalLog = makeLog({ status: 'completed', durationMs: 100 });
    mockRepo.getLog.mockResolvedValue(finalLog);

    const result = await service.executeWorkflow('wf-1', 'user1');

    expect(result).toBe(finalLog);
  });

  it('returns the wfLog if repo.getLog returns null', async () => {
    mockRepo.get.mockResolvedValue({
      id: 'wf-1',
      name: 'Test',
      nodes: [makeNode('n1', 'toolNode', { toolName: 'test', toolArgs: {} })],
      edges: [],
      variables: {},
    });

    mockExecuteNode.mockResolvedValue(makeNodeResult('n1', 'done'));
    mockRepo.getLog.mockResolvedValue(null);

    const result = await service.executeWorkflow('wf-1', 'user1');

    expect(result).toBeDefined();
    expect(result.id).toBe('log-1');
    expect(result).toMatchObject({
      status: 'completed',
      completedAt: expect.any(Date),
      nodeResults: { n1: { output: 'done' } },
    });
  });

  it('handles catch block: updates log with failed status and emits error event', async () => {
    mockRepo.get.mockResolvedValue({
      id: 'wf-1',
      name: 'Test',
      nodes: [makeNode('n1', 'toolNode', { toolName: 'test', toolArgs: {} })],
      edges: [],
      variables: {},
    });

    // Force a throw inside the execution flow (e.g., topologicalSort cycle)
    // Easiest: cause error by having nodes that form a cycle
    // Actually, let's make executeNode throw a non-caught error
    mockExecuteNode.mockImplementation(() => {
      throw new Error('Catastrophic failure');
    });
    mockRepo.getLog.mockResolvedValue(makeLog({ status: 'failed' }));

    const progressEvents: Array<Record<string, unknown>> = [];
    const result = await service.executeWorkflow('wf-1', 'user1', (e) => progressEvents.push(e));

    expect(result.status).toBe('failed');
    // Should emit an error progress event at the workflow level
    // (node_error for the node + possibly workflow-level error in catch)
  });

  it('skips forEach body nodes at the top level', async () => {
    // forEach node with a body node connected via "each" handle
    const nodes = [
      makeNode('fe1', 'forEachNode', { arrayExpression: '[1,2,3]' }),
      makeNode('body1', 'toolNode', { toolName: 'test', toolArgs: {} }),
    ];
    const edges = [makeEdge('fe1', 'body1', 'each')];

    mockRepo.get.mockResolvedValue({
      id: 'wf-1',
      name: 'Test',
      nodes,
      edges,
      variables: {},
    });

    mockExecuteForEachNode.mockResolvedValue(
      makeNodeResult('fe1', { results: [1, 2, 3], count: 3 })
    );
    mockRepo.getLog.mockResolvedValue(makeLog({ status: 'completed' }));

    await service.executeWorkflow('wf-1', 'user1');

    // body1 should be skipped at top level (handled by forEach executor)
    expect(mockExecuteNode).not.toHaveBeenCalled();
    expect(mockExecuteForEachNode).toHaveBeenCalled();
  });

  it('skips already-skipped nodes without re-executing', async () => {
    // If a node is already marked 'skipped' in nodeOutputs (from condition branching),
    // it should return immediately without execution
    const nodes = [
      makeNode('cond', 'conditionNode', { expression: 'false' }),
      makeNode('trueTarget', 'toolNode', { toolName: 't1', toolArgs: {} }),
      makeNode('falseTarget', 'toolNode', { toolName: 't2', toolArgs: {} }),
    ];
    const edges = [
      makeEdge('cond', 'trueTarget', 'true'),
      makeEdge('cond', 'falseTarget', 'false'),
    ];

    mockRepo.get.mockResolvedValue({
      id: 'wf-1',
      name: 'Test',
      nodes,
      edges,
      variables: {},
    });

    mockExecuteConditionNode.mockReturnValue({
      ...makeNodeResult('cond', false),
      branchTaken: 'false',
    });
    mockExecuteNode.mockResolvedValue(makeNodeResult('falseTarget', 'false path'));
    mockRepo.getLog.mockResolvedValue(makeLog({ status: 'completed' }));

    await service.executeWorkflow('wf-1', 'user1');

    // trueTarget should be skipped
    // falseTarget should execute
    expect(mockExecuteNode).toHaveBeenCalledTimes(1);
  });

  it('emits done event with log status and duration', async () => {
    const nodes = [makeNode('n1', 'toolNode', { toolName: 'test', toolArgs: {} })];
    mockRepo.get.mockResolvedValue({
      id: 'wf-1',
      name: 'Test',
      nodes,
      edges: [],
      variables: {},
    });

    mockExecuteNode.mockResolvedValue(makeNodeResult('n1', 'result'));
    mockRepo.getLog.mockResolvedValue(makeLog({ status: 'completed' }));

    const progressEvents: Array<Record<string, unknown>> = [];
    await service.executeWorkflow('wf-1', 'user1', (e) => progressEvents.push(e));

    const doneEvent = progressEvents.find((e) => e.type === 'done');
    expect(doneEvent).toBeDefined();
    expect(doneEvent!.logId).toBe('log-1');
    expect(doneEvent!.logStatus).toBe('completed');
    expect(doneEvent!.durationMs).toBeGreaterThanOrEqual(0);
  });
});

// ============================================================================
// executeWithRetryAndTimeout
// ============================================================================

describe('executeWithRetryAndTimeout', () => {
  function callRetry(
    node: WorkflowNode,
    executeFn: () => Promise<NodeResult>,
    onProgress?: (event: Record<string, unknown>) => void,
    abortSignal: AbortSignal = new AbortController().signal
  ) {
    return executeWithRetryAndTimeout(
      node as never,
      executeFn as never,
      abortSignal,
      onProgress as never
    );
  }

  it('succeeds on first try with retryAttempts = 0', async () => {
    const node = makeNode('n1', 'toolNode', { retryCount: 2 });
    const executeFn = vi.fn().mockResolvedValue(makeNodeResult('n1', 42));

    const result = await callRetry(node, executeFn);

    expect(result.status).toBe('success');
    expect(result.retryAttempts).toBe(0);
    expect(executeFn).toHaveBeenCalledTimes(1);
  });

  it('retries on failure and succeeds on second attempt', async () => {
    const node = makeNode('n1', 'toolNode', { retryCount: 2 });
    const executeFn = vi
      .fn()
      .mockResolvedValueOnce({ nodeId: 'n1', status: 'error', error: 'fail' })
      .mockResolvedValueOnce(makeNodeResult('n1', 'ok'));

    const result = await callRetry(node, executeFn);

    expect(result.status).toBe('success');
    expect(result.retryAttempts).toBe(1);
    expect(executeFn).toHaveBeenCalledTimes(2);
  });

  it('fails after all retries exhausted', async () => {
    const node = makeNode('n1', 'toolNode', { retryCount: 2 });
    const executeFn = vi
      .fn()
      .mockResolvedValue({ nodeId: 'n1', status: 'error', error: 'persistent' });

    const result = await callRetry(node, executeFn);

    expect(result.status).toBe('error');
    expect(result.retryAttempts).toBe(2);
    expect(executeFn).toHaveBeenCalledTimes(3);
  });

  it('does not retry when retryCount is 0', async () => {
    const node = makeNode('n1', 'toolNode', {});
    const executeFn = vi.fn().mockResolvedValue({ nodeId: 'n1', status: 'error', error: 'oops' });

    const result = await callRetry(node, executeFn);

    expect(result.status).toBe('error');
    expect(result.retryAttempts).toBe(0);
    expect(executeFn).toHaveBeenCalledTimes(1);
  });

  it('emits node_retry progress events', async () => {
    const node = makeNode('n1', 'toolNode', { retryCount: 1 });
    const executeFn = vi
      .fn()
      .mockResolvedValueOnce({ nodeId: 'n1', status: 'error', error: 'fail' })
      .mockResolvedValueOnce(makeNodeResult('n1', 'ok'));

    const events: Array<Record<string, unknown>> = [];
    await callRetry(node, executeFn, (e) => events.push(e));

    expect(events).toHaveLength(1);
    expect(events[0]).toEqual({
      type: 'node_retry',
      nodeId: 'n1',
      retryAttempt: 1,
    });
  });

  it('catches thrown errors from executeFn', async () => {
    const node = makeNode('n1', 'toolNode', { retryCount: 1 });
    const executeFn = vi
      .fn()
      .mockRejectedValueOnce(new Error('Network error'))
      .mockResolvedValueOnce(makeNodeResult('n1', 'recovered'));

    const result = await callRetry(node, executeFn);

    expect(result.status).toBe('success');
    expect(result.retryAttempts).toBe(1);
  });

  it('skips outer timeout for conditionNode (vm-based)', async () => {
    const node = makeNode('n1', 'conditionNode', { timeoutMs: 50 });
    const executeFn = vi.fn().mockResolvedValue(makeNodeResult('n1', true));

    const result = await callRetry(node, executeFn);

    expect(result.status).toBe('success');
    // withTimeout should not have been called since conditionNode is a vm node
    const { withTimeout } = await import('@ownpilot/core');
    expect(withTimeout).not.toHaveBeenCalled();
  });

  it('skips outer timeout for transformerNode (vm-based)', async () => {
    const node = makeNode('n1', 'transformerNode', { timeoutMs: 50 });
    const executeFn = vi.fn().mockResolvedValue(makeNodeResult('n1', 42));

    const result = await callRetry(node, executeFn);

    expect(result.status).toBe('success');
    const { withTimeout } = await import('@ownpilot/core');
    expect(withTimeout).not.toHaveBeenCalled();
  });

  it('wraps with timeout for non-vm nodes when timeoutMs > 0', async () => {
    const node = makeNode('n1', 'toolNode', { timeoutMs: 5000 });
    const executeFn = vi.fn().mockResolvedValue(makeNodeResult('n1', 'ok'));

    await callRetry(node, executeFn);

    const { withTimeout } = await import('@ownpilot/core');
    expect(withTimeout).toHaveBeenCalled();
  });

  it('does not wrap with timeout when timeoutMs is 0', async () => {
    const node = makeNode('n1', 'toolNode', { timeoutMs: 0 });
    const executeFn = vi.fn().mockResolvedValue(makeNodeResult('n1', 'ok'));

    await callRetry(node, executeFn);

    const { withTimeout } = await import('@ownpilot/core');
    expect(withTimeout).not.toHaveBeenCalled();
  });

  it('skips outer timeout for switchNode (vm-based)', async () => {
    const node = makeNode('n1', 'switchNode', { timeoutMs: 50 });
    const executeFn = vi.fn().mockResolvedValue(makeNodeResult('n1', 'a'));

    await callRetry(node, executeFn);

    const { withTimeout } = await import('@ownpilot/core');
    expect(withTimeout).not.toHaveBeenCalled();
  });
});

// ============================================================================
// Additional node types
// ============================================================================

function makeWorkflow(nodes: WorkflowNode[], edges = [], variables = {}) {
  return { id: 'wf-1', name: 'Test', nodes, edges, variables };
}

describe('unknown node types', () => {
  it('fails the node instead of silently executing it as a tool node', async () => {
    const nodes = [makeNode('x1', 'quantumNode', { foo: 'bar' })];
    mockRepo.get.mockResolvedValue(makeWorkflow(nodes));
    mockRepo.getLog.mockResolvedValue(makeLog({ status: 'failed' }));

    const progressEvents: Array<Record<string, unknown>> = [];
    await service.executeWorkflow('wf-1', 'user1', (e) => progressEvents.push(e));

    expect(mockExecuteNode).not.toHaveBeenCalled();
    expect(
      progressEvents.some(
        (e) =>
          e.type === 'node_error' &&
          typeof e.error === 'string' &&
          e.error.includes('Unknown node type "quantumNode"')
      )
    ).toBe(true);
  });
});

describe('httpRequestNode', () => {
  it('executes httpRequestNode', async () => {
    const nodes = [
      makeNode('http1', 'httpRequestNode', { url: 'https://example.com', method: 'GET' }),
    ];
    mockRepo.get.mockResolvedValue(makeWorkflow(nodes));
    mockExecuteHttpRequestNode.mockResolvedValue(makeNodeResult('http1', { status: 200 }));
    mockRepo.getLog.mockResolvedValue(makeLog({ status: 'completed' }));

    await service.executeWorkflow('wf-1', 'user1');

    expect(mockExecuteHttpRequestNode).toHaveBeenCalled();
  });

  it('executes httpRequestNode in dryRun mode', async () => {
    const nodes = [
      makeNode('http1', 'httpRequestNode', { url: 'https://example.com', method: 'POST' }),
    ];
    mockRepo.get.mockResolvedValue(makeWorkflow(nodes));
    mockRepo.getLog.mockResolvedValue(makeLog({ status: 'completed' }));

    const log = await service.executeWorkflow('wf-1', 'user1', undefined, { dryRun: true });

    expect(mockExecuteHttpRequestNode).not.toHaveBeenCalled();
    expect(log).toBeDefined();
  });
});

describe('delayNode', () => {
  it('executes delayNode', async () => {
    const nodes = [makeNode('delay1', 'delayNode', { duration: 100, unit: 'ms' })];
    mockRepo.get.mockResolvedValue(makeWorkflow(nodes));
    mockExecuteDelayNode.mockResolvedValue(makeNodeResult('delay1', null));
    mockRepo.getLog.mockResolvedValue(makeLog({ status: 'completed' }));

    await service.executeWorkflow('wf-1', 'user1');

    expect(mockExecuteDelayNode).toHaveBeenCalled();
  });

  it('executes delayNode in dryRun mode', async () => {
    const nodes = [makeNode('delay1', 'delayNode', { duration: 5, unit: 'seconds' })];
    mockRepo.get.mockResolvedValue(makeWorkflow(nodes));
    mockRepo.getLog.mockResolvedValue(makeLog({ status: 'completed' }));

    await service.executeWorkflow('wf-1', 'user1', undefined, { dryRun: true });

    expect(mockExecuteDelayNode).not.toHaveBeenCalled();
  });
});

describe('switchNode', () => {
  it('executes switchNode and skips non-matched branches', async () => {
    const nodes = [
      makeNode('sw1', 'switchNode', {
        cases: [{ label: 'caseA' }, { label: 'caseB' }],
        value: 'x',
      }),
      makeNode('targetA', 'toolNode', { toolName: 'ta', toolArgs: {} }),
      makeNode('targetB', 'toolNode', { toolName: 'tb', toolArgs: {} }),
      makeNode('targetDef', 'toolNode', { toolName: 'td', toolArgs: {} }),
    ];
    const edges = [
      makeEdge('sw1', 'targetA', 'caseA'),
      makeEdge('sw1', 'targetB', 'caseB'),
      makeEdge('sw1', 'targetDef', 'default'),
    ];
    mockRepo.get.mockResolvedValue(makeWorkflow(nodes, edges));
    mockExecuteSwitchNode.mockResolvedValue({
      ...makeNodeResult('sw1', null),
      branchTaken: 'caseA',
    });
    mockExecuteNode.mockResolvedValue(makeNodeResult('targetA', 'ok'));
    mockRepo.getLog.mockResolvedValue(makeLog({ status: 'completed' }));

    const progressEvents: Array<Record<string, unknown>> = [];
    await service.executeWorkflow('wf-1', 'user1', (e) => progressEvents.push(e));

    expect(mockExecuteSwitchNode).toHaveBeenCalled();
    // targetB and targetDef should be skipped
    const skipped = progressEvents.filter((e) => e.status === 'skipped');
    expect(skipped.length).toBeGreaterThanOrEqual(2);
  });
});

describe('notificationNode', () => {
  it('executes notificationNode', async () => {
    const nodes = [makeNode('notif1', 'notificationNode', { message: 'Done!', severity: 'info' })];
    mockRepo.get.mockResolvedValue(makeWorkflow(nodes));
    mockExecuteNotificationNode.mockResolvedValue(makeNodeResult('notif1', { sent: true }));
    mockRepo.getLog.mockResolvedValue(makeLog({ status: 'completed' }));

    await service.executeWorkflow('wf-1', 'user1');

    expect(mockExecuteNotificationNode).toHaveBeenCalled();
  });

  it('executes notificationNode in dryRun mode', async () => {
    const nodes = [makeNode('notif1', 'notificationNode', { message: 'Test', severity: 'warn' })];
    mockRepo.get.mockResolvedValue(makeWorkflow(nodes));
    mockRepo.getLog.mockResolvedValue(makeLog({ status: 'completed' }));

    await service.executeWorkflow('wf-1', 'user1', undefined, { dryRun: true });

    expect(mockExecuteNotificationNode).not.toHaveBeenCalled();
  });
});

describe('parallelNode', () => {
  it('executes parallelNode and builds branch results', async () => {
    const nodes = [makeNode('par1', 'parallelNode', { branchCount: 2 })];
    mockRepo.get.mockResolvedValue(makeWorkflow(nodes));
    mockRepo.getLog.mockResolvedValue(makeLog({ status: 'completed' }));

    const progressEvents: Array<Record<string, unknown>> = [];
    await service.executeWorkflow('wf-1', 'user1', (e) => progressEvents.push(e));

    const nodeComplete = progressEvents.find(
      (e) => e.type === 'node_complete' && e.nodeId === 'par1'
    );
    expect(nodeComplete).toBeDefined();
    expect((nodeComplete!.output as { branchCount: number }).branchCount).toBe(2);
  });

  it('executes parallelNode in dryRun mode', async () => {
    const nodes = [makeNode('par1', 'parallelNode', { branchCount: 3 })];
    mockRepo.get.mockResolvedValue(makeWorkflow(nodes));
    mockRepo.getLog.mockResolvedValue(makeLog({ status: 'completed' }));

    const log = await service.executeWorkflow('wf-1', 'user1', undefined, { dryRun: true });

    expect(log).toBeDefined();
  });

  it('uses default branchCount of 2 when not specified', async () => {
    const nodes = [makeNode('par1', 'parallelNode', {})];
    mockRepo.get.mockResolvedValue(makeWorkflow(nodes));
    mockRepo.getLog.mockResolvedValue(makeLog({ status: 'completed' }));

    const progressEvents: Array<Record<string, unknown>> = [];
    await service.executeWorkflow('wf-1', 'user1', (e) => progressEvents.push(e));

    const nc = progressEvents.find((e) => e.nodeId === 'par1' && e.type === 'node_complete');
    expect((nc!.output as { branchCount: number }).branchCount).toBe(2);
  });

  it('identifies branch targets from edges with sourceHandle (covers lines 327-328)', async () => {
    const nodes = [
      makeNode('par1', 'parallelNode', { branchCount: 2 }),
      makeNode('n1', 'toolNode', { toolName: 't1', toolArgs: {} }),
      makeNode('n2', 'toolNode', { toolName: 't2', toolArgs: {} }),
    ];
    const edges = [makeEdge('par1', 'n1', 'branch-0'), makeEdge('par1', 'n2', 'branch-1')];
    mockRepo.get.mockResolvedValue(makeWorkflow(nodes, edges));
    mockExecuteNode.mockResolvedValue(makeNodeResult('n1', 'ok'));
    mockRepo.getLog.mockResolvedValue(makeLog({ status: 'completed' }));

    const progressEvents: Array<Record<string, unknown>> = [];
    await service.executeWorkflow('wf-1', 'user1', (e) => progressEvents.push(e));

    const nc = progressEvents.find((e) => e.nodeId === 'par1' && e.type === 'node_complete');
    expect(nc).toBeDefined();
    const output = nc!.output as { branches: Record<string, { targets: string[] }> };
    expect(output.branches['branch-0']?.targets).toContain('n1');
  });

  it('falls into catch block when onProgress throws during parallel success (line 354)', async () => {
    const nodes = [makeNode('par1', 'parallelNode', { branchCount: 2 })];
    mockRepo.get.mockResolvedValue(makeWorkflow(nodes));
    mockRepo.getLog.mockResolvedValue(makeLog({ status: 'failed' }));

    // Throw from onProgress when node_complete fires for par1 — triggers catch block
    const onProgress = vi.fn().mockImplementation((e: Record<string, unknown>) => {
      if (e.type === 'node_complete' && e.nodeId === 'par1') {
        throw new Error('Progress handler exploded');
      }
    });

    const result = await service.executeWorkflow('wf-1', 'user1', onProgress);
    expect(result).toBeDefined();
  });
});

describe('mergeNode', () => {
  it('executes mergeNode', async () => {
    const nodes = [
      makeNode('n1', 'toolNode', { toolName: 'tool1', toolArgs: {} }),
      makeNode('n2', 'toolNode', { toolName: 'tool2', toolArgs: {} }),
      makeNode('merge1', 'mergeNode', {}),
    ];
    const edges = [makeEdge('n1', 'merge1'), makeEdge('n2', 'merge1')];
    mockRepo.get.mockResolvedValue(makeWorkflow(nodes, edges));
    mockExecuteNode.mockResolvedValue(makeNodeResult('n1', 'v1'));
    mockExecuteMergeNode.mockResolvedValue(makeNodeResult('merge1', { merged: true }));
    mockRepo.getLog.mockResolvedValue(makeLog({ status: 'completed' }));

    await service.executeWorkflow('wf-1', 'user1');

    expect(mockExecuteMergeNode).toHaveBeenCalled();
  });

  it('does NOT skip a rejoin node reachable from the taken branch (if/else diamond)', async () => {
    // cond ─(true)→ A ─┐
    //      └(false)→ B ─┴→ join
    // Taking the "true" branch must skip B but MUST still run `join`, because
    // `join` is reachable from the live A branch. The not-taken-branch skip
    // must not swallow a node that a live branch also feeds.
    const nodes = [
      makeNode('cond', 'conditionNode', { expression: 'true' }),
      makeNode('A', 'toolNode', { toolName: 't1', toolArgs: {} }),
      makeNode('B', 'toolNode', { toolName: 't2', toolArgs: {} }),
      makeNode('join', 'toolNode', { toolName: 't3', toolArgs: {} }),
    ];
    const edges = [
      makeEdge('cond', 'A', 'true'),
      makeEdge('cond', 'B', 'false'),
      makeEdge('A', 'join'),
      makeEdge('B', 'join'),
    ];
    mockRepo.get.mockResolvedValue(makeWorkflow(nodes, edges));

    mockExecuteConditionNode.mockReturnValue({
      ...makeNodeResult('cond', true),
      branchTaken: 'true',
    });
    mockExecuteNode.mockImplementation((node: WorkflowNode) =>
      Promise.resolve(makeNodeResult(node.id, `ran-${node.id}`))
    );
    mockRepo.getLog.mockResolvedValue(makeLog({ status: 'completed' }));

    const progressEvents: Array<Record<string, unknown>> = [];
    await service.executeWorkflow('wf-1', 'user1', (e) => progressEvents.push(e));

    // B (not-taken branch) is skipped.
    expect(progressEvents.some((e) => e.nodeId === 'B' && e.status === 'skipped')).toBe(true);

    // join must NOT be skipped — it is reachable from the live A branch.
    expect(progressEvents.some((e) => e.nodeId === 'join' && e.status === 'skipped')).toBe(false);
    // join must actually execute.
    const joinRan = (mockExecuteNode.mock.calls as Array<[WorkflowNode]>).some(
      ([n]) => n.id === 'join'
    );
    expect(joinRan).toBe(true);
  });
});

describe('stickyNoteNode', () => {
  it('skips stickyNoteNode with status skipped', async () => {
    const nodes = [makeNode('sticky1', 'stickyNoteNode', { text: 'A note' })];
    mockRepo.get.mockResolvedValue(makeWorkflow(nodes));
    mockRepo.getLog.mockResolvedValue(makeLog({ status: 'completed' }));

    const progressEvents: Array<Record<string, unknown>> = [];
    await service.executeWorkflow('wf-1', 'user1', (e) => progressEvents.push(e));

    // stickyNote is skipped → node_complete with status skipped
    const nc = progressEvents.find((e) => e.nodeId === 'sticky1' && e.type === 'node_complete');
    expect(nc).toBeDefined();
    expect(nc!.status).toBe('skipped');
  });
});

describe('approvalNode', () => {
  it('returns the stored pause if the log disappears before the final read', async () => {
    mockRepo.get.mockResolvedValue(makeWorkflow([makeNode('gate', 'approvalNode')]));
    mockApprovalsRepo.create.mockResolvedValue({ id: 'approval-1' });
    const result = await service.executeWorkflow('wf-1', 'user1');
    expect(result).toMatchObject({
      status: 'awaiting_approval',
      nodeResults: { gate: { status: 'running', output: { approvalId: 'approval-1' } } },
    });
  });

  it('returns the rejection if the log disappears after saving the decision', async () => {
    mockRepo.get.mockResolvedValue(makeWorkflow([makeNode('gate', 'approvalNode')]));
    mockRepo.getLog.mockResolvedValueOnce(makeLog({ status: 'awaiting_approval' }));
    const result = await service.resumeFromApproval('wf-1', 'user1', 'gate', 'rejected', 'log-1');
    expect(result).toMatchObject({
      status: 'failed',
      error: 'Approval rejected',
      completedAt: expect.any(Date),
      nodeResults: { gate: { output: { approved: false } } },
    });
  });

  it('runs a step added during a pause even if its id was previously an output alias', async () => {
    const source = makeNode('source', 'toolNode', { outputAlias: 'later' });
    const gate = makeNode('gate', 'approvalNode');
    const later = makeNode('later', 'toolNode', { toolName: 'next', toolArgs: {} });
    mockRepo.get.mockResolvedValue(
      makeWorkflow([source, gate, later], [makeEdge('source', 'gate'), makeEdge('gate', 'later')])
    );
    const saved = makeNodeResult('source', 'first');
    mockRepo.getLog.mockResolvedValue(
      makeLog({
        status: 'awaiting_approval',
        nodeResults: { source: saved, later: saved, gate: { nodeId: 'gate', status: 'running' } },
      })
    );
    mockExecuteNode.mockResolvedValue(makeNodeResult('later', 'second'));

    await service.resumeFromApproval('wf-1', 'user1', 'gate', 'approved', 'log-1');

    expect(mockExecuteNode.mock.calls.map(([node]) => node.id)).toEqual(['later']);
    expect(mockRepo.updateLog.mock.calls[0]![1].nodeResults.later?.nodeId).not.toBe('source');
  });

  it('adds execution time before and after the pause without counting the wait', async () => {
    const log = makeLog();
    const nodes = [
      makeNode('a', 'toolNode'),
      makeNode('gate', 'approvalNode'),
      makeNode('b', 'toolNode'),
    ];
    mockRepo.get.mockResolvedValue(
      makeWorkflow(nodes, [makeEdge('a', 'gate'), makeEdge('gate', 'b')])
    );
    mockRepo.createLog.mockImplementation(async () => structuredClone(log));
    mockRepo.getLog.mockImplementation(async () => structuredClone(log));
    mockRepo.updateLog.mockImplementation(async (_id, update) =>
      Object.assign(log, structuredClone(update))
    );
    mockApprovalsRepo.create.mockResolvedValue({ id: 'approval-1' });
    let now = 1000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
    mockExecuteNode.mockImplementation(async (node: WorkflowNode) => {
      now += 10;
      return makeNodeResult(node.id, 'ok');
    });
    try {
      await service.executeWorkflow('wf-1', 'user1');
      now += 100000;
      const resumed = await service.resumeFromApproval(
        'wf-1',
        'user1',
        'gate',
        'approved',
        'log-1'
      );
      expect(resumed.durationMs).toBe(20);
    } finally {
      clock.mockRestore();
    }
  });

  it.each(['node_complete', 'done'])(
    'preserves the pause if the %s observer throws',
    async (type) => {
      mockRepo.get.mockResolvedValue(makeWorkflow([makeNode('gate', 'approvalNode')]));
      mockApprovalsRepo.create.mockResolvedValue({ id: 'approval-1' });
      const statuses: string[] = [];
      mockRepo.updateLog.mockImplementation(async (_id, update) => {
        if (update.status) statuses.push(update.status);
      });
      await service.executeWorkflow('wf-1', 'user1', (event) => {
        if (event.type === type && statuses.at(-1) === 'awaiting_approval')
          throw new Error('disconnected');
      });
      expect(statuses).toEqual(['awaiting_approval']);
      expect(mockRepo.markRun).not.toHaveBeenCalled();
    }
  );

  it('does not request approval after cancellation during the level checkpoint', async () => {
    mockRepo.get.mockResolvedValue(makeWorkflow([makeNode('ap1', 'approvalNode')]));
    const saved = Promise.withResolvers<void>();
    const saving = Promise.withResolvers<void>();
    mockRepo.updateLog.mockImplementationOnce(() => {
      saving.resolve();
      return saved.promise;
    });
    const run = service.executeWorkflow('wf-1', 'user1');
    await saving.promise;
    service.cancelExecution('wf-1');
    saved.resolve();
    await run;
    expect(mockApprovalsRepo.create).not.toHaveBeenCalled();
    expect(mockRepo.updateLog).toHaveBeenLastCalledWith(
      'log-1',
      expect.objectContaining({ status: 'cancelled' })
    );
  });

  it('pauses workflow at approval node and returns awaiting_approval log', async () => {
    const nodes = [
      makeNode('ap1', 'approvalNode', { approvalMessage: 'Please approve', timeoutMinutes: 30 }),
    ];
    mockRepo.get.mockResolvedValue(makeWorkflow(nodes));
    mockApprovalsRepo.create.mockResolvedValue({ id: 'approval-1' });
    mockRepo.updateLog.mockResolvedValue(undefined);
    mockRepo.getLog.mockResolvedValue(makeLog({ status: 'awaiting_approval' }));

    const progressEvents: Array<Record<string, unknown>> = [];
    const log = await service.executeWorkflow('wf-1', 'user1', (e) => progressEvents.push(e));

    expect(mockApprovalsRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({ workflowId: 'wf-1', nodeId: 'ap1' })
    );
    expect(log.status).toBe('awaiting_approval');
    // Should emit done with awaiting_approval
    const doneEvent = progressEvents.find(
      (e) => e.type === 'done' && e.logStatus === 'awaiting_approval'
    );
    expect(doneEvent).toBeDefined();
  });

  it('broadcasts approval:required for the new gate so open Approvals pages refresh (F1151)', async () => {
    const nodes = [makeNode('ap1', 'approvalNode', { approvalMessage: 'Please approve' })];
    mockRepo.get.mockResolvedValue(makeWorkflow(nodes));
    mockApprovalsRepo.create.mockResolvedValue({ id: 'approval-1' });
    mockRepo.updateLog.mockResolvedValue(undefined);
    mockRepo.getLog.mockResolvedValue(makeLog({ status: 'awaiting_approval' }));

    await service.executeWorkflow('wf-1', 'user1');

    expect(mockWsBroadcast).toHaveBeenCalledWith('approval:required', {
      approvalId: 'approval-1',
      workflowId: 'wf-1',
      nodeId: 'ap1',
    });
  });

  it('persists awaiting_approval and never overwrites it with failed', async () => {
    const nodes = [
      makeNode('ap1', 'approvalNode', { approvalMessage: 'Please approve', timeoutMinutes: 30 }),
    ];
    mockRepo.get.mockResolvedValue(makeWorkflow(nodes));
    mockApprovalsRepo.create.mockResolvedValue({ id: 'approval-1' });
    const statuses: string[] = [];
    mockRepo.updateLog.mockImplementation(async (_id: string, patch: Record<string, unknown>) => {
      if (typeof patch.status === 'string') statuses.push(patch.status);
      return undefined;
    });
    mockRepo.getLog.mockResolvedValue(makeLog({ status: 'awaiting_approval' }));

    await service.executeWorkflow('wf-1', 'user1');

    // The LAST status persisted must be awaiting_approval — never overwritten
    // to 'failed' by a finalize step treating the pause as a node error.
    expect(statuses[statuses.length - 1]).toBe('awaiting_approval');
    expect(statuses).not.toContain('failed');
  });

  it('resumeFromApproval re-pauses when it reaches a second approval node', async () => {
    const nodes = [
      makeNode('ap1', 'approvalNode', { approvalMessage: 'First', timeoutMinutes: 30 }),
      makeNode('ap2', 'approvalNode', { approvalMessage: 'Second', timeoutMinutes: 30 }),
    ];
    const edges = [makeEdge('ap1', 'ap2')];
    mockRepo.get.mockResolvedValue(makeWorkflow(nodes, edges));
    mockApprovalsRepo.create.mockResolvedValue({ id: 'approval-2' });

    const statuses: string[] = [];
    mockRepo.updateLog.mockImplementation(async (_id: string, patch: Record<string, unknown>) => {
      if (typeof patch.status === 'string') statuses.push(patch.status);
      return undefined;
    });
    mockRepo.getLog.mockResolvedValue(makeLog({ status: 'awaiting_approval', nodeResults: {} }));

    await service.resumeFromApproval('wf-1', 'user1', 'ap1', 'approved', 'log-1');

    // Resuming past ap1 hits ap2, which must pause again — not fail.
    expect(statuses).not.toContain('failed');
    expect(statuses[statuses.length - 1]).toBe('awaiting_approval');
  });

  it('executes approvalNode in dryRun mode (no approval created)', async () => {
    const nodes = [
      makeNode('ap1', 'approvalNode', { approvalMessage: 'Approve this', timeoutMinutes: 10 }),
    ];
    mockRepo.get.mockResolvedValue(makeWorkflow(nodes));
    mockRepo.getLog.mockResolvedValue(makeLog({ status: 'completed' }));

    await service.executeWorkflow('wf-1', 'user1', undefined, { dryRun: true });

    expect(mockApprovalsRepo.create).not.toHaveBeenCalled();
  });

  it('runs nothing after an approval that could not be asked for', async () => {
    mockRepo.get.mockResolvedValue(
      makeWorkflow(
        [
          makeNode('ap1', 'approvalNode', {}),
          makeNode('n1', 'toolNode', { toolName: 't', toolArgs: {} }),
          makeNode('h', 'errorHandlerNode', { continueOnSuccess: true }),
        ],
        [makeEdge('ap1', 'n1')]
      )
    );
    mockApprovalsRepo.create.mockRejectedValueOnce(new Error('DB down'));

    await service.executeWorkflow('wf-1', 'user1');

    expect(mockExecuteNode).not.toHaveBeenCalled();
    expect(mockRepo.updateLog).toHaveBeenLastCalledWith(
      'log-1',
      expect.objectContaining({ status: 'failed' })
    );
  });

  it('still asks when the alias of another node is the id of the approval', async () => {
    mockRepo.get.mockResolvedValue(
      makeWorkflow(
        [
          makeNode('n1', 'toolNode', { toolName: 't', toolArgs: {}, outputAlias: 'ap1' }),
          makeNode('ap1', 'approvalNode', {}),
        ],
        [makeEdge('n1', 'ap1')]
      )
    );
    mockExecuteNode.mockResolvedValue(makeNodeResult('n1', 'done'));
    mockApprovalsRepo.create.mockResolvedValue({ id: 'approval-1' });

    await service.executeWorkflow('wf-1', 'user1');

    expect(mockApprovalsRepo.create).toHaveBeenCalledTimes(1);
  });

  it('stores what runs beside an approval before it asks, and asks one at a time', async () => {
    mockRepo.get.mockResolvedValue(
      makeWorkflow([
        makeNode('ap1', 'approvalNode', {}),
        makeNode('ap2', 'approvalNode', {}),
        makeNode('n1', 'toolNode', { toolName: 't', toolArgs: {} }),
      ])
    );
    mockExecuteNode.mockResolvedValue(makeNodeResult('n1', 'done'));
    mockApprovalsRepo.create.mockResolvedValue({ id: 'approval-1' });
    const updates: Array<{ status?: string; done?: string }> = [];
    mockRepo.updateLog.mockImplementation(
      async (_id: string, patch: { status?: string; nodeResults?: Record<string, NodeResult> }) => {
        updates.push({ status: patch.status, done: patch.nodeResults?.n1?.status });
      }
    );

    await service.executeWorkflow('wf-1', 'user1');

    expect(updates).toEqual([
      { status: undefined, done: 'success' },
      { status: 'awaiting_approval', done: 'success' },
    ]);
    expect(mockApprovalsRepo.create).toHaveBeenCalledTimes(1);
  });

  it('releases the lock when the resume status update throws (no permanent wedge)', async () => {
    mockRepo.get.mockResolvedValue(makeWorkflow([makeNode('n1', 'toolNode')]));
    mockRepo.getLog.mockResolvedValue(makeLog({ status: 'awaiting_approval', nodeResults: {} }));
    // The 'running' status update runs after the lock is acquired but before the
    // main try/finally; a throw there must still release the lock, otherwise the
    // paused workflow is wedged "running" and can never be resumed.
    mockRepo.updateLog.mockRejectedValueOnce(new Error('DB down'));

    await expect(
      service.resumeFromApproval('wf-1', 'user1', 'ap1', 'approved', 'log-1')
    ).rejects.toThrow('DB down');

    expect(service.isRunning('wf-1')).toBe(false);
  });
});

describe('subWorkflowNode', () => {
  it.each(['release', 'cancel', 'deadline', 'committed'] as const)(
    'handles a slow child during the retry window (%s)',
    async (phase) => {
      const { withTimeout } = await import('@ownpilot/core/types');
      const real =
        await vi.importActual<typeof import('@ownpilot/core/types')>('@ownpilot/core/types');
      vi.mocked(withTimeout)
        .mockImplementationOnce(real.withTimeout)
        .mockImplementationOnce(real.withTimeout);
      const call = makeNode('call', 'subWorkflowNode', {
        subWorkflowId: 'child',
        timeoutMs: 500,
        retryCount: 1,
      });
      const child = { ...makeWorkflow([makeNode('step', 'toolNode')]), id: 'child' };
      mockRepo.get.mockResolvedValueOnce(makeWorkflow([call])).mockResolvedValue(child);
      let childCount = 0;
      mockRepo.createLog.mockImplementation(async (workflowId: string) =>
        workflowId === 'child'
          ? makeLog({ id: ++childCount === 1 ? 'first' : 'second', workflowId })
          : makeLog()
      );
      const gate = Promise.withResolvers<void>();
      const entered = Promise.withResolvers<void>();
      const hold = async () => {
        entered.resolve();
        await gate.promise;
      };
      mockExecuteNode.mockImplementation(async () => {
        if (phase !== 'committed') await hold();
        return makeNodeResult('step', 'ok');
      });
      if (phase === 'committed') {
        mockRepo.getLog.mockImplementationOnce(async () => {
          await hold();
          return makeLog({
            id: 'first',
            workflowId: 'child',
            status: 'completed',
            nodeResults: { step: makeNodeResult('step', 'ok') },
          });
        });
      }

      vi.useFakeTimers();
      try {
        const pending = service.executeWorkflow('wf-1', 'user1');
        await entered.promise;
        await vi.advanceTimersByTimeAsync(500);
        if (phase === 'committed') gate.resolve();
        await vi.advanceTimersByTimeAsync(100);
        if (phase === 'cancel') expect(service.cancelExecution('wf-1')).toBe(true);
        if (phase === 'deadline') await vi.advanceTimersByTimeAsync(500);
        if (phase === 'cancel' || phase === 'deadline') {
          await vi.advanceTimersByTimeAsync(0);
          expect(service.isRunning('wf-1')).toBe(false);
          expect(service.isRunning('child')).toBe(true);
        }
        gate.resolve();
        await vi.advanceTimersByTimeAsync(0);
        const log = await pending;
        expect(mockExecuteNode).toHaveBeenCalledTimes(phase === 'release' ? 2 : 1);
        if (phase === 'cancel') expect(log.status).toBe('cancelled');
        else if (phase === 'deadline') expect(log.nodeResults.call?.error).toMatch(/timeout/i);
        else expect(log.nodeResults.call).toMatchObject({ status: 'success', output: 'ok' });
        expect(service.isRunning('child')).toBe(false);
        expect(vi.getTimerCount()).toBe(0);
      } finally {
        gate.resolve();
        await vi.advanceTimersByTimeAsync(1000);
        vi.useRealTimers();
      }
    }
  );

  it('cancels the expired child before retrying and only advances the new attempt', async () => {
    const { withTimeout } = await import('@ownpilot/core/types');
    const real =
      await vi.importActual<typeof import('@ownpilot/core/types')>('@ownpilot/core/types');
    vi.mocked(withTimeout)
      .mockImplementationOnce(real.withTimeout)
      .mockImplementationOnce(real.withTimeout);
    const call = makeNode('call', 'subWorkflowNode', {
      subWorkflowId: 'child',
      timeoutMs: 500,
      retryCount: 1,
    });
    const child = {
      ...makeWorkflow(
        [makeNode('wait', 'delayNode'), makeNode('next', 'toolNode')],
        [makeEdge('wait', 'next')]
      ),
      id: 'child',
    };
    mockRepo.get.mockResolvedValueOnce(makeWorkflow([call])).mockResolvedValue(child);
    mockRepo.createLog
      .mockResolvedValueOnce(makeLog())
      .mockResolvedValueOnce(makeLog({ id: 'attempt-1', workflowId: 'child' }))
      .mockResolvedValueOnce(makeLog({ id: 'attempt-2', workflowId: 'child' }));
    const release = Promise.withResolvers<void>();
    mockExecuteDelayNode
      .mockImplementationOnce(async (_node, _outputs, _vars, signal: AbortSignal) => {
        signal.addEventListener('abort', () => release.resolve(), { once: true });
        await release.promise;
        return makeNodeResult('wait', 'late');
      })
      .mockResolvedValueOnce(makeNodeResult('wait', 'ready'));
    mockExecuteNode.mockResolvedValueOnce(makeNodeResult('next', 'ok'));
    vi.useFakeTimers();
    try {
      const pending = service.executeWorkflow('wf-1', 'user1');
      await vi.advanceTimersByTimeAsync(600);
      const log = await pending;
      expect(log.nodeResults.call).toMatchObject({
        status: 'success',
        retryAttempts: 1,
        output: 'ok',
      });
      expect(mockRepo.updateLog).toHaveBeenCalledWith(
        'attempt-1',
        expect.objectContaining({ status: 'cancelled' })
      );
      expect(mockExecuteNode).toHaveBeenCalledTimes(1);
      expect(service.isRunning('child')).toBe(false);
    } finally {
      release.resolve();
      await vi.advanceTimersByTimeAsync(0);
      vi.useRealTimers();
    }
  });

  it('leaves no pending approval when a nested workflow is retried', async () => {
    const call = makeNode('call', 'subWorkflowNode', { subWorkflowId: 'child', retryCount: 1 });
    const child = { ...makeWorkflow([makeNode('gate', 'approvalNode')]), id: 'child' };
    mockRepo.get.mockResolvedValueOnce(makeWorkflow([call])).mockResolvedValue(child);
    mockApprovalsRepo.create.mockResolvedValue({ id: 'pending' });
    const log = await service.executeWorkflow('wf-1', 'user1');
    expect(log.status).toBe('failed');
    expect(log.nodeResults.call?.error).toContain('approval');
    expect(mockApprovalsRepo.create).not.toHaveBeenCalled();
    expect(mockWsBroadcast).not.toHaveBeenCalled();
  });

  it.each([true, false])(
    'cancels during child lookup without touching the target (busy=%s)',
    async (busy) => {
      const existing = new AbortController();
      if (busy) testLocks.set('sub-wf', existing);
      const lookup = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      mockRepo.get
        .mockResolvedValueOnce(
          makeWorkflow([makeNode('sw1', 'subWorkflowNode', { subWorkflowId: 'sub-wf' })])
        )
        .mockImplementationOnce(async () => {
          lookup.resolve();
          await release.promise;
          return { ...makeWorkflow([makeNode('n1', 'toolNode')]), id: 'sub-wf' };
        });
      mockExecuteNode.mockResolvedValue(makeNodeResult('n1', 'ok'));
      const parent = service.executeWorkflow('wf-1', 'user1');
      await lookup.promise;
      service.cancelExecution('wf-1');
      release.resolve();
      await parent;
      expect(existing.signal.aborted).toBe(false);
      expect(mockRepo.createLog).toHaveBeenCalledTimes(1);
      expect(service.isRunning('sub-wf')).toBe(busy);
    }
  );

  it('returns error when subWorkflowId is not configured', async () => {
    const nodes = [makeNode('sw1', 'subWorkflowNode', {})];
    mockRepo.get.mockResolvedValue(makeWorkflow(nodes));
    mockRepo.getLog.mockResolvedValue(makeLog({ status: 'failed' }));

    const progressEvents: Array<Record<string, unknown>> = [];
    await service.executeWorkflow('wf-1', 'user1', (e) => progressEvents.push(e));

    const nc = progressEvents.find((e) => e.nodeId === 'sw1' && e.type === 'node_complete');
    expect(nc).toBeUndefined(); // error flow skips node_complete
    const ne = progressEvents.find((e) => e.nodeId === 'sw1' && e.type === 'node_error');
    expect(ne).toBeDefined();
  });

  it('returns error when max depth is exceeded', async () => {
    const nodes = [makeNode('sw1', 'subWorkflowNode', { subWorkflowId: 'sub-wf', maxDepth: 2 })];
    mockRepo.get.mockResolvedValue(makeWorkflow(nodes));
    mockRepo.getLog.mockResolvedValue(makeLog({ status: 'failed' }));

    const progressEvents: Array<Record<string, unknown>> = [];
    // depth = 3 exceeds maxDepth = 2
    await service.executeWorkflow('wf-1', 'user1', (e) => progressEvents.push(e), { depth: 3 });

    const ne = progressEvents.find((e) => e.type === 'node_error');
    expect(ne).toBeDefined();
    expect(String(ne!.error)).toContain('depth');
  });

  it('clamps an attacker-set maxDepth to the hard server ceiling (DoS guard)', async () => {
    // Node requests an enormous depth; the server must clamp to MAX_SUBWORKFLOW_DEPTH
    // (10). At depth 10 the clamped ceiling is hit and the recursion errors out,
    // proving swData.maxDepth cannot drive unbounded A→B→A recursion.
    const nodes = [
      makeNode('sw1', 'subWorkflowNode', { subWorkflowId: 'sub-wf', maxDepth: 1_000_000 }),
    ];
    mockRepo.get.mockResolvedValue(makeWorkflow(nodes));
    mockRepo.getLog.mockResolvedValue(makeLog({ status: 'failed' }));

    const progressEvents: Array<Record<string, unknown>> = [];
    await service.executeWorkflow('wf-1', 'user1', (e) => progressEvents.push(e), { depth: 10 });

    const ne = progressEvents.find((e) => e.type === 'node_error');
    expect(ne).toBeDefined();
    expect(String(ne!.error)).toContain('depth');
  });

  it('executes subWorkflowNode in dryRun mode', async () => {
    const nodes = [
      makeNode('sw1', 'subWorkflowNode', { subWorkflowId: 'sub-wf', inputMapping: {} }),
    ];
    mockRepo.get.mockResolvedValue(makeWorkflow(nodes));
    mockRepo.getLog.mockResolvedValue(makeLog({ status: 'completed' }));

    const log = await service.executeWorkflow('wf-1', 'user1', undefined, { dryRun: true });

    expect(log).toBeDefined();
  });

  it('returns error when sub-workflow cannot be found at execution time', async () => {
    const nodes = [makeNode('sw1', 'subWorkflowNode', { subWorkflowId: 'sub-wf' })];
    // 1st call: main workflow; 2nd call (subRepo.get): returns null
    mockRepo.get.mockResolvedValueOnce(makeWorkflow(nodes)).mockResolvedValueOnce(null);
    mockRepo.getLog.mockResolvedValue(makeLog({ status: 'failed' }));

    const progressEvents: Array<Record<string, unknown>> = [];
    await service.executeWorkflow('wf-1', 'user1', (e) => progressEvents.push(e));

    const ne = progressEvents.find((e) => e.type === 'node_error' && e.nodeId === 'sw1');
    expect(ne).toBeDefined();
    expect(String(ne!.error)).toContain('not found');
  });

  it('passes the mapped inputs to the sub-workflow as its variables', async () => {
    const sub = {
      ...makeWorkflow([makeNode('sub-n1', 'toolNode', { toolName: 't', toolArgs: {} })]),
      id: 'sub-wf',
      variables: { city: 'default', kept: 1 },
    };
    mockRepo.get.mockImplementation(async (id: string) =>
      id === 'sub-wf'
        ? sub
        : makeWorkflow([
            makeNode('sw1', 'subWorkflowNode', {
              subWorkflowId: 'sub-wf',
              inputMapping: { city: 'mapped' },
            }),
          ])
    );
    mockExecuteNode.mockResolvedValue(makeNodeResult('sub-n1', 'ok'));
    mockRepo.getLog.mockResolvedValue(makeLog({ status: 'completed' }));

    await service.executeWorkflow('wf-1', 'user1');

    expect(mockExecuteNode.mock.calls[0]![2]).toEqual({ city: 'mapped', kept: 1 });
    mockRepo.get.mockReset();
  });

  it('fails when the sub-workflow waits for an approval', async () => {
    mockRepo.get.mockResolvedValue(
      makeWorkflow([makeNode('sw1', 'subWorkflowNode', { subWorkflowId: 'sub-wf' })])
    );
    const execute = vi
      .spyOn(service, 'executeWorkflow')
      .mockResolvedValue(makeLog({ status: 'awaiting_approval' }));
    const run = WorkflowService.prototype.executeWorkflow.bind(service);
    const events: Array<Record<string, unknown>> = [];

    await run('wf-1', 'user1', (e) => events.push(e as never));

    expect(execute).toHaveBeenCalledTimes(1);
    expect(String(events.find((e) => e.type === 'node_error')?.error)).toContain('approval');
  });

  it.each([false, true])(
    'returns the final child step after reloading reordered results (tied times=%s)',
    async (tied) => {
      const parent = makeWorkflow([
        makeNode('call', 'subWorkflowNode', { subWorkflowId: 'child' }),
      ]);
      const child = {
        ...makeWorkflow(
          [
            makeNode('prepare', 'toolNode', { outputAlias: 'saved' }),
            makeNode('finish', 'toolNode'),
          ],
          [makeEdge('prepare', 'finish')]
        ),
        id: 'child',
      };
      mockRepo.get.mockResolvedValueOnce(parent).mockResolvedValueOnce(child);
      mockRepo.createLog
        .mockResolvedValueOnce(makeLog())
        .mockResolvedValueOnce(makeLog({ id: 'child-log', workflowId: 'child' }));
      const prepare = {
        ...makeNodeResult('prepare', 'start'),
        completedAt: '2026-01-02T10:00:00.001Z',
      };
      const finish = {
        ...makeNodeResult('finish', false),
        completedAt: tied ? prepare.completedAt : '2026-01-02T10:00:00.002Z',
      };
      mockExecuteNode.mockResolvedValueOnce(prepare).mockResolvedValueOnce(finish);
      mockRepo.getLog.mockResolvedValueOnce(
        makeLog({
          id: 'child-log',
          workflowId: 'child',
          status: 'completed',
          nodeResults: { finish, prepare, saved: { ...prepare } },
        })
      );

      const log = await service.executeWorkflow('wf-1', 'user1');

      expect(mockExecuteNode.mock.calls.map(([node]) => node.id)).toEqual(['prepare', 'finish']);
      expect(log.nodeResults.call).toMatchObject({ status: 'success', output: false });
    }
  );

  it('uses completion times when the child runner returns only the saved log', async () => {
    mockRepo.get.mockResolvedValue(
      makeWorkflow([makeNode('call', 'subWorkflowNode', { subWorkflowId: 'child' })])
    );
    const finish = { ...makeNodeResult('finish', 'end'), completedAt: '2026-01-02T10:00:02Z' };
    const prepare = { ...makeNodeResult('prepare', 'start'), completedAt: '2026-01-02T10:00:01Z' };
    vi.spyOn(service, 'executeWorkflow').mockResolvedValue(
      makeLog({ status: 'completed', nodeResults: { finish, prepare } })
    );
    const log = await WorkflowService.prototype.executeWorkflow.call(service, 'wf-1', 'user1');
    expect(log.nodeResults.call).toMatchObject({ status: 'success', output: 'end' });
  });

  it('executes sub-workflow and returns combined result', async () => {
    const subNodes = [makeNode('sub-n1', 'toolNode', { toolName: 'sub_tool', toolArgs: {} })];
    const subWorkflowDef = {
      id: 'sub-wf',
      name: 'Sub Workflow',
      nodes: subNodes,
      edges: [],
      variables: {},
    };
    const mainNodes = [
      makeNode('sw1', 'subWorkflowNode', { subWorkflowId: 'sub-wf', inputMapping: {} }),
    ];

    // Call sequence: main workflow → subRepo.get(sub-wf) → recursive executeWorkflow get(sub-wf)
    mockRepo.get
      .mockResolvedValueOnce(makeWorkflow(mainNodes))
      .mockResolvedValueOnce(subWorkflowDef)
      .mockResolvedValueOnce(subWorkflowDef);

    // createLog: 1st for main, 2nd for sub-workflow recursion
    mockRepo.createLog
      .mockResolvedValueOnce(makeLog({ id: 'log-main', workflowId: 'wf-1' }))
      .mockResolvedValueOnce(makeLog({ id: 'log-sub', workflowId: 'sub-wf', status: 'running' }));

    mockExecuteNode.mockResolvedValueOnce(makeNodeResult('sub-n1', 'sub result'));

    // getLog: 1st for sub-workflow (with nodeResults so filter callback runs), 2nd for main
    mockRepo.getLog
      .mockResolvedValueOnce(
        makeLog({
          id: 'log-sub',
          workflowId: 'sub-wf',
          status: 'completed',
          nodeResults: { 'sub-n1': makeNodeResult('sub-n1', 'sub result') },
        })
      )
      .mockResolvedValueOnce(makeLog({ id: 'log-main', workflowId: 'wf-1', status: 'completed' }));

    const log = await service.executeWorkflow('wf-1', 'user1');

    expect(log.status).toBe('completed');
    expect(mockExecuteNode).toHaveBeenCalledTimes(1);
  });
});

describe('additional executeWorkflow paths', () => {
  it('merges input parameters under __inputs namespace', async () => {
    const nodes = [makeNode('n1', 'toolNode', { toolName: 'test', toolArgs: {} })];
    mockRepo.get.mockResolvedValue({
      id: 'wf-1',
      name: 'Test',
      nodes,
      edges: [],
      variables: { foo: 'bar' },
    });
    mockExecuteNode.mockResolvedValue(makeNodeResult('n1', 'ok'));
    mockRepo.getLog.mockResolvedValue(makeLog({ status: 'completed' }));

    await service.executeWorkflow('wf-1', 'user1', undefined, { inputs: { param1: 'value1' } });

    // Verify executeNode was called (inputs were merged into workflow.variables.__inputs)
    expect(mockExecuteNode).toHaveBeenCalled();
  });

  it('cancels workflow when aborted during execution', async () => {
    const nodes = [
      makeNode('n1', 'toolNode', { toolName: 'tool1', toolArgs: {} }),
      makeNode('n2', 'toolNode', { toolName: 'tool2', toolArgs: {} }),
    ];
    mockRepo.get.mockResolvedValue(makeWorkflow(nodes, [makeEdge('n1', 'n2')]));
    mockRepo.getLog.mockResolvedValue(makeLog({ status: 'failed' }));

    // Abort after the workflow starts
    mockExecuteNode.mockImplementationOnce(async () => {
      service.cancelExecution('wf-1');
      return makeNodeResult('n1', 'result');
    });

    const result = await service.executeWorkflow('wf-1', 'user1');

    // Should catch the 'Workflow execution cancelled' error → failed log
    expect(result).toBeDefined();
    expect(service.isRunning('wf-1')).toBe(false);
  });

  it('finalizes as cancelled when the cancel lands during the final level', async () => {
    // Single-level workflow: no later level-start check would see the abort.
    const nodes = [makeNode('n1', 'toolNode', { toolName: 'tool1', toolArgs: {} })];
    mockRepo.get.mockResolvedValue(makeWorkflow(nodes));
    mockExecuteNode.mockImplementationOnce(async () => {
      expect(service.cancelExecution('wf-1')).toBe(true);
      return makeNodeResult('n1', 'result');
    });
    const onProgress = vi.fn();

    await service.executeWorkflow('wf-1', 'user1', onProgress);

    expect(mockRepo.updateLog).toHaveBeenCalledWith(
      'log-1',
      expect.objectContaining({ status: 'cancelled', error: 'Workflow execution cancelled' })
    );
    expect(mockRepo.updateLog).not.toHaveBeenCalledWith(
      'log-1',
      expect.objectContaining({ status: 'completed' })
    );
    expect(mockRepo.markRun).not.toHaveBeenCalled();
    expect(onProgress).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'done' }));
  });

  it('resumeFromApproval finalizes as cancelled when cancelled during the final level', async () => {
    const nodes = [
      makeNode('ap1', 'approvalNode', {}),
      makeNode('n1', 'toolNode', { toolName: 'tool1', toolArgs: {} }),
    ];
    mockRepo.get.mockResolvedValue(makeWorkflow(nodes, [makeEdge('ap1', 'n1')]));
    mockRepo.getLog.mockResolvedValue(
      makeLog({
        status: 'awaiting_approval',
        nodeResults: { ap1: { nodeId: 'ap1', status: 'running' } },
      })
    );
    mockExecuteNode.mockImplementationOnce(async () => {
      expect(service.cancelExecution('wf-1')).toBe(true);
      return makeNodeResult('n1', 'result');
    });

    await service.resumeFromApproval('wf-1', 'user1', 'ap1', 'approved', 'log-1');

    expect(mockRepo.updateLog).toHaveBeenCalledWith(
      'log-1',
      expect.objectContaining({ status: 'cancelled' })
    );
    expect(mockRepo.markRun).not.toHaveBeenCalled();
  });

  it('mirrors node output to alias when outputAlias is set', async () => {
    const nodes = [
      makeNode('n1', 'toolNode', { toolName: 'test', toolArgs: {}, outputAlias: 'myOutput' }),
    ];
    mockRepo.get.mockResolvedValue(makeWorkflow(nodes));
    mockExecuteNode.mockResolvedValue(makeNodeResult('n1', { value: 42 }));
    mockRepo.getLog.mockResolvedValue(makeLog({ status: 'completed' }));

    await service.executeWorkflow('wf-1', 'user1');

    // Simply verify it completes without error (alias map is internal)
    expect(mockRepo.updateLog).toHaveBeenCalled();
  });

  it('mirrors error handler output to alias when handler has outputAlias', async () => {
    const nodes = [
      makeNode('n1', 'toolNode', { toolName: 'tool1', toolArgs: {} }),
      makeNode('handler', 'errorHandlerNode', {
        continueOnSuccess: false,
        outputAlias: 'handlerOut',
      }),
    ];
    mockRepo.get.mockResolvedValue(makeWorkflow(nodes, []));
    // n1 fails
    mockExecuteNode.mockResolvedValueOnce({
      nodeId: 'n1',
      status: 'error',
      error: 'tool failed',
      completedAt: new Date().toISOString(),
    });
    mockRepo.getLog.mockResolvedValue(makeLog({ status: 'failed' }));

    const progressEvents: Array<Record<string, unknown>> = [];
    await service.executeWorkflow('wf-1', 'user1', (e) => progressEvents.push(e));

    // Error handler should have been invoked (node_start + node_complete emitted)
    const handlerStart = progressEvents.find(
      (e) => e.type === 'node_start' && e.nodeId === 'handler'
    );
    expect(handlerStart).toBeDefined();
  });

  it('invokes error handler and continues execution when continueOnSuccess=true', async () => {
    const nodes = [
      makeNode('n1', 'toolNode', { toolName: 'tool1', toolArgs: {} }),
      makeNode('handler', 'errorHandlerNode', { continueOnSuccess: true }),
      makeNode('n2', 'toolNode', { toolName: 'tool2', toolArgs: {} }),
    ];
    // n1 → n2, with error handler
    const edges = [makeEdge('n1', 'n2')];
    mockRepo.get.mockResolvedValue(makeWorkflow(nodes, edges));
    // n1 fails
    mockExecuteNode
      .mockResolvedValueOnce({
        nodeId: 'n1',
        status: 'error',
        error: 'failed',
        completedAt: new Date().toISOString(),
      })
      .mockResolvedValueOnce(makeNodeResult('n2', 'recovered'));
    mockRepo.getLog.mockResolvedValue(makeLog({ status: 'completed' }));

    const progressEvents: Array<Record<string, unknown>> = [];
    await service.executeWorkflow('wf-1', 'user1', (e) => progressEvents.push(e));

    // Error handler node_start should be emitted
    const handlerStart = progressEvents.find(
      (e) => e.type === 'node_start' && e.nodeId === 'handler'
    );
    expect(handlerStart).toBeDefined();
    // Error handler node_complete should be emitted
    const handlerComplete = progressEvents.find(
      (e) => e.type === 'node_complete' && e.nodeId === 'handler'
    );
    expect(handlerComplete).toBeDefined();
  });

  it('skips llmNode dryRun without calling executeLlmNode', async () => {
    const nodes = [
      makeNode('llm1', 'llmNode', { provider: 'openai', model: 'gpt-4', userMessage: 'Hello' }),
    ];
    mockRepo.get.mockResolvedValue(makeWorkflow(nodes));
    mockRepo.getLog.mockResolvedValue(makeLog({ status: 'completed' }));

    await service.executeWorkflow('wf-1', 'user1', undefined, { dryRun: true });

    expect(mockExecuteLlmNode).not.toHaveBeenCalled();
  });

  it('executes tool node in dryRun mode without calling executeNode', async () => {
    const nodes = [
      makeNode('n1', 'toolNode', { toolName: 'my_tool', toolArgs: { x: '{{n0.output}}' } }),
    ];
    mockRepo.get.mockResolvedValue(makeWorkflow(nodes));
    mockRepo.getLog.mockResolvedValue(makeLog({ status: 'completed' }));

    await service.executeWorkflow('wf-1', 'user1', undefined, { dryRun: true });

    expect(mockExecuteNode).not.toHaveBeenCalled();
  });
});

// ============================================================================
// Integration-style tests — full execution flow
// ============================================================================

describe('integration: template resolution between nodes', () => {
  it('passes upstream output via {{node_1.output}} to downstream transformer', async () => {
    const nodes = [
      makeNode('node_1', 'toolNode', { toolName: 'greet', toolArgs: {} }),
      makeNode('node_2', 'transformerNode', { expression: 'data.toUpperCase()' }),
    ];
    const edges = [makeEdge('node_1', 'node_2')];

    mockRepo.get.mockResolvedValue(makeWorkflow(nodes, edges));

    // toolNode returns "hello"
    mockExecuteNode.mockResolvedValue(makeNodeResult('node_1', 'hello'));

    // transformerNode: verify it receives the upstream output via nodeOutputs,
    // and returns the transformed result
    mockExecuteTransformerNode.mockImplementation(
      (node: WorkflowNode, nodeOutputs: Record<string, NodeResult>) => {
        // node_1's output should already be in nodeOutputs
        const upstreamOutput = nodeOutputs['node_1']?.output;
        expect(upstreamOutput).toBe('hello');

        // Simulate what the real transformer would do: data.toUpperCase()
        const result =
          typeof upstreamOutput === 'string' ? upstreamOutput.toUpperCase() : upstreamOutput;
        return makeNodeResult(node.id, result);
      }
    );

    mockRepo.getLog.mockResolvedValue(makeLog({ status: 'completed' }));

    const log = await service.executeWorkflow('wf-1', 'user1');

    expect(log.status).toBe('completed');
    expect(mockExecuteNode).toHaveBeenCalledTimes(1);
    expect(mockExecuteTransformerNode).toHaveBeenCalledTimes(1);

    // Verify the transformer was called with nodeOutputs containing node_1's result
    const transformerCall = mockExecuteTransformerNode.mock.calls[0]!;
    const passedNodeOutputs = transformerCall[1] as Record<string, NodeResult>;
    expect(passedNodeOutputs['node_1']).toBeDefined();
    expect(passedNodeOutputs['node_1']!.output).toBe('hello');
  });
});

describe('integration: condition branching', () => {
  function setupConditionWorkflow() {
    const nodes = [
      makeNode('tool1', 'toolNode', { toolName: 'get_value', toolArgs: {} }),
      makeNode('cond1', 'conditionNode', { expression: 'data > 5' }),
      makeNode('true_branch', 'notificationNode', { message: 'Value is high', severity: 'info' }),
      makeNode('false_branch', 'notificationNode', {
        message: 'Value is low',
        severity: 'warn',
      }),
    ];
    const edges = [
      makeEdge('tool1', 'cond1'),
      makeEdge('cond1', 'true_branch', 'true'),
      makeEdge('cond1', 'false_branch', 'false'),
    ];
    return { nodes, edges };
  }

  it('executes true branch when condition is met (value=10)', async () => {
    const { nodes, edges } = setupConditionWorkflow();
    mockRepo.get.mockResolvedValue(makeWorkflow(nodes, edges));

    // toolNode returns 10
    mockExecuteNode.mockResolvedValue(makeNodeResult('tool1', 10));

    // conditionNode: data > 5 evaluates to true
    mockExecuteConditionNode.mockImplementation(
      (node: WorkflowNode, nodeOutputs: Record<string, NodeResult>) => {
        const data = nodeOutputs['tool1']?.output;
        const result = (data as number) > 5;
        return {
          ...makeNodeResult(node.id, result),
          branchTaken: result ? 'true' : 'false',
        };
      }
    );

    // notificationNode for true branch
    mockExecuteNotificationNode.mockResolvedValue(makeNodeResult('true_branch', { sent: true }));

    mockRepo.getLog.mockResolvedValue(makeLog({ status: 'completed' }));

    const progressEvents: Array<Record<string, unknown>> = [];
    const log = await service.executeWorkflow('wf-1', 'user1', (e) => progressEvents.push(e));

    expect(log.status).toBe('completed');

    // True branch should execute
    expect(mockExecuteNotificationNode).toHaveBeenCalledTimes(1);
    const notifCall = mockExecuteNotificationNode.mock.calls[0]![0] as WorkflowNode;
    expect(notifCall.id).toBe('true_branch');

    // False branch should be skipped
    const falseSkipped = progressEvents.find(
      (e) => e.nodeId === 'false_branch' && e.status === 'skipped'
    );
    expect(falseSkipped).toBeDefined();
  });

  it('executes false branch when condition is not met (value=3)', async () => {
    const { nodes, edges } = setupConditionWorkflow();
    mockRepo.get.mockResolvedValue(makeWorkflow(nodes, edges));

    // toolNode returns 3
    mockExecuteNode.mockResolvedValue(makeNodeResult('tool1', 3));

    // conditionNode: data > 5 evaluates to false
    mockExecuteConditionNode.mockImplementation(
      (node: WorkflowNode, nodeOutputs: Record<string, NodeResult>) => {
        const data = nodeOutputs['tool1']?.output;
        const result = (data as number) > 5;
        return {
          ...makeNodeResult(node.id, result),
          branchTaken: result ? 'true' : 'false',
        };
      }
    );

    // notificationNode for false branch
    mockExecuteNotificationNode.mockResolvedValue(makeNodeResult('false_branch', { sent: true }));

    mockRepo.getLog.mockResolvedValue(makeLog({ status: 'completed' }));

    const progressEvents: Array<Record<string, unknown>> = [];
    const log = await service.executeWorkflow('wf-1', 'user1', (e) => progressEvents.push(e));

    expect(log.status).toBe('completed');

    // False branch should execute
    expect(mockExecuteNotificationNode).toHaveBeenCalledTimes(1);
    const notifCall = mockExecuteNotificationNode.mock.calls[0]![0] as WorkflowNode;
    expect(notifCall.id).toBe('false_branch');

    // True branch should be skipped
    const trueSkipped = progressEvents.find(
      (e) => e.nodeId === 'true_branch' && e.status === 'skipped'
    );
    expect(trueSkipped).toBeDefined();
  });
});

describe('integration: forEach with body nodes', () => {
  it('iterates over array and collects transformed results', async () => {
    const nodes = [
      makeNode('node_1', 'toolNode', { toolName: 'get_list', toolArgs: {} }),
      makeNode('fe1', 'forEachNode', { arrayExpression: '{{node_1.output}}' }),
      makeNode('body_tf', 'transformerNode', { expression: 'item * 2' }),
    ];
    const edges = [makeEdge('node_1', 'fe1'), makeEdge('fe1', 'body_tf', 'each')];

    mockRepo.get.mockResolvedValue(makeWorkflow(nodes, edges));

    // toolNode returns [1, 2, 3]
    mockExecuteNode.mockResolvedValue(makeNodeResult('node_1', [1, 2, 3]));

    // forEachNode: mock to return the doubled results
    mockExecuteForEachNode.mockImplementation(
      async ({
        node,
        nodeOutputs,
      }: {
        node: WorkflowNode;
        nodeOutputs: Record<string, NodeResult>;
      }) => {
        // Verify it received the upstream array
        const upstreamOutput = nodeOutputs['node_1']?.output;
        expect(upstreamOutput).toEqual([1, 2, 3]);

        // Simulate forEach iterating and collecting transformer results
        const items = upstreamOutput as number[];
        const results = items.map((item) => item * 2);
        return makeNodeResult(node.id, {
          results,
          count: items.length,
          items,
          completedIterations: items.length,
        });
      }
    );

    mockRepo.getLog.mockResolvedValue(makeLog({ status: 'completed' }));

    const log = await service.executeWorkflow('wf-1', 'user1');

    expect(log.status).toBe('completed');
    expect(mockExecuteForEachNode).toHaveBeenCalledTimes(1);

    // Verify the forEach result contains [2, 4, 6]
    const forEachCall = mockExecuteForEachNode.mock.results[0]!;
    const forEachResult = await forEachCall.value;
    expect(forEachResult.output.results).toEqual([2, 4, 6]);
  });
});

describe('integration: error propagation', () => {
  it('fails toolNode, skips downstream llm and notification nodes', async () => {
    const nodes = [
      makeNode('tool1', 'toolNode', { toolName: 'failing_tool', toolArgs: {} }),
      makeNode('llm1', 'llmNode', {
        provider: 'openai',
        model: 'gpt-4',
        userMessage: 'Process: {{tool1.output}}',
      }),
      makeNode('notif1', 'notificationNode', { message: 'Done!', severity: 'info' }),
    ];
    const edges = [makeEdge('tool1', 'llm1'), makeEdge('llm1', 'notif1')];

    mockRepo.get.mockResolvedValue(makeWorkflow(nodes, edges));

    // toolNode throws error
    mockExecuteNode.mockResolvedValue({
      nodeId: 'tool1',
      status: 'error',
      error: 'Connection refused',
      completedAt: new Date().toISOString(),
    });

    mockRepo.getLog.mockResolvedValue(makeLog({ status: 'failed' }));

    const progressEvents: Array<Record<string, unknown>> = [];
    const log = await service.executeWorkflow('wf-1', 'user1', (e) => progressEvents.push(e));

    expect(log.status).toBe('failed');

    // toolNode should have emitted a node_error event
    const toolError = progressEvents.find((e) => e.type === 'node_error' && e.nodeId === 'tool1');
    expect(toolError).toBeDefined();
    expect(toolError!.error).toBe('Connection refused');

    // llmNode should NOT have been called
    expect(mockExecuteLlmNode).not.toHaveBeenCalled();

    // notificationNode should NOT have been called
    expect(mockExecuteNotificationNode).not.toHaveBeenCalled();

    // The log should have been updated with failed status
    expect(mockRepo.updateLog).toHaveBeenCalledWith(
      'log-1',
      expect.objectContaining({ status: 'failed' })
    );
  });
});

describe('integration: new node types (filter, map, aggregate)', () => {
  it('filterNode filters array by condition', async () => {
    const nodes = [
      makeNode('source', 'toolNode', { toolName: 'get_numbers', toolArgs: {} }),
      makeNode('filter1', 'filterNode', {
        arrayExpression: '{{source.output}}',
        condition: 'item > 3',
      }),
    ];
    const edges = [makeEdge('source', 'filter1')];

    mockRepo.get.mockResolvedValue(makeWorkflow(nodes, edges));

    // Source returns [1, 2, 3, 4, 5]
    mockExecuteNode.mockResolvedValue(makeNodeResult('source', [1, 2, 3, 4, 5]));

    // filterNode: simulate real filter behavior
    mockExecuteFilterNode.mockImplementation(
      (node: WorkflowNode, nodeOutputs: Record<string, NodeResult>) => {
        const arr = nodeOutputs['source']?.output as number[];
        const filtered = arr.filter((item) => item > 3);
        return makeNodeResult(node.id, filtered);
      }
    );

    mockRepo.getLog.mockResolvedValue(makeLog({ status: 'completed' }));

    const log = await service.executeWorkflow('wf-1', 'user1');

    expect(log.status).toBe('completed');
    expect(mockExecuteFilterNode).toHaveBeenCalledTimes(1);

    const filterResult = mockExecuteFilterNode.mock.results[0]!.value as NodeResult;
    expect(filterResult.output).toEqual([4, 5]);
  });

  it('mapNode maps array elements via expression', async () => {
    const nodes = [
      makeNode('source', 'toolNode', { toolName: 'get_objects', toolArgs: {} }),
      makeNode('map1', 'mapNode', {
        arrayExpression: '{{source.output}}',
        expression: 'item.name',
      }),
    ];
    const edges = [makeEdge('source', 'map1')];

    mockRepo.get.mockResolvedValue(makeWorkflow(nodes, edges));

    // Source returns objects
    mockExecuteNode.mockResolvedValue(makeNodeResult('source', [{ name: 'a' }, { name: 'b' }]));

    // mapNode: simulate real map behavior
    mockExecuteMapNode.mockImplementation(
      (node: WorkflowNode, nodeOutputs: Record<string, NodeResult>) => {
        const arr = nodeOutputs['source']?.output as Array<{ name: string }>;
        const mapped = arr.map((item) => item.name);
        return makeNodeResult(node.id, mapped);
      }
    );

    mockRepo.getLog.mockResolvedValue(makeLog({ status: 'completed' }));

    const log = await service.executeWorkflow('wf-1', 'user1');

    expect(log.status).toBe('completed');
    expect(mockExecuteMapNode).toHaveBeenCalledTimes(1);

    const mapResult = mockExecuteMapNode.mock.results[0]!.value as NodeResult;
    expect(mapResult.output).toEqual(['a', 'b']);
  });

  it('aggregateNode sums array elements', async () => {
    const nodes = [
      makeNode('source', 'toolNode', { toolName: 'get_values', toolArgs: {} }),
      makeNode('agg1', 'aggregateNode', {
        arrayExpression: '{{source.output}}',
        operation: 'sum',
      }),
    ];
    const edges = [makeEdge('source', 'agg1')];

    mockRepo.get.mockResolvedValue(makeWorkflow(nodes, edges));

    // Source returns [10, 20, 30]
    mockExecuteNode.mockResolvedValue(makeNodeResult('source', [10, 20, 30]));

    // aggregateNode: simulate real sum behavior
    mockExecuteAggregateNode.mockImplementation(
      (node: WorkflowNode, nodeOutputs: Record<string, NodeResult>) => {
        const arr = nodeOutputs['source']?.output as number[];
        const sum = arr.reduce((acc, item) => acc + item, 0);
        return makeNodeResult(node.id, sum);
      }
    );

    mockRepo.getLog.mockResolvedValue(makeLog({ status: 'completed' }));

    const log = await service.executeWorkflow('wf-1', 'user1');

    expect(log.status).toBe('completed');
    expect(mockExecuteAggregateNode).toHaveBeenCalledTimes(1);

    const aggResult = mockExecuteAggregateNode.mock.results[0]!.value as NodeResult;
    expect(aggResult.output).toBe(60);
  });
});

describe('integration: dataStore persistence across nodes', () => {
  it('set followed by get retrieves the stored value', async () => {
    const nodes = [
      makeNode('ds_set', 'dataStoreNode', {
        operation: 'set',
        key: 'x',
        value: 42,
        namespace: 'test',
      }),
      makeNode('ds_get', 'dataStoreNode', {
        operation: 'get',
        key: 'x',
        namespace: 'test',
      }),
    ];
    const edges = [makeEdge('ds_set', 'ds_get')];

    mockRepo.get.mockResolvedValue(makeWorkflow(nodes, edges));

    // Simulate a shared in-memory store across both calls
    const localStore = new Map<string, unknown>();

    mockExecuteDataStoreNode
      .mockImplementationOnce((node: WorkflowNode) => {
        // SET operation: store value
        localStore.set('x', 42);
        return makeNodeResult(node.id, { previousValue: null });
      })
      .mockImplementationOnce((node: WorkflowNode) => {
        // GET operation: retrieve stored value
        const value = localStore.get('x') ?? null;
        return makeNodeResult(node.id, value);
      });

    mockRepo.getLog.mockResolvedValue(makeLog({ status: 'completed' }));

    const log = await service.executeWorkflow('wf-1', 'user1');

    expect(log.status).toBe('completed');
    expect(mockExecuteDataStoreNode).toHaveBeenCalledTimes(2);

    // Verify call order: set first, get second
    const calls = mockExecuteDataStoreNode.mock.calls;
    expect((calls[0]![0] as WorkflowNode).id).toBe('ds_set');
    expect((calls[1]![0] as WorkflowNode).id).toBe('ds_get');

    // Verify the GET result is the stored value
    const getResult = mockExecuteDataStoreNode.mock.results[1]!.value as NodeResult;
    expect(getResult.output).toBe(42);
  });
});
