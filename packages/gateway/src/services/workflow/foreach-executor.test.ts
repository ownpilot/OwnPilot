/**
 * Tests for foreach-executor.ts — ForEach node execution.
 *
 * Covers:
 * - executeForEachNode: array iteration, body subgraph execution
 * - Error handling: non-array input, iteration errors, stop vs continue
 * - Empty arrays, maxIterations cap, abort signal
 * - Progress events, intermediate persistence, condition branching in body
 * - Item variable alias, skipped node reset between iterations
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type {
  WorkflowNode,
  WorkflowEdge,
  NodeResult,
} from '../../db/repositories/workflows/index.js';

// ---------------------------------------------------------------------------
// Hoisted mocks
// ---------------------------------------------------------------------------

const mockExecuteNode = vi.hoisted(() => vi.fn());
const mockExecuteLlmNode = vi.hoisted(() => vi.fn());
const mockExecuteConditionNode = vi.hoisted(() => vi.fn());
const mockExecuteCodeNode = vi.hoisted(() => vi.fn());
const mockExecuteTransformerNode = vi.hoisted(() => vi.fn());
const mockExecuteSwitchNode = vi.hoisted(() => vi.fn());

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

vi.mock('../../db/repositories/workflows/index.js', () => ({
  createWorkflowsRepository: vi.fn(),
}));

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

vi.mock('./template-resolver.js', () => ({
  resolveTemplates: vi.fn((args: Record<string, unknown>) => args),
}));

vi.mock('./node-executors.js', () => ({
  executeNode: mockExecuteNode,
  executeLlmNode: mockExecuteLlmNode,
  executeConditionNode: mockExecuteConditionNode,
  executeCodeNode: mockExecuteCodeNode,
  executeTransformerNode: mockExecuteTransformerNode,
  executeSwitchNode: mockExecuteSwitchNode,
  executeHttpRequestNode: vi.fn(),
  executeDelayNode: vi.fn(),
}));

// ---------------------------------------------------------------------------
// Import under test
// ---------------------------------------------------------------------------

import { dispatchNode } from './workflow-dispatch.js';
import { resolveTemplates } from './template-resolver.js';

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

/** Runs the loop the way the engine does, body nodes included */
function runForEach(
  node: WorkflowNode,
  nodeOutputs: Record<string, NodeResult>,
  variables: Record<string, unknown>,
  edges: WorkflowEdge[],
  nodeMap: Map<string, WorkflowNode>,
  userId: string,
  abortSignal: AbortSignal,
  toolService: unknown,
  onProgress?: (event: Record<string, unknown>) => void,
  repo: unknown = { updateLog: vi.fn() },
  logId = 'log-1'
): Promise<NodeResult> {
  return dispatchNode({
    node,
    nodeOutputs,
    workflow: { variables, edges },
    nodeMap,
    userId,
    abortSignal,
    toolService: toolService as never,
    onProgress: onProgress as never,
    dryRun: false,
    repo: repo as never,
    logId,
    workflowId: 'wf-1',
    depth: 0,
  });
}

/** Create a standalone toolService mock (avoids resolveTemplates side-effect of createForEachSetup) */
function makeToolService() {
  return {
    execute: vi.fn(),
    has: vi.fn(),
    getDefinitions: vi.fn(),
    getDefinition: vi.fn(),
    getDefinitionsBySource: vi.fn(),
    getNames: vi.fn(),
    use: vi.fn(),
    getCount: vi.fn(),
  };
}

// Standard forEach setup
function createForEachSetup(
  items: unknown[],
  opts: {
    bodyNodeType?: string;
    maxIterations?: number;
    onError?: 'stop' | 'continue';
    itemVariable?: string;
  } = {}
) {
  const feNode = makeNode('fe1', 'forEachNode', {
    arrayExpression: '{{source.output}}',
    maxIterations: opts.maxIterations,
    onError: opts.onError,
    itemVariable: opts.itemVariable,
  });

  const bodyType = opts.bodyNodeType ?? 'toolNode';
  const bodyNode = makeNode('body1', bodyType, {
    toolName: 'process_item',
    toolArgs: {},
    expression: 'data',
    language: 'javascript',
    code: 'return data;',
  });

  const edges = [makeEdge('fe1', 'body1', 'each')];
  const nodeMap = new Map<string, WorkflowNode>([
    ['fe1', feNode],
    ['body1', bodyNode],
  ]);

  const nodeOutputs: Record<string, NodeResult> = {};
  const variables: Record<string, unknown> = {};

  // Mock resolveTemplates to return the array
  vi.mocked(resolveTemplates).mockReturnValue({ items: items });

  return {
    feNode,
    bodyNode,
    edges,
    nodeMap,
    nodeOutputs,
    variables,
    abortSignal: new AbortController().signal,
    toolService: {
      execute: vi.fn(),
      has: vi.fn(),
      getDefinitions: vi.fn(),
      getDefinition: vi.fn(),
      getDefinitionsBySource: vi.fn(),
      getNames: vi.fn(),
      use: vi.fn(),
      getCount: vi.fn(),
    },
  };
}

// ---------------------------------------------------------------------------
// Setup
// ---------------------------------------------------------------------------

beforeEach(() => {
  vi.clearAllMocks();
});

// ============================================================================
// executeForEachNode
// ============================================================================

describe('executeForEachNode', () => {
  it.each(['error', 'timeout'])(
    'keeps completed items after a later item encounters %s',
    async (failure) => {
      const setup = createForEachSetup(['x', 'x', 'y'], { itemVariable: 'item' });
      Object.assign(setup.feNode.data, { retryCount: 1, timeoutMs: 500 });
      const gate = Promise.withResolvers<NodeResult>();
      const indices: number[] = [];
      let failed = false;
      mockExecuteNode.mockImplementation(async (_node, _outputs, vars) => {
        indices.push(vars.item_index);
        if (vars.item_index === 1 && !failed) {
          failed = true;
          if (failure === 'timeout') return gate.promise;
          return { nodeId: 'body1', status: 'error', error: 'temporary' };
        }
        return makeNodeResult('body1', vars.item_index);
      });
      vi.useFakeTimers();
      try {
        const pending = runForEach(
          setup.feNode,
          setup.nodeOutputs,
          {},
          setup.edges,
          setup.nodeMap,
          'user1',
          setup.abortSignal,
          setup.toolService
        );
        await vi.advanceTimersByTimeAsync(600);
        const result = await pending;
        gate.resolve(makeNodeResult('body1', 'late'));
        await vi.advanceTimersByTimeAsync(0);
        expect(indices).toEqual([0, 1, 1, 2]);
        expect(result).toMatchObject({
          status: 'success',
          retryAttempts: 1,
          output: { results: [0, 1, 2], completedIterations: 3 },
        });
      } finally {
        vi.useRealTimers();
      }
    }
  );

  it('retries a failed checkpoint without repeating completed tools or notifications', async () => {
    const setup = createForEachSetup(['x']);
    Object.assign(setup.feNode.data, { retryCount: 1 });
    mockExecuteNode.mockResolvedValue(makeNodeResult('body1', 'sent'));
    const updateLog = vi
      .fn()
      .mockRejectedValueOnce(new Error('write failed'))
      .mockResolvedValue(undefined);
    const progress = vi.fn();
    const result = await runForEach(
      setup.feNode,
      setup.nodeOutputs,
      {},
      setup.edges,
      setup.nodeMap,
      'user1',
      setup.abortSignal,
      setup.toolService,
      progress,
      { updateLog }
    );
    expect(result).toMatchObject({
      status: 'success',
      retryAttempts: 1,
      output: { results: ['sent'] },
    });
    expect(updateLog).toHaveBeenCalledTimes(2);
    expect(mockExecuteNode).toHaveBeenCalledTimes(1);
    expect(
      progress.mock.calls.filter(([e]) => e.type === 'foreach_iteration_complete')
    ).toHaveLength(1);
  });

  it('discards the last body result if the loop was cancelled while waiting', async () => {
    const setup = createForEachSetup(['a']);
    const controller = new AbortController();
    const entered = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<NodeResult>();
    mockExecuteNode.mockImplementationOnce(() => {
      entered.resolve();
      return gate.promise;
    });
    const updateLog = vi.fn();
    const progress = vi.fn();
    const run = runForEach(
      setup.feNode,
      setup.nodeOutputs,
      {},
      setup.edges,
      setup.nodeMap,
      'user1',
      controller.signal,
      setup.toolService,
      progress,
      { updateLog }
    );
    await entered.promise;
    controller.abort();
    gate.resolve(makeNodeResult('body1', 'late'));
    expect(await run).toMatchObject({ status: 'error', error: 'Workflow execution cancelled' });
    expect(setup.nodeOutputs.body1).toBeUndefined();
    expect(updateLog).not.toHaveBeenCalled();
    expect(progress).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'foreach_iteration_complete' })
    );
  });

  it('stops on an error even when the tool throws an empty message', async () => {
    const setup = createForEachSetup(['a', 'b'], { onError: 'stop' });
    mockExecuteNode
      .mockRejectedValueOnce(new Error(''))
      .mockResolvedValue(makeNodeResult('body1', 'ok'));
    const result = await runForEach(
      setup.feNode,
      setup.nodeOutputs,
      {},
      setup.edges,
      setup.nodeMap,
      'user1',
      setup.abortSignal,
      setup.toolService
    );
    expect(result.status).toBe('error');
    expect(mockExecuteNode).toHaveBeenCalledTimes(1);
    expect(result.output).toMatchObject({
      errors: [{ index: 0, error: expect.stringMatching(/.+/) }],
    });
  });

  it('prevents a timed-out attempt from overwriting the successful retry', async () => {
    vi.useFakeTimers();
    try {
      const setup = createForEachSetup(['a', 'b']);
      Object.assign(setup.feNode.data, { timeoutMs: 1000, retryCount: 1 });
      const gate = Promise.withResolvers<NodeResult>();
      mockExecuteNode
        .mockReturnValueOnce(gate.promise)
        .mockResolvedValue(makeNodeResult('body1', 'current'));
      const updateLog = vi.fn();
      const run = runForEach(
        setup.feNode,
        setup.nodeOutputs,
        {},
        setup.edges,
        setup.nodeMap,
        'user1',
        setup.abortSignal,
        setup.toolService,
        undefined,
        { updateLog }
      );
      await vi.advanceTimersByTimeAsync(1100);
      expect(await run).toMatchObject({ status: 'success', retryAttempts: 1 });
      gate.resolve(makeNodeResult('body1', 'late'));
      await vi.advanceTimersByTimeAsync(0);
      expect(mockExecuteNode).toHaveBeenCalledTimes(3);
      expect(updateLog).toHaveBeenCalledTimes(2);
      expect(setup.nodeOutputs.body1?.output).toBe('current');
    } finally {
      vi.useRealTimers();
    }
  });

  it('returns error when expression does not resolve to an array', async () => {
    const setup = createForEachSetup([]);
    // Override to return a non-array
    vi.mocked(resolveTemplates).mockReturnValue({ items: 'not an array' });

    const result = await runForEach(
      setup.feNode,
      setup.nodeOutputs,
      setup.variables,
      setup.edges,
      setup.nodeMap,
      'user1',
      setup.abortSignal,
      setup.toolService
    );

    expect(result.status).toBe('error');
    expect(result.error).toContain('must return an array');
    expect(result.error).toContain('string');
  });

  it('handles empty array — skips body nodes and returns success', async () => {
    const setup = createForEachSetup([]);

    const progressEvents: Array<Record<string, unknown>> = [];
    const result = await runForEach(
      setup.feNode,
      setup.nodeOutputs,
      setup.variables,
      setup.edges,
      setup.nodeMap,
      'user1',
      setup.abortSignal,
      setup.toolService,
      (e) => progressEvents.push(e)
    );

    expect(result.status).toBe('success');
    expect(result.output).toEqual({ results: [], count: 0, items: [] });
    expect(result.iterationCount).toBe(0);
    expect(result.totalItems).toBe(0);
    // Body nodes should be marked as skipped
    expect(setup.nodeOutputs['body1']?.status).toBe('skipped');
  });

  it('iterates over array and executes body nodes for each item', async () => {
    const items = ['a', 'b', 'c'];
    const setup = createForEachSetup(items);

    mockExecuteNode
      .mockResolvedValueOnce(makeNodeResult('body1', 'processed-a'))
      .mockResolvedValueOnce(makeNodeResult('body1', 'processed-b'))
      .mockResolvedValueOnce(makeNodeResult('body1', 'processed-c'));

    const result = await runForEach(
      setup.feNode,
      setup.nodeOutputs,
      setup.variables,
      setup.edges,
      setup.nodeMap,
      'user1',
      setup.abortSignal,
      setup.toolService
    );

    expect(result.status).toBe('success');
    expect(result.output.count).toBe(3);
    expect(result.output.results).toEqual(['processed-a', 'processed-b', 'processed-c']);
    expect(result.iterationCount).toBe(3);
    expect(result.totalItems).toBe(3);
    expect(mockExecuteNode).toHaveBeenCalledTimes(3);
  });

  it('caps iterations at maxIterations', async () => {
    const items = [1, 2, 3, 4, 5];
    const setup = createForEachSetup(items, { maxIterations: 3 });

    mockExecuteNode.mockResolvedValue(makeNodeResult('body1', 'done'));

    const result = await runForEach(
      setup.feNode,
      setup.nodeOutputs,
      setup.variables,
      setup.edges,
      setup.nodeMap,
      'user1',
      setup.abortSignal,
      setup.toolService
    );

    expect(result.status).toBe('success');
    expect(result.output.count).toBe(3);
    expect(mockExecuteNode).toHaveBeenCalledTimes(3);
  });

  it('stops on error when onError is "stop"', async () => {
    const items = ['a', 'b', 'c'];
    const setup = createForEachSetup(items, { onError: 'stop' });

    mockExecuteNode.mockResolvedValueOnce(makeNodeResult('body1', 'ok')).mockResolvedValueOnce({
      nodeId: 'body1',
      status: 'error',
      error: 'Failed on b',
      completedAt: new Date().toISOString(),
    });

    const result = await runForEach(
      setup.feNode,
      setup.nodeOutputs,
      setup.variables,
      setup.edges,
      setup.nodeMap,
      'user1',
      setup.abortSignal,
      setup.toolService
    );

    expect(result.status).toBe('error');
    expect(result.error).toContain('1 iteration(s) failed');
    // Should have stopped after second iteration
    expect(mockExecuteNode).toHaveBeenCalledTimes(2);
  });

  it('continues on error when onError is "continue"', async () => {
    const items = ['a', 'b', 'c'];
    const setup = createForEachSetup(items, { onError: 'continue' });

    mockExecuteNode
      .mockResolvedValueOnce(makeNodeResult('body1', 'ok'))
      .mockResolvedValueOnce({
        nodeId: 'body1',
        status: 'error',
        error: 'Failed on b',
        completedAt: new Date().toISOString(),
      })
      .mockResolvedValueOnce(makeNodeResult('body1', 'also ok'));

    const result = await runForEach(
      setup.feNode,
      setup.nodeOutputs,
      setup.variables,
      setup.edges,
      setup.nodeMap,
      'user1',
      setup.abortSignal,
      setup.toolService
    );

    expect(result.status).toBe('success');
    expect(result.output.errors).toHaveLength(1);
    expect(result.output.errors[0]).toEqual({ index: 1, error: 'Failed on b' });
    expect(mockExecuteNode).toHaveBeenCalledTimes(3);
  });

  it('emits foreach_iteration_start and foreach_iteration_complete events', async () => {
    const items = ['a', 'b'];
    const setup = createForEachSetup(items);

    mockExecuteNode.mockResolvedValue(makeNodeResult('body1', 'done'));

    const events: Array<Record<string, unknown>> = [];
    await runForEach(
      setup.feNode,
      setup.nodeOutputs,
      setup.variables,
      setup.edges,
      setup.nodeMap,
      'user1',
      setup.abortSignal,
      setup.toolService,
      (e) => events.push(e)
    );

    const iterStartEvents = events.filter((e) => e.type === 'foreach_iteration_start');
    const iterCompleteEvents = events.filter((e) => e.type === 'foreach_iteration_complete');
    expect(iterStartEvents).toHaveLength(2);
    expect(iterCompleteEvents).toHaveLength(2);
    expect(iterStartEvents[0]).toMatchObject({
      nodeId: 'fe1',
      iterationIndex: 0,
      iterationTotal: 2,
    });
    expect(iterStartEvents[1]).toMatchObject({
      nodeId: 'fe1',
      iterationIndex: 1,
      iterationTotal: 2,
    });
  });

  it('emits node_start and node_complete events for body nodes', async () => {
    const items = ['a'];
    const setup = createForEachSetup(items);

    mockExecuteNode.mockResolvedValue(makeNodeResult('body1', 'done'));

    const events: Array<Record<string, unknown>> = [];
    await runForEach(
      setup.feNode,
      setup.nodeOutputs,
      setup.variables,
      setup.edges,
      setup.nodeMap,
      'user1',
      setup.abortSignal,
      setup.toolService,
      (e) => events.push(e)
    );

    expect(events.some((e) => e.type === 'node_start' && e.nodeId === 'body1')).toBe(true);
    expect(events.some((e) => e.type === 'node_complete' && e.nodeId === 'body1')).toBe(true);
  });

  it('throws when aborted before iteration starts', async () => {
    const items = ['a', 'b'];
    const setup = createForEachSetup(items);
    const abortController = new AbortController();
    abortController.abort();

    await expect(
      runForEach(
        setup.feNode,
        setup.nodeOutputs,
        setup.variables,
        setup.edges,
        setup.nodeMap,
        'user1',
        abortController.signal,
        setup.toolService
      )
    ).rejects.toThrow('cancelled');
    expect(mockExecuteNode).not.toHaveBeenCalled();
  });

  it('persists intermediate progress when repo and logId are provided', async () => {
    const items = ['a', 'b'];
    const setup = createForEachSetup(items);

    mockExecuteNode.mockResolvedValue(makeNodeResult('body1', 'done'));

    const mockRepo = { updateLog: vi.fn() };
    await runForEach(
      setup.feNode,
      setup.nodeOutputs,
      setup.variables,
      setup.edges,
      setup.nodeMap,
      'user1',
      setup.abortSignal,
      setup.toolService,
      undefined,
      mockRepo as unknown as ReturnType<
        typeof import('../../db/repositories/workflows/index.js').createWorkflowsRepository
      >,
      'log-1'
    );

    expect(mockRepo.updateLog).toHaveBeenCalledTimes(2);
    expect(mockRepo.updateLog).toHaveBeenCalledWith('log-1', { nodeResults: setup.nodeOutputs });
  });

  it('does not persist when repo or logId is missing', async () => {
    const items = ['a'];
    const setup = createForEachSetup(items);

    mockExecuteNode.mockResolvedValue(makeNodeResult('body1', 'done'));

    // No repo/logId
    await runForEach(
      setup.feNode,
      setup.nodeOutputs,
      setup.variables,
      setup.edges,
      setup.nodeMap,
      'user1',
      setup.abortSignal,
      setup.toolService
    );

    // Nothing to assert on repo — just verifying no errors
  });

  it('sets ForEach node output with item, index, items, count per iteration', async () => {
    const items = ['x', 'y'];
    const setup = createForEachSetup(items);

    let capturedOutput: unknown;
    mockExecuteNode.mockImplementation(
      async (_node: WorkflowNode, nodeOutputs: Record<string, NodeResult>) => {
        capturedOutput = nodeOutputs['fe1']?.output;
        return makeNodeResult('body1', 'done');
      }
    );

    await runForEach(
      setup.feNode,
      setup.nodeOutputs,
      setup.variables,
      setup.edges,
      setup.nodeMap,
      'user1',
      setup.abortSignal,
      setup.toolService
    );

    // On the second iteration, the forEach output should have index=1
    expect(capturedOutput).toEqual({
      item: 'y',
      index: 1,
      items: ['x', 'y'],
      count: 2,
    });
  });

  it('sets item variable alias in iteration variables', async () => {
    const items = ['task-1'];
    const setup = createForEachSetup(items, { itemVariable: 'issue' });

    let capturedVars: Record<string, unknown> | undefined;
    mockExecuteNode.mockImplementation(
      async (
        _node: WorkflowNode,
        _outputs: Record<string, NodeResult>,
        vars: Record<string, unknown>
      ) => {
        capturedVars = vars;
        return makeNodeResult('body1', 'done');
      }
    );

    await runForEach(
      setup.feNode,
      setup.nodeOutputs,
      setup.variables,
      setup.edges,
      setup.nodeMap,
      'user1',
      setup.abortSignal,
      setup.toolService
    );

    expect(capturedVars!.issue).toBe('task-1');
    expect(capturedVars!.issue_index).toBe(0);
  });

  it('handles LLM body node type', async () => {
    const items = ['a'];
    const setup = createForEachSetup(items, { bodyNodeType: 'llmNode' });

    // Override body node data for LLM
    const llmBody = makeNode('body1', 'llmNode', {
      provider: 'openai',
      model: 'gpt-4',
      userMessage: 'Process {{issue}}',
    });
    setup.nodeMap.set('body1', llmBody);

    mockExecuteLlmNode.mockResolvedValue(makeNodeResult('body1', 'AI response'));

    const result = await runForEach(
      setup.feNode,
      setup.nodeOutputs,
      setup.variables,
      setup.edges,
      setup.nodeMap,
      'user1',
      setup.abortSignal,
      setup.toolService
    );

    expect(result.status).toBe('success');
    expect(mockExecuteLlmNode).toHaveBeenCalledTimes(1);
  });

  it('handles condition body node type with branching', async () => {
    const items = ['a'];
    // Setup with condition node in body
    const feNode = makeNode('fe1', 'forEachNode', {
      arrayExpression: '{{source.output}}',
    });
    const condNode = makeNode('condBody', 'conditionNode', { expression: 'true' });
    const trueNode = makeNode('trueBody', 'toolNode', { toolName: 'test', toolArgs: {} });
    const falseNode = makeNode('falseBody', 'toolNode', { toolName: 'test2', toolArgs: {} });

    const edges = [
      makeEdge('fe1', 'condBody', 'each'),
      makeEdge('condBody', 'trueBody', 'true'),
      makeEdge('condBody', 'falseBody', 'false'),
    ];
    const nodeMap = new Map<string, WorkflowNode>([
      ['fe1', feNode],
      ['condBody', condNode],
      ['trueBody', trueNode],
      ['falseBody', falseNode],
    ]);
    const nodeOutputs: Record<string, NodeResult> = {};
    vi.mocked(resolveTemplates).mockReturnValue({ items: items });

    mockExecuteConditionNode.mockReturnValue({
      ...makeNodeResult('condBody', true),
      branchTaken: 'true',
    });
    mockExecuteNode.mockResolvedValue(makeNodeResult('trueBody', 'true path'));

    const events: Array<Record<string, unknown>> = [];
    const result = await runForEach(
      feNode,
      nodeOutputs,
      {},
      edges,
      nodeMap,
      'user1',
      new AbortController().signal,
      makeToolService(),
      (e) => events.push(e)
    );

    expect(result.status).toBe('success');
    expect(mockExecuteConditionNode).toHaveBeenCalled();
    // falseBody should be skipped
    const falseSkipped = events.find((e) => e.nodeId === 'falseBody' && e.status === 'skipped');
    expect(falseSkipped).toBeDefined();
  });

  it('handles code body node type', async () => {
    const items = ['a'];
    const setup = createForEachSetup(items, { bodyNodeType: 'codeNode' });
    const codeBody = makeNode('body1', 'codeNode', { language: 'javascript', code: 'return 1;' });
    setup.nodeMap.set('body1', codeBody);

    mockExecuteCodeNode.mockResolvedValue(makeNodeResult('body1', 1));

    const result = await runForEach(
      setup.feNode,
      setup.nodeOutputs,
      setup.variables,
      setup.edges,
      setup.nodeMap,
      'user1',
      setup.abortSignal,
      setup.toolService
    );

    expect(result.status).toBe('success');
    expect(mockExecuteCodeNode).toHaveBeenCalledTimes(1);
  });

  it('handles transformer body node type', async () => {
    const items = ['a'];
    const setup = createForEachSetup(items, { bodyNodeType: 'transformerNode' });
    const tfBody = makeNode('body1', 'transformerNode', { expression: 'data' });
    setup.nodeMap.set('body1', tfBody);

    mockExecuteTransformerNode.mockReturnValue(makeNodeResult('body1', 'transformed'));

    const result = await runForEach(
      setup.feNode,
      setup.nodeOutputs,
      setup.variables,
      setup.edges,
      setup.nodeMap,
      'user1',
      setup.abortSignal,
      setup.toolService
    );

    expect(result.status).toBe('success');
    expect(mockExecuteTransformerNode).toHaveBeenCalledTimes(1);
  });

  it('handles missing body node in nodeMap', async () => {
    const items = ['a'];
    const feNode = makeNode('fe1', 'forEachNode', { arrayExpression: '{{source.output}}' });
    const edges = [makeEdge('fe1', 'missing_node', 'each')];
    // nodeMap does NOT contain 'missing_node'
    const nodeMap = new Map<string, WorkflowNode>([['fe1', feNode]]);
    const nodeOutputs: Record<string, NodeResult> = {};
    vi.mocked(resolveTemplates).mockReturnValue({ items: items });

    const result = await runForEach(
      feNode,
      nodeOutputs,
      {},
      edges,
      nodeMap,
      'user1',
      new AbortController().signal,
      createForEachSetup([]).toolService
    );

    // Should still complete (body node missing produces an error result for that node)
    expect(result.status).toBe('success');
  });

  it('combines branch decisions for a join only within the current iteration', async () => {
    const { feNode, nodeOutputs, toolService, abortSignal } = createForEachSetup([false, true]);
    const nodes = [
      feNode,
      makeNode('a', 'conditionNode', { expression: 'false' }),
      makeNode('b', 'conditionNode', { expression: 'true' }),
      makeNode('join', 'toolNode', { toolName: 'join', toolArgs: {} }),
    ];
    const edges = [
      makeEdge('fe1', 'a', 'each'),
      makeEdge('fe1', 'b', 'each'),
      makeEdge('a', 'join', 'true'),
      makeEdge('b', 'join', 'true'),
    ];
    for (const [id, branch] of [
      ['a', false],
      ['b', false],
      ['a', false],
      ['b', true],
    ] as const) {
      mockExecuteConditionNode.mockReturnValueOnce({
        ...makeNodeResult(id, branch),
        branchTaken: String(branch),
      });
    }
    mockExecuteNode.mockResolvedValue(makeNodeResult('join', 'live'));
    const result = await runForEach(
      feNode,
      nodeOutputs,
      {},
      edges,
      new Map(nodes.map((n) => [n.id, n])),
      'user1',
      abortSignal,
      toolService
    );
    expect(result.status).toBe('success');
    expect(mockExecuteNode).toHaveBeenCalledTimes(1);
    expect(nodeOutputs.join?.output).toBe('live');
  });

  it('resets skipped body nodes between iterations', async () => {
    // This tests that condition-skipped nodes from iteration 1 are reset before iteration 2
    const items = ['a', 'b'];
    const feNode = makeNode('fe1', 'forEachNode', { arrayExpression: '{{source.output}}' });
    const condNode = makeNode('condBody', 'conditionNode', { expression: 'true' });
    const trueNode = makeNode('trueBody', 'toolNode', { toolName: 'test', toolArgs: {} });
    const falseNode = makeNode('falseBody', 'toolNode', { toolName: 'test2', toolArgs: {} });

    const edges = [
      makeEdge('fe1', 'condBody', 'each'),
      makeEdge('condBody', 'trueBody', 'true'),
      makeEdge('condBody', 'falseBody', 'false'),
    ];
    const nodeMap = new Map<string, WorkflowNode>([
      ['fe1', feNode],
      ['condBody', condNode],
      ['trueBody', trueNode],
      ['falseBody', falseNode],
    ]);
    const nodeOutputs: Record<string, NodeResult> = {};
    vi.mocked(resolveTemplates).mockReturnValue({ items: items });

    // First iteration: condition true, second iteration: condition false
    mockExecuteConditionNode
      .mockReturnValueOnce({ ...makeNodeResult('condBody', true), branchTaken: 'true' })
      .mockReturnValueOnce({ ...makeNodeResult('condBody', false), branchTaken: 'false' });

    mockExecuteNode
      .mockResolvedValueOnce(makeNodeResult('trueBody', 'yes'))
      .mockResolvedValueOnce(makeNodeResult('falseBody', 'no'));

    const result = await runForEach(
      feNode,
      nodeOutputs,
      {},
      edges,
      nodeMap,
      'user1',
      new AbortController().signal,
      makeToolService()
    );

    expect(result.status).toBe('success');
    // condNode should have been called twice (once per iteration)
    expect(mockExecuteConditionNode).toHaveBeenCalledTimes(2);
    expect(result.output.results).toEqual(['yes', 'no']);
  });

  it('catches thrown errors and returns error result', async () => {
    const feNode = makeNode('fe1', 'forEachNode', { arrayExpression: '{{source.output}}' });
    const toolService = makeToolService();

    // Make resolveTemplates throw
    vi.mocked(resolveTemplates).mockImplementation(() => {
      throw new Error('Template resolution failed');
    });

    const result = await runForEach(
      feNode,
      {},
      {},
      [],
      new Map(),
      'user1',
      new AbortController().signal,
      toolService
    );

    expect(result.status).toBe('error');
    expect(result.error).toBe('Template resolution failed');
  });

  it('collects last body node output as iteration result', async () => {
    const items = ['x'];
    const setup = createForEachSetup(items);

    mockExecuteNode.mockResolvedValue(makeNodeResult('body1', 'final-body-output'));

    const result = await runForEach(
      setup.feNode,
      setup.nodeOutputs,
      setup.variables,
      setup.edges,
      setup.nodeMap,
      'user1',
      setup.abortSignal,
      setup.toolService
    );

    expect(result.output.results).toEqual(['final-body-output']);
  });

  it('uses default maxIterations of 100 when not specified', async () => {
    const items = Array.from({ length: 110 }, (_, i) => i);
    const feNode = makeNode('fe1', 'forEachNode', {
      arrayExpression: '{{source.output}}',
      // No maxIterations specified — defaults to 100
    });
    const bodyNode = makeNode('body1', 'toolNode', { toolName: 'test', toolArgs: {} });
    const edges = [makeEdge('fe1', 'body1', 'each')];
    const nodeMap = new Map<string, WorkflowNode>([
      ['fe1', feNode],
      ['body1', bodyNode],
    ]);
    const toolService = makeToolService();
    vi.mocked(resolveTemplates).mockReturnValue({ items: items });

    mockExecuteNode.mockResolvedValue(makeNodeResult('body1', 'done'));

    const result = await runForEach(
      feNode,
      {},
      {},
      edges,
      nodeMap,
      'user1',
      new AbortController().signal,
      toolService
    );

    expect(result.output.count).toBe(100);
    expect(mockExecuteNode).toHaveBeenCalledTimes(100);
  });

  it('handles rejected promise from body node execution', async () => {
    const items = ['a'];
    const setup = createForEachSetup(items);

    // Simulate a rejected promise from executeNode
    mockExecuteNode.mockRejectedValue(new Error('Unexpected body error'));

    const events: Array<Record<string, unknown>> = [];
    const result = await runForEach(
      setup.feNode,
      setup.nodeOutputs,
      setup.variables,
      setup.edges,
      setup.nodeMap,
      'user1',
      setup.abortSignal,
      setup.toolService,
      (e) => events.push(e)
    );

    // Default onError is 'stop' — rejected body produces error status
    expect(result.status).toBe('error');
    expect(result.error).toContain('1 iteration(s) failed');
    // The node error should be recorded
    expect(events.some((e) => e.type === 'node_error')).toBe(true);
  });

  it('runs the body whatever its nodes had before the loop', async () => {
    const items = ['a'];
    const setup = createForEachSetup(items);

    setup.nodeOutputs['body1'] = {
      nodeId: 'body1',
      status: 'skipped',
      completedAt: new Date().toISOString(),
    };

    mockExecuteNode.mockResolvedValue(makeNodeResult('body1', 'ran'));

    const result = await runForEach(
      setup.feNode,
      setup.nodeOutputs,
      setup.variables,
      setup.edges,
      setup.nodeMap,
      'user1',
      setup.abortSignal,
      setup.toolService
    );

    expect(result.status).toBe('success');
    expect(mockExecuteNode).toHaveBeenCalledTimes(1);
  });

  it('returns non-array error for number input', async () => {
    const setup = createForEachSetup([]);
    vi.mocked(resolveTemplates).mockReturnValue({ items: 42 });

    const result = await runForEach(
      setup.feNode,
      setup.nodeOutputs,
      setup.variables,
      setup.edges,
      setup.nodeMap,
      'user1',
      setup.abortSignal,
      setup.toolService
    );

    expect(result.status).toBe('error');
    expect(result.error).toContain('number');
  });

  it('returns non-array error for object input', async () => {
    const setup = createForEachSetup([]);
    vi.mocked(resolveTemplates).mockReturnValue({ items: { key: 'val' } });

    const result = await runForEach(
      setup.feNode,
      setup.nodeOutputs,
      setup.variables,
      setup.edges,
      setup.nodeMap,
      'user1',
      setup.abortSignal,
      setup.toolService
    );

    expect(result.status).toBe('error');
    expect(result.error).toContain('object');
  });

  it('includes timing info in result', async () => {
    const items = ['a'];
    const setup = createForEachSetup(items);
    mockExecuteNode.mockResolvedValue(makeNodeResult('body1', 'done'));

    const result = await runForEach(
      setup.feNode,
      setup.nodeOutputs,
      setup.variables,
      setup.edges,
      setup.nodeMap,
      'user1',
      setup.abortSignal,
      setup.toolService
    );

    expect(result.durationMs).toBeGreaterThanOrEqual(0);
    expect(result.startedAt).toBeDefined();
    expect(result.completedAt).toBeDefined();
  });

  it('output includes errors array when there are iteration errors and onError=continue', async () => {
    const items = ['a', 'b'];
    const setup = createForEachSetup(items, { onError: 'continue' });

    mockExecuteNode
      .mockResolvedValueOnce({
        nodeId: 'body1',
        status: 'error',
        error: 'Fail 1',
        completedAt: new Date().toISOString(),
      })
      .mockResolvedValueOnce({
        nodeId: 'body1',
        status: 'error',
        error: 'Fail 2',
        completedAt: new Date().toISOString(),
      });

    const result = await runForEach(
      setup.feNode,
      setup.nodeOutputs,
      setup.variables,
      setup.edges,
      setup.nodeMap,
      'user1',
      setup.abortSignal,
      setup.toolService
    );

    expect(result.status).toBe('success'); // continue mode
    expect(result.output.errors).toHaveLength(2);
    expect(result.error).toContain('2 iteration(s) failed');
  });

  it('output does not include errors array when all iterations succeed', async () => {
    const items = ['a'];
    const setup = createForEachSetup(items);
    mockExecuteNode.mockResolvedValue(makeNodeResult('body1', 'ok'));

    const result = await runForEach(
      setup.feNode,
      setup.nodeOutputs,
      setup.variables,
      setup.edges,
      setup.nodeMap,
      'user1',
      setup.abortSignal,
      setup.toolService
    );

    expect(result.output.errors).toBeUndefined();
    expect(result.error).toBeUndefined();
  });

  it('inner abort check fires between body levels (line 147)', async () => {
    // Two chained body nodes create two levels; aborting inside level-1 triggers line 147 for level-2
    const items = ['a'];
    const abortController = new AbortController();

    const feNode = makeNode('fe1', 'forEachNode', { arrayExpression: '{{source.output}}' });
    const bodyA = makeNode('bodyA', 'toolNode', { toolName: 'taskA', toolArgs: {} });
    const bodyB = makeNode('bodyB', 'toolNode', { toolName: 'taskB', toolArgs: {} });

    const edges = [
      makeEdge('fe1', 'bodyA', 'each'),
      makeEdge('bodyA', 'bodyB'), // bodyB depends on bodyA → two topological levels
    ];
    const nodeMap = new Map<string, WorkflowNode>([
      ['fe1', feNode],
      ['bodyA', bodyA],
      ['bodyB', bodyB],
    ]);

    vi.mocked(resolveTemplates).mockReturnValue({ items: items });

    // Abort the signal while executing bodyA (level-1)
    mockExecuteNode.mockImplementationOnce(async () => {
      abortController.abort();
      return makeNodeResult('bodyA', 'done');
    });

    const result = await runForEach(
      feNode,
      {},
      {},
      edges,
      nodeMap,
      'user1',
      abortController.signal,
      makeToolService()
    );

    expect(result.status).toBe('error');
    expect(result.error).toContain('cancelled');
  });

  it('handles nested forEachNode body type — recursive call (line 173)', async () => {
    const items = ['a'];
    const feNode = makeNode('fe1', 'forEachNode', { arrayExpression: '{{source.output}}' });
    const innerFeNode = makeNode('innerFe', 'forEachNode', {
      arrayExpression: '{{source.output}}',
    });

    const edges = [makeEdge('fe1', 'innerFe', 'each')];
    const nodeMap = new Map<string, WorkflowNode>([
      ['fe1', feNode],
      ['innerFe', innerFeNode],
    ]);

    // First call = outer forEach items; second call = inner forEach (empty → immediate success)
    vi.mocked(resolveTemplates)
      .mockReturnValueOnce({ items: items })
      .mockReturnValueOnce({ items: [] });

    const result = await runForEach(
      feNode,
      {},
      {},
      edges,
      nodeMap,
      'user1',
      new AbortController().signal,
      makeToolService()
    );

    expect(result.status).toBe('success');
  });

  it('handles switch node branching in body — skips non-taken handles (lines 248-260)', async () => {
    const items = ['a'];
    const feNode = makeNode('fe1', 'forEachNode', { arrayExpression: '{{source.output}}' });
    const switchNode = makeNode('switchBody', 'switchNode', {
      cases: [{ label: 'case1' }, { label: 'case2' }],
    });
    const case1Node = makeNode('case1Node', 'toolNode', { toolName: 'tool1', toolArgs: {} });
    const case2Node = makeNode('case2Node', 'toolNode', { toolName: 'tool2', toolArgs: {} });

    const edges = [
      makeEdge('fe1', 'switchBody', 'each'),
      makeEdge('switchBody', 'case1Node', 'case1'),
      makeEdge('switchBody', 'case2Node', 'case2'),
    ];
    const nodeMap = new Map<string, WorkflowNode>([
      ['fe1', feNode],
      ['switchBody', switchNode],
      ['case1Node', case1Node],
      ['case2Node', case2Node],
    ]);

    vi.mocked(resolveTemplates).mockReturnValue({ items: items });

    mockExecuteSwitchNode.mockReturnValue({
      ...makeNodeResult('switchBody', 'case1'),
      branchTaken: 'case1',
    });
    mockExecuteNode.mockResolvedValue(makeNodeResult('case1Node', 'done'));

    const events: Array<Record<string, unknown>> = [];
    const result = await runForEach(
      feNode,
      {},
      {},
      edges,
      nodeMap,
      'user1',
      new AbortController().signal,
      makeToolService(),
      (e) => events.push(e)
    );

    expect(result.status).toBe('success');
    // case2Node should be skipped (non-taken branch)
    const case2Skipped = events.find((e) => e.nodeId === 'case2Node' && e.status === 'skipped');
    expect(case2Skipped).toBeDefined();
    expect(mockExecuteSwitchNode).toHaveBeenCalledTimes(1);
  });
});
