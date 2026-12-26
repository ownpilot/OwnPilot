/**
 * Tests for workflow-node-job-handler.ts — the queue's side of workflow nodes and crash recovery.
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
  () =>
    new Map<
      string,
      { status: string; nodeResults: Record<string, unknown>; startedAt?: Date; error?: string }
    >()
);
const mockRunRepo = vi.hoisted(() => ({
  getLog: vi.fn(async (id: string) => {
    await Promise.resolve(); // a DB round-trip yields
    const r = mockRunLogs.get(id);
    return r
      ? {
          id,
          workflowId: 'wf-1',
          status: r.status,
          nodeResults: structuredClone(r.nodeResults),
          startedAt: r.startedAt ?? new Date(),
        }
      : null;
  }),
  persistNodeOutputs: vi.fn(async (id: string, out: Record<string, unknown>) => {
    await Promise.resolve();
    mockRunLogs.get(id)!.nodeResults = structuredClone(out);
  }),
  updateLog: vi.fn(
    async (
      id: string,
      update: { status?: string; nodeResults?: Record<string, unknown>; error?: string }
    ) => {
      await Promise.resolve();
      const r = mockRunLogs.get(id)!;
      if (update.status) r.status = update.status;
      if (update.error) r.error = update.error;
      if (update.nodeResults) r.nodeResults = structuredClone(update.nodeResults);
    }
  ),
  markRun: vi.fn(async () => {}),
  createLog: vi.fn(async () => {
    mockRunLogs.set('run-1', { status: 'running', nodeResults: {} });
    return { id: 'run-1', status: 'running', nodeResults: {}, startedAt: new Date() };
  }),
  getRunOptions: vi.fn(async (): Promise<Record<string, unknown>> => ({})),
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
// Tests
// ---------------------------------------------------------------------------

const { WorkflowService } = await import('./workflow-service.js');
const { WorkflowExecutionLocks } = await import('./execution-locks.js');

async function getHandler() {
  mockStartWorker.mockReset().mockReturnValue(() => {});
  const { registerWorkflowNodeWorker } = await import('./workflow-node-job-handler.js');
  registerWorkflowNodeWorker();
  return (mockStartWorker.mock.calls[0] as unknown as [(job: unknown) => Promise<unknown>])[0];
}

interface RunResult {
  status: string;
  error?: string;
  nodeResults: Record<string, Record<string, unknown>>;
}

/**
 * Runs the real WorkflowService on the queue: each enqueued job goes to the
 * real handler. Fake timers drive the polls and the 10-minute limit.
 */
async function onQueue(
  start: (service: InstanceType<typeof WorkflowService>) => Promise<unknown>
): Promise<RunResult> {
  const handler = await getHandler();
  mockEnqueue.mockReset().mockImplementation((async (
    _name: string,
    payload: Record<string, unknown>
  ) => {
    void handler({
      id: `job-${String(payload.nodeId)}`,
      payload: structuredClone(payload),
    }).catch(() => {});
    return { id: 'job' };
  }) as never);
  const service = new WorkflowService({
    inlineExecution: false,
    jobifiedPollIntervalMs: 500,
    jobifiedMaxWaitMs: 600_000,
  });
  vi.useFakeTimers();
  try {
    let settled = false;
    const run = start(service).finally(() => (settled = true));
    run.catch(() => {});
    for (let i = 0; i < 150 && !settled; i++) await vi.advanceTimersByTimeAsync(5_000);
    return (await run) as RunResult;
  } finally {
    vi.useRealTimers();
  }
}

const recover = () => onQueue((service) => service.resumeInterrupted('run-1', 'user1'));

function runJobified(
  nodes: unknown[],
  edges: unknown[],
  options?: Record<string, unknown>,
  onProgress?: (event: unknown) => void
) {
  mockRunRepo.get.mockResolvedValue({ id: 'wf-1', name: 'wf', nodes, edges, variables: {} });
  return onQueue((service) => service.executeWorkflow('wf-1', 'user1', onProgress, options));
}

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
    },
  });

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

  it.each(['cancelled', 'failed', 'completed'] as const)(
    'drops stale node output when run transitions to %s while job is in-flight',
    async (finalStatus) => {
      const handler = await getHandler();
      mockRunLogs.set('run-1', { status: 'running', nodeResults: {} });

      let enteredResolve!: () => void;
      const entered = new Promise<void>((r) => (enteredResolve = r));
      let releaseTool!: () => void;
      const toolGate = new Promise<void>((r) => (releaseTool = r));

      mockToolExecute.mockImplementationOnce(async () => {
        enteredResolve();
        await toolGate;
        return { content: JSON.stringify('stale'), isError: false };
      });

      const pending = handler(job('a'));
      await entered;
      mockRunLogs.set('run-1', { status: finalStatus, nodeResults: {} });
      releaseTool();

      const result = await pending;
      expect(result).toMatchObject({ nodeId: 'a', status: 'skipped' });
      expect(mockRunRepo.persistNodeOutputs).not.toHaveBeenCalled();
      expect(mockRunLogs.get('run-1')!.nodeResults).toEqual({});
    }
  );
});

describe('resumeInterrupted (crash recovery at startup)', () => {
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
  const jobIds = () =>
    mockEnqueue.mock.calls.map((c) => ((c as unknown[])[1] as { nodeId: string }).nodeId).sort();

  beforeEach(() => {
    mockRunLogs.clear();
    mockEnqueue.mockReset().mockResolvedValue({ id: 'job-1' });
    mockToolExecute.mockClear();
    mockRunRepo.markRun.mockClear();
    mockRunRepo.updateLog.mockClear();
    mockJobsRepo.listByStatus.mockReset().mockResolvedValue([]);
    mockJobsRepo.cancel.mockClear();
  });

  it('cancels only the jobs of the interrupted run', async () => {
    mockRunLogs.set('run-1', { status: 'running', nodeResults: { a: ok('a') } });
    useWorkflow([tool('a'), tool('b')], [edge('a', 'b')]);
    mockJobsRepo.listByStatus.mockResolvedValue([
      { id: 'pre-crash-b', payload: { workflowRunId: 'run-1', nodeId: 'b' } },
      { id: 'other-run', payload: { workflowRunId: 'run-2', nodeId: 'x' } },
    ]);

    const { cancelQueuedNodeJobs } = await import('./workflow-node-job-handler.js');
    await cancelQueuedNodeJobs('run-1');

    expect(mockJobsRepo.listByStatus).toHaveBeenCalledWith(
      'available',
      'workflow_nodes',
      expect.any(Number)
    );
    expect(mockJobsRepo.cancel.mock.calls).toEqual([['pre-crash-b']]);
  });

  it.each([
    ['a dry run', { dryRun: true }, new Date(), 'dry run'],
    ['a nested run, which its outer run starts again', { depth: 1 }, new Date(), 'around it'],
    ['a run from days ago', {}, new Date(Date.now() - 3 * 86_400_000), 'too long ago'],
  ])('fails %s without running anything', async (_name, options, startedAt, reason) => {
    mockRunLogs.set('run-1', { status: 'running', nodeResults: {}, startedAt });
    useWorkflow([tool('a')], []);
    mockRunRepo.getRunOptions.mockResolvedValueOnce(options);

    await recover();

    expect(mockRunLogs.get('run-1')).toMatchObject({ status: 'failed' });
    expect(mockRunLogs.get('run-1')!.error).toContain(reason);
    expect(mockToolExecute).not.toHaveBeenCalled();
    expect(mockEnqueue).not.toHaveBeenCalled();
  });

  it('fails a run that cannot start, instead of trying it at every startup', async () => {
    mockRunLogs.set('run-1', { status: 'running', nodeResults: {} });
    mockRunRepo.get.mockResolvedValue(null);
    await recover();
    expect(mockRunLogs.get('run-1')!.status).toBe('failed');

    mockRunLogs.set('run-1', { status: 'running', nodeResults: {} });
    useWorkflow([tool('a')], []);
    vi.spyOn(WorkflowExecutionLocks.prototype, 'tryAcquire').mockReturnValueOnce(null);
    await recover();
    expect(mockRunLogs.get('run-1')!.error).toContain('already running');
  });

  it('finalizes a run whose every node persisted before the crash', async () => {
    mockRunLogs.set('run-1', { status: 'running', nodeResults: { a: ok('a'), b: ok('b') } });
    useWorkflow([tool('a'), tool('b')], [edge('a', 'b')]);

    await recover();

    expect(mockRunLogs.get('run-1')!.status).toBe('completed');
    expect(mockRunRepo.markRun).toHaveBeenCalledWith('wf-1');
    expect(mockEnqueue).not.toHaveBeenCalled();
  });

  it('marks a failed recovered run failed and skips its downstream', async () => {
    mockRunLogs.set('run-1', {
      status: 'running',
      nodeResults: { a: { nodeId: 'a', status: 'error', error: 'boom' } },
    });
    useWorkflow([tool('a'), tool('b')], [edge('a', 'b')]);

    await recover();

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

    await recover();

    expect(jobIds()).toEqual(['yes']);
    expect(mockRunLogs.get('run-1')!.nodeResults.no).toMatchObject({ status: 'skipped' });
  });
});

describe('workflow runs on the queue', () => {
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

    await recover();

    expect(executed()).toEqual(['a']);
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

    await recover();

    expect(executed()).toEqual(['join']);
  });

  describe('gives a queued node what an inline node gets', () => {
    const code = (id: string, value: string) => ({
      id,
      type: 'transformerNode',
      position: { x: 0, y: 0 },
      data: { label: id, expression: value },
    });
    const flaky = { ...tool('a'), data: { ...tool('a').data, retryCount: 2 } };

    it('retries a failed node as often as it asks', async () => {
      mockToolExecute.mockResolvedValueOnce({ content: 'boom', isError: true });
      const events: Array<{ type: string }> = [];
      const log = await runJobified([flaky], [], undefined, (e) =>
        events.push(e as { type: string })
      );

      expect(log.status).toBe('completed');
      expect(log.nodeResults.a).toMatchObject({ status: 'success', retryAttempts: 1 });
      expect(events.map((e) => e.type)).toEqual([
        'started',
        'node_start',
        'node_retry',
        'node_complete',
        'done',
      ]);
    });

    it('stops a node after its timeout', async () => {
      mockToolExecute.mockImplementationOnce(() => new Promise(() => {}));
      const log = await runJobified(
        [{ ...tool('a'), data: { ...tool('a').data, timeoutMs: 1000 } }],
        []
      );

      expect(log.status).toBe('failed');
      expect(log.nodeResults.a).toMatchObject({ status: 'error' });
    });

    it('stops the retries when the run is cancelled', async () => {
      mockToolExecute.mockResolvedValue({ content: 'boom', isError: true });
      mockRunRepo.get.mockResolvedValue({
        id: 'wf-1',
        name: 'wf',
        nodes: [{ ...flaky, data: { ...flaky.data, retryCount: 5 } }],
        edges: [],
        variables: {},
      });
      const log = await onQueue((service) => {
        setTimeout(() => service.cancelExecution('wf-1'), 1000);
        return service.executeWorkflow('wf-1', 'user1');
      });

      expect(log.status).toBe('cancelled');
      // At 0, 0.1, 0.3 and 0.7 s; the next would be at 1.5 s.
      expect(mockToolExecute).toHaveBeenCalledTimes(4);
    });

    it('has no effects in a dry run, inside a loop neither', async () => {
      const log = await runJobified(
        [
          code('list', '[1, 2]'),
          {
            id: 'loop',
            type: 'forEachNode',
            position: { x: 0, y: 0 },
            data: { label: 'loop', arrayExpression: '{{list.output}}' },
          },
          tool('body'),
          tool('after'),
        ],
        [edge('list', 'loop'), edge('loop', 'body', 'each'), edge('loop', 'after', 'done')],
        { dryRun: true }
      );

      expect(log.status).toBe('completed');
      expect(log.nodeResults.body).toMatchObject({ output: { dryRun: true } });
      expect(log.nodeResults.after).toMatchObject({ output: { dryRun: true } });
      expect(mockToolExecute).not.toHaveBeenCalled();
      expect(mockEnqueue).not.toHaveBeenCalled();
    });

    it('runs a loop body once per item and never outside of the loop', async () => {
      const log = await runJobified(
        [
          code('list', '[1, 2, 3]'),
          {
            id: 'loop',
            type: 'forEachNode',
            position: { x: 0, y: 0 },
            data: { label: 'loop', arrayExpression: '{{list.output}}' },
          },
          tool('body'),
          tool('after'),
        ],
        [edge('list', 'loop'), edge('loop', 'body', 'each'), edge('loop', 'after', 'done')]
      );

      expect(log.status).toBe('completed');
      expect(executed()).toEqual(['after', 'body', 'body', 'body']);
    });

    it('refuses an approval inside a loop', async () => {
      const log = await runJobified(
        [
          code('list', '[1]'),
          {
            id: 'loop',
            type: 'forEachNode',
            position: { x: 0, y: 0 },
            data: { label: 'loop', arrayExpression: '{{list.output}}' },
          },
          { id: 'ok', type: 'approvalNode', position: { x: 0, y: 0 }, data: { label: 'ok' } },
        ],
        [edge('list', 'loop'), edge('loop', 'ok', 'each')]
      );

      expect(log.status).toBe('failed');
      expect(log.nodeResults.ok).toMatchObject({ error: 'An approval cannot wait inside a loop' });
    });

    it('stores the inputs of the run and has them again after a restart', async () => {
      const greet = {
        ...tool('a'),
        data: { ...tool('a').data, toolArgs: { id: '{{inputs.name}}' } },
      };
      await runJobified([greet], [], { inputs: { name: 'Ada' } });
      expect(mockRunRepo.createLog).toHaveBeenLastCalledWith('wf-1', 'wf', {
        variables: { __inputs: { name: 'Ada' } },
      });

      mockRunLogs.set('run-1', { status: 'running', nodeResults: {} });
      mockRunRepo.getRunOptions.mockResolvedValueOnce({ variables: { __inputs: { name: 'Ada' } } });
      mockToolExecute.mockClear();
      await recover();
      expect(executed()).toEqual(['Ada']);
    });
  });
});
