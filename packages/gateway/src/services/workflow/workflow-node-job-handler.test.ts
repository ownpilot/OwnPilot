/**
 * Tests for workflow-node-job-handler.ts — enqueueWorkflowLevel and registerWorkflowWorker.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

// ---------------------------------------------------------------------------
// Mock all dependencies before importing the module under test
// ---------------------------------------------------------------------------

const mockEnqueue = vi.hoisted(() => {
  return vi.fn(async () => ({ id: 'job-1' }));
});

const mockStartWorker = vi.hoisted(() => {
  return vi.fn(() => () => {});
});

const mockRunLogs = vi.hoisted(
  () => new Map<string, { status: string; nodeResults: Record<string, unknown> }>()
);
const mockRunRepo = vi.hoisted(() => ({
  getLog: vi.fn(async (id: string) => {
    await Promise.resolve(); // a DB round-trip yields
    const r = mockRunLogs.get(id);
    return r ? { id, status: r.status, nodeResults: structuredClone(r.nodeResults) } : null;
  }),
  persistNodeOutputs: vi.fn(async (id: string, out: Record<string, unknown>) => {
    await Promise.resolve();
    mockRunLogs.get(id)!.nodeResults = structuredClone(out);
  }),
  updateLog: vi.fn(
    async (id: string, update: { status?: string; nodeResults?: Record<string, unknown> }) => {
      await Promise.resolve();
      const r = mockRunLogs.get(id)!;
      if (update.status) r.status = update.status;
      if (update.nodeResults) r.nodeResults = structuredClone(update.nodeResults);
    }
  ),
  markRun: vi.fn(async () => {}),
  createLog: vi.fn(async () => {
    mockRunLogs.set('run-1', { status: 'running', nodeResults: {} });
    return { id: 'run-1', status: 'running', nodeResults: {}, startedAt: new Date() };
  }),
  getLogForRecovery: vi.fn(async (id: string) => {
    const r = mockRunLogs.get(id);
    return r && r.status === 'running'
      ? { logId: id, workflowId: 'wf-1', nodeResults: structuredClone(r.nodeResults) }
      : null;
  }),
  get: vi.fn(async (): Promise<unknown> => null),
}));
const mockJobsRepo = vi.hoisted(() => ({
  listByStatus: vi.fn(
    async (): Promise<Array<{ id: string; payload: Record<string, unknown> }>> => []
  ),
  cancel: vi.fn(async () => {}),
}));
const mockToolExecute = vi.hoisted(() =>
  vi.fn(async (_name: string, args: { id: string }) => ({
    content: JSON.stringify(args.id),
    isError: false,
  }))
);

vi.mock('../../db/repositories/workflows/index.js', () => ({
  createWorkflowsRepository: vi.fn(() => mockRunRepo),
}));

vi.mock('../../db/repositories/jobs.js', () => ({
  getJobsRepository: vi.fn(() => mockJobsRepo),
}));

vi.mock('@ownpilot/core/services', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getToolService: vi.fn(() => ({
    has: () => true,
    getDefinitions: () => [],
    execute: mockToolExecute,
  })),
}));

vi.mock('../job-queue-service.js', () => ({
  JobQueueService: {
    getInstance: vi.fn(() => ({
      enqueue: mockEnqueue,
      startWorker: mockStartWorker,
    })),
  },
}));

// ---------------------------------------------------------------------------
// Helper
// ---------------------------------------------------------------------------

function makeNode(
  id: string,
  type = 'toolNode'
): import('../../db/repositories/workflows/index.js').WorkflowNode {
  return { id, type, data: {} } as any;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('enqueueWorkflowLevel', () => {
  beforeEach(() => {
    mockEnqueue.mockReset().mockResolvedValue({ id: 'job-1' });
  });

  it('enqueues each node not already in nodeOutputs', async () => {
    const { enqueueWorkflowLevel } = await import('./workflow-node-job-handler.js');

    const nodeMap = new Map<string, any>([
      ['n1', makeNode('n1')],
      ['n2', makeNode('n2')],
    ]);
    const edges: any[] = [];
    const nodeOutputs: Record<string, unknown> = {};

    await enqueueWorkflowLevel(
      'wf-1',
      'log-1',
      'user1',
      ['n1', 'n2'],
      nodeMap,
      edges,
      {},
      nodeOutputs
    );

    expect(mockEnqueue).toHaveBeenCalledTimes(2);
  });

  it('skips nodes already present in nodeOutputs', async () => {
    const { enqueueWorkflowLevel } = await import('./workflow-node-job-handler.js');

    const nodeMap = new Map<string, any>([
      ['n1', makeNode('n1')],
      ['n2', makeNode('n2')],
    ]);
    const edges: any[] = [];
    const nodeOutputs = { n1: { nodeId: 'n1', status: 'success', output: 42 } as any };

    await enqueueWorkflowLevel(
      'wf-1',
      'log-1',
      'user1',
      ['n1', 'n2'],
      nodeMap,
      edges,
      {},
      nodeOutputs
    );

    // n1 is skipped (already executed), only n2 gets enqueued
    expect(mockEnqueue).toHaveBeenCalledTimes(1);
    const payload = mockEnqueue.mock.calls[0]![1] as any;
    expect(payload.nodeId).toBe('n2');
  });

  it('passes correct payload shape to queue.enqueue', async () => {
    const { enqueueWorkflowLevel } = await import('./workflow-node-job-handler.js');

    const node = makeNode('n1');
    const nodeMap = new Map<string, any>([['n1', node]]);
    const edges: any[] = [{ id: 'e1', source: 'n1', target: 'n2' }];
    const nodeOutputs: Record<string, unknown> = {};

    await enqueueWorkflowLevel(
      'wf-1',
      'log-1',
      'user1',
      ['n1'],
      nodeMap,
      edges,
      { var1: 'value1' },
      nodeOutputs
    );

    expect(mockEnqueue).toHaveBeenCalledTimes(1);
    const payload = mockEnqueue.mock.calls[0]![1] as any;
    expect(payload.workflowId).toBe('wf-1');
    expect(payload.nodeId).toBe('n1');
    expect(payload.workflowRunId).toBe('log-1');
    expect(payload.userId).toBe('user1');
    expect(payload.workflowSnapshot.variables).toEqual({ var1: 'value1' });
    expect(payload.orchestrateDownstream).toBe(false);
  });

  it('copies nodeOutputs snapshot per job to avoid concurrent mutations', async () => {
    const { enqueueWorkflowLevel } = await import('./workflow-node-job-handler.js');

    const nodeMap = new Map<string, any>([['n1', makeNode('n1')]]);
    const edges: any[] = [];
    const nodeOutputs: Record<string, unknown> = {};

    await enqueueWorkflowLevel('wf-1', 'log-1', 'user1', ['n1'], nodeMap, edges, {}, nodeOutputs);

    const payload = mockEnqueue.mock.calls[0]![1] as any;
    // Snapshot is a copy, not the original reference
    expect(payload.nodeOutputs).toEqual({});
    expect(payload.nodeOutputs).not.toBe(nodeOutputs);
  });
});

describe('registerWorkflowNodeWorker', () => {
  it('registers a worker with the job queue', async () => {
    mockStartWorker.mockReset().mockReturnValue(() => {});

    const { registerWorkflowNodeWorker } = await import('./workflow-node-job-handler.js');
    const deregister = registerWorkflowNodeWorker();

    expect(mockStartWorker).toHaveBeenCalledTimes(1);
    const call = mockStartWorker.mock.calls[0]!;
    expect(call[1]).toMatchObject({ queue: 'workflow_nodes', concurrency: 4 });
    deregister();
  });
});

describe('executeWorkflowNodeJob (via the registered worker handler)', () => {
  const nodes = ['a', 'b'].map((id) => ({
    id,
    type: 'toolNode',
    position: { x: 0, y: 0 },
    data: { toolName: 't', toolArgs: { id } },
  }));
  const job = (nodeId: string) => ({
    id: `job-${nodeId}`,
    payload: {
      workflowId: 'wf-1',
      nodeId,
      workflowRunId: 'run-1',
      userId: 'user1',
      nodeOutputs: {},
      workflowSnapshot: { nodes, edges: [], variables: {} },
      orchestrateDownstream: false,
    },
  });

  async function getHandler() {
    mockStartWorker.mockReset().mockReturnValue(() => {});
    const { registerWorkflowNodeWorker } = await import('./workflow-node-job-handler.js');
    registerWorkflowNodeWorker();
    return (mockStartWorker.mock.calls[0] as unknown as [(job: unknown) => Promise<unknown>])[0];
  }

  beforeEach(() => {
    mockRunLogs.clear();
    mockToolExecute.mockClear();
    mockRunRepo.persistNodeOutputs.mockClear();
  });

  it('keeps both results when two parallel node jobs of one run finish together', async () => {
    const handler = await getHandler();
    mockRunLogs.set('run-1', { status: 'running', nodeResults: {} });
    // Both jobs execute before either persists: job a's executor waits until
    // job b's executor has also run.
    let releaseA!: () => void;
    const bothExecuted = new Promise<void>((r) => (releaseA = r));
    mockToolExecute.mockImplementation(async (_name: string, args: { id: string }) => {
      if (args.id === 'a') await bothExecuted;
      else releaseA();
      return { content: JSON.stringify(args.id), isError: false };
    });

    await Promise.all([handler(job('a')), handler(job('b'))]);

    expect(Object.keys(mockRunLogs.get('run-1')!.nodeResults).sort()).toEqual(['a', 'b']);
  });

  it.each(['cancelled', 'failed', 'completed'])(
    'skips a queued node job without side effects once its run is %s',
    async (status) => {
      const handler = await getHandler();
      mockRunLogs.set('run-1', { status, nodeResults: {} });

      const result = await handler(job('a'));

      expect(result).toMatchObject({ nodeId: 'a', status: 'skipped' });
      expect(mockToolExecute).not.toHaveBeenCalled();
      expect(mockRunRepo.persistNodeOutputs).not.toHaveBeenCalled();
    }
  );

  it('still runs node jobs while the run is awaiting approval', async () => {
    const handler = await getHandler();
    mockRunLogs.set('run-1', { status: 'awaiting_approval', nodeResults: {} });

    const result = await handler(job('a'));

    expect(result).toMatchObject({ nodeId: 'a', status: 'success' });
    expect(mockToolExecute).toHaveBeenCalledTimes(1);
  });
});

describe('resumeWorkflowFromRecovery (boot crash recovery)', () => {
  const tool = (id: string) => ({
    id,
    type: 'toolNode',
    position: { x: 0, y: 0 },
    data: { toolName: 't', toolArgs: { id } },
  });
  const cond = (id: string, expression: string) => ({
    id,
    type: 'conditionNode',
    position: { x: 0, y: 0 },
    data: { expression, label: id },
  });
  const edge = (source: string, target: string, sourceHandle?: string) => ({
    id: `${source}-${target}`,
    source,
    target,
    ...(sourceHandle ? { sourceHandle } : {}),
  });
  const ok = (nodeId: string, extra: Record<string, unknown> = {}) => ({
    nodeId,
    status: 'success',
    output: nodeId,
    ...extra,
  });
  const branchNodes = [tool('s'), cond('c', 'true'), tool('yes'), tool('no')];
  const branchEdges = [edge('s', 'c'), edge('c', 'yes', 'true'), edge('c', 'no', 'false')];

  function useWorkflow(nodes: unknown[], edges: unknown[]) {
    mockRunRepo.get.mockResolvedValue({ id: 'wf-1', nodes, edges, variables: {} });
  }
  const enqueuedNodeIds = () =>
    mockEnqueue.mock.calls.map((c) => ((c as unknown[])[1] as { nodeId: string }).nodeId).sort();

  async function getHandler() {
    mockStartWorker.mockReset().mockReturnValue(() => {});
    const { registerWorkflowNodeWorker } = await import('./workflow-node-job-handler.js');
    registerWorkflowNodeWorker();
    return (mockStartWorker.mock.calls[0] as unknown as [(job: unknown) => Promise<unknown>])[0];
  }
  const recoveryJob = (nodeId: string, nodes: unknown[], edges: unknown[]) => ({
    id: `job-${nodeId}`,
    payload: {
      workflowId: 'wf-1',
      nodeId,
      workflowRunId: 'run-1',
      userId: 'user1',
      nodeOutputs: structuredClone(mockRunLogs.get('run-1')!.nodeResults),
      workflowSnapshot: { nodes, edges, variables: {} },
      orchestrateDownstream: true,
    },
  });

  beforeEach(() => {
    mockRunLogs.clear();
    mockEnqueue.mockReset().mockResolvedValue({ id: 'job-1' });
    mockToolExecute.mockClear();
    mockRunRepo.markRun.mockClear();
    mockRunRepo.updateLog.mockClear();
    mockJobsRepo.listByStatus.mockReset().mockResolvedValue([]);
    mockJobsRepo.cancel.mockClear();
  });

  it("cancels the run's jobs queued before the crash before re-enqueueing its nodes", async () => {
    mockRunLogs.set('run-1', { status: 'running', nodeResults: { a: ok('a') } });
    useWorkflow([tool('a'), tool('b')], [edge('a', 'b')]);
    mockJobsRepo.listByStatus.mockResolvedValue([
      { id: 'pre-crash-b', payload: { workflowRunId: 'run-1', nodeId: 'b' } },
      { id: 'other-run', payload: { workflowRunId: 'run-2', nodeId: 'x' } },
    ]);
    const { resumeWorkflowFromRecovery } = await import('./workflow-node-job-handler.js');

    await resumeWorkflowFromRecovery('run-1', 'user1');

    expect(mockJobsRepo.listByStatus).toHaveBeenCalledWith(
      'available',
      'workflow_nodes',
      expect.any(Number)
    );
    expect(mockJobsRepo.cancel.mock.calls).toEqual([['pre-crash-b']]);
    expect(enqueuedNodeIds()).toEqual(['b']);
  });

  it('finalizes a run whose every node persisted before the crash', async () => {
    mockRunLogs.set('run-1', { status: 'running', nodeResults: { a: ok('a'), b: ok('b') } });
    useWorkflow([tool('a'), tool('b')], [edge('a', 'b')]);
    const { resumeWorkflowFromRecovery } = await import('./workflow-node-job-handler.js');

    await resumeWorkflowFromRecovery('run-1', 'user1');

    expect(mockRunLogs.get('run-1')!.status).toBe('completed');
    expect(mockRunRepo.markRun).toHaveBeenCalledWith('wf-1');
    expect(mockEnqueue).not.toHaveBeenCalled();
  });

  it('finalizes the recovered run when its last node job persists', async () => {
    const nodes = [tool('a'), tool('b')];
    const edges = [edge('a', 'b')];
    mockRunLogs.set('run-1', { status: 'running', nodeResults: { a: ok('a') } });
    const handler = await getHandler();

    await handler(recoveryJob('b', nodes, edges));

    expect(mockRunLogs.get('run-1')!.status).toBe('completed');
    expect(Object.keys(mockRunLogs.get('run-1')!.nodeResults).sort()).toEqual(['a', 'b']);
    expect(mockRunRepo.markRun).toHaveBeenCalledTimes(1);
    expect(mockEnqueue).not.toHaveBeenCalled();
  });

  it('marks a failed recovered run failed and skips its downstream', async () => {
    mockRunLogs.set('run-1', {
      status: 'running',
      nodeResults: { a: { nodeId: 'a', status: 'error', error: 'boom' } },
    });
    useWorkflow([tool('a'), tool('b')], [edge('a', 'b')]);
    const { resumeWorkflowFromRecovery } = await import('./workflow-node-job-handler.js');

    await resumeWorkflowFromRecovery('run-1', 'user1');

    expect(mockRunLogs.get('run-1')!.status).toBe('failed');
    expect(mockRunLogs.get('run-1')!.nodeResults.b).toMatchObject({ status: 'skipped' });
    expect(mockEnqueue).not.toHaveBeenCalled();
  });

  it('does not enqueue the not-taken branch of a condition persisted before the crash', async () => {
    mockRunLogs.set('run-1', {
      status: 'running',
      nodeResults: { s: ok('s'), c: ok('c', { output: true, branchTaken: 'true' }) },
    });
    useWorkflow(branchNodes, branchEdges);
    const { resumeWorkflowFromRecovery } = await import('./workflow-node-job-handler.js');

    await resumeWorkflowFromRecovery('run-1', 'user1');

    expect(enqueuedNodeIds()).toEqual(['yes']);
    expect(mockRunLogs.get('run-1')!.nodeResults.no).toMatchObject({ status: 'skipped' });
  });

  it('skips the not-taken branch of a condition evaluated by a recovery job', async () => {
    mockRunLogs.set('run-1', { status: 'running', nodeResults: { s: ok('s') } });
    const handler = await getHandler();

    await handler(recoveryJob('c', branchNodes, branchEdges));

    expect(enqueuedNodeIds()).toEqual(['yes']);
    expect(mockRunLogs.get('run-1')!.nodeResults.no).toMatchObject({ status: 'skipped' });
    expect(mockRunLogs.get('run-1')!.status).toBe('running');
  });
});

describe('upstream gate: trigger and not-taken branch predecessors', () => {
  const tool = (id: string) => ({
    id,
    type: 'toolNode',
    position: { x: 0, y: 0 },
    data: { label: id, toolName: 't', toolArgs: { id } },
  });
  const trigger = (id: string) => ({
    id,
    type: 'triggerNode',
    position: { x: 0, y: 0 },
    data: { label: id, triggerType: 'manual' },
  });
  const cond = (id: string, expression: string) => ({
    id,
    type: 'conditionNode',
    position: { x: 0, y: 0 },
    data: { label: id, expression },
  });
  const edge = (source: string, target: string, sourceHandle?: string) => ({
    id: `${source}-${target}`,
    source,
    target,
    ...(sourceHandle ? { sourceHandle } : {}),
  });
  const ok = (nodeId: string, extra: Record<string, unknown> = {}) => ({
    nodeId,
    status: 'success',
    output: nodeId,
    ...extra,
  });
  const branchJoinNodes = [tool('s'), cond('c', 'true'), tool('yes'), tool('no'), tool('join')];
  const branchJoinEdges = [
    edge('s', 'c'),
    edge('c', 'yes', 'true'),
    edge('c', 'no', 'false'),
    edge('yes', 'join'),
    edge('no', 'join'),
  ];

  async function getHandler() {
    mockStartWorker.mockReset().mockReturnValue(() => {});
    const { registerWorkflowNodeWorker } = await import('./workflow-node-job-handler.js');
    registerWorkflowNodeWorker();
    return (mockStartWorker.mock.calls[0] as unknown as [(job: unknown) => Promise<unknown>])[0];
  }

  /**
   * Run the workflow through the real WorkflowService on the jobified path:
   * each enqueued node job goes to the real handler (3 attempts, like
   * JobQueueService). Fake timers drive the level poll and its 10-min timeout.
   */
  async function runJobified(nodes: unknown[], edges: unknown[]) {
    mockRunRepo.get.mockResolvedValue({ id: 'wf-1', name: 'wf', nodes, edges, variables: {} });
    const handler = await getHandler();
    mockEnqueue.mockReset().mockImplementation((async (
      _name: string,
      payload: Record<string, unknown>
    ) => {
      const job = { id: `job-${String(payload.nodeId)}`, payload: structuredClone(payload) };
      void (async () => {
        for (let attempt = 0; attempt < 3; attempt++) {
          try {
            await handler(job);
            return;
          } catch {
            // retried, then dead-lettered (no result reaches the log)
          }
        }
      })();
      return { id: job.id };
    }) as never);
    const { WorkflowService } = await import('./workflow-service.js');
    const service = new WorkflowService({
      inlineExecution: false,
      jobifiedPollIntervalMs: 500,
      jobifiedMaxWaitMs: 600_000,
    });
    vi.useFakeTimers();
    try {
      let log: { status: string; nodeResults: Record<string, { status: string }> } | undefined;
      const run = service.executeWorkflow('wf-1', 'user1').then((l) => (log = l as never));
      for (let i = 0; i < 150 && !log; i++) await vi.advanceTimersByTimeAsync(5_000);
      await run;
      return log!;
    } finally {
      vi.useRealTimers();
    }
  }
  const executed = () => mockToolExecute.mock.calls.map((c) => (c[1] as { id: string }).id).sort();

  beforeEach(() => {
    mockRunLogs.clear();
    mockEnqueue.mockReset().mockResolvedValue({ id: 'job-1' });
    mockToolExecute.mockReset().mockImplementation(async (_name: string, args: { id: string }) => ({
      content: JSON.stringify(args.id),
      isError: false,
    }));
    mockJobsRepo.listByStatus.mockReset().mockResolvedValue([]);
  });

  it('runs a node fed directly by the trigger node on the jobified path', async () => {
    const log = await runJobified(
      [trigger('t'), tool('a'), tool('b')],
      [edge('t', 'a'), edge('a', 'b')]
    );

    expect(log.status).toBe('completed');
    expect(executed()).toEqual(['a', 'b']);
  });

  it('runs the join after a not-taken condition branch on the jobified path', async () => {
    const log = await runJobified(branchJoinNodes, branchJoinEdges);

    expect(log.status).toBe('completed');
    expect(executed()).toEqual(['join', 's', 'yes']);
    expect(log.nodeResults.no).toMatchObject({ status: 'skipped' });
  });

  it('still refuses a node job whose predecessor failed', async () => {
    const handler = await getHandler();
    mockRunLogs.set('run-1', { status: 'running', nodeResults: {} });

    await expect(
      handler({
        id: 'job-b',
        payload: {
          workflowId: 'wf-1',
          nodeId: 'b',
          workflowRunId: 'run-1',
          userId: 'user1',
          nodeOutputs: { a: { nodeId: 'a', status: 'error', error: 'boom' } },
          workflowSnapshot: {
            nodes: [trigger('t'), tool('a'), tool('b')],
            edges: [edge('a', 'b'), edge('t', 'b')],
            variables: {},
          },
          orchestrateDownstream: false,
        },
      })
    ).rejects.toThrow('Upstream node a has not completed');
    expect(mockToolExecute).not.toHaveBeenCalled();
  });

  it('runs the downstream of a failed node recovered by a continueOnSuccess error handler', async () => {
    // Regression: the in-process executor runs it (handler recovers); the
    // jobified gate refused it and the level timed out after 10 minutes.
    const handlerNode = (continueOnSuccess: boolean) => ({
      id: 'h',
      type: 'errorHandlerNode',
      position: { x: 0, y: 0 },
      data: { label: 'h', continueOnSuccess },
    });
    mockToolExecute.mockImplementation(async (_name: string, args: { id: string }) =>
      args.id === 'a'
        ? { content: 'boom', isError: true }
        : { content: JSON.stringify(args.id), isError: false }
    );

    const recovered = await runJobified(
      [trigger('t'), tool('a'), tool('b'), handlerNode(true)],
      [edge('t', 'a'), edge('a', 'b')]
    );
    expect(executed()).toEqual(['a', 'b']);
    expect(recovered.nodeResults.b).toMatchObject({ status: 'success' });

    mockToolExecute.mockClear();
    const notRecovered = await runJobified(
      [trigger('t'), tool('a'), tool('b'), handlerNode(false)],
      [edge('t', 'a'), edge('a', 'b')]
    );
    expect(executed()).toEqual(['a']);
    expect(notRecovered.nodeResults.b).toMatchObject({ status: 'skipped' });
  });

  it('recovery resumes a node fed by the trigger node', async () => {
    mockRunLogs.set('run-1', { status: 'running', nodeResults: {} });
    mockRunRepo.get.mockResolvedValue({
      id: 'wf-1',
      nodes: [trigger('t'), tool('a')],
      edges: [edge('t', 'a')],
      variables: {},
    });
    const { resumeWorkflowFromRecovery } = await import('./workflow-node-job-handler.js');

    await resumeWorkflowFromRecovery('run-1', 'user1');

    expect(mockEnqueue.mock.calls.map((c) => (c as unknown[])[1])).toMatchObject([{ nodeId: 'a' }]);
  });

  it('recovery enqueues the join after a not-taken branch once the live side persisted', async () => {
    mockRunLogs.set('run-1', {
      status: 'running',
      nodeResults: {
        s: ok('s'),
        c: ok('c', { output: true, branchTaken: 'true' }),
        yes: ok('yes'),
      },
    });
    mockRunRepo.get.mockResolvedValue({
      id: 'wf-1',
      nodes: branchJoinNodes,
      edges: branchJoinEdges,
      variables: {},
    });
    const { resumeWorkflowFromRecovery } = await import('./workflow-node-job-handler.js');

    await resumeWorkflowFromRecovery('run-1', 'user1');

    expect(mockEnqueue.mock.calls.map((c) => (c as unknown[])[1])).toMatchObject([
      { nodeId: 'join' },
    ]);
  });
});
