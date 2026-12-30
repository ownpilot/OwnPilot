/**
 * Tests for workflow-node-job-handler.ts — the queue's side of workflow nodes and crash recovery.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { liveRuns } from './workflow-context.js';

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

  it.each([1, 2])('drops a cancelled live run during worker log read %i', async (read) => {
    const handler = await getHandler();
    const controller = new AbortController();
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const snapshot = {
      id: 'run-1',
      workflowId: 'wf-1',
      status: 'running',
      nodeResults: {},
      startedAt: new Date(),
    };
    if (read === 2) mockRunRepo.getLog.mockResolvedValueOnce(snapshot);
    mockRunRepo.getLog.mockImplementationOnce(async () => {
      entered.resolve();
      await release.promise;
      return snapshot;
    });
    mockRunLogs.set('run-1', snapshot);
    liveRuns.set('run-1', { abortSignal: controller.signal });
    const pending = handler(job('a'));
    await entered.promise;
    controller.abort();
    liveRuns.delete('run-1');
    release.resolve();
    expect(await pending).toMatchObject({ status: 'skipped' });
    expect(mockToolExecute).toHaveBeenCalledTimes(read - 1);
    expect(mockRunRepo.persistNodeOutputs).not.toHaveBeenCalled();
  });

  it.each(['overlapping', 'after persistence'])(
    'executes a redelivered job only once (%s)',
    async (timing) => {
      const handler = await getHandler();
      mockRunLogs.set('run-1', { status: 'running', nodeResults: {} });
      const entered = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      mockToolExecute.mockImplementationOnce(async () => {
        entered.resolve();
        await release.promise;
        return { content: '"original"', isError: false };
      });
      const first = handler(job('a'));
      await entered.promise;
      if (timing === 'after persistence') {
        release.resolve();
        await first;
      }
      const duplicate = handler({ ...job('a'), id: 'redelivery' });
      release.resolve();
      await Promise.all([first, duplicate]);
      expect(mockToolExecute).toHaveBeenCalledTimes(1);
      expect(mockRunRepo.persistNodeOutputs).toHaveBeenCalledTimes(1);
      expect(mockRunLogs.get('run-1')!.nodeResults.a).toMatchObject({ output: 'original' });
    }
  );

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

  it('restores a queued result alias before resolving downstream tool arguments', async () => {
    mockRunLogs.set('run-1', { status: 'running', nodeResults: { a: ok('a') } });
    const source = tool('a');
    const target = tool('b');
    useWorkflow(
      [
        { ...source, data: { ...source.data, outputAlias: 'saved' } },
        { ...target, data: { ...target.data, toolArgs: { id: '{{saved.output}}' } } },
      ],
      [edge('a', 'b')]
    );
    await recover();
    expect(jobIds()).toEqual(['b']);
    expect(mockToolExecute.mock.calls[0]![1]).toEqual({ id: 'a' });
  });

  it('rebuilds the error handler output if only the failed job was saved', async () => {
    mockRunLogs.set('run-1', {
      status: 'running',
      nodeResults: { a: { nodeId: 'a', status: 'error', error: 'boom' } },
    });
    const target = tool('b');
    useWorkflow(
      [
        tool('a'),
        { ...target, data: { ...target.data, toolArgs: { id: '{{failure.failedNodeId}}' } } },
        {
          id: 'h',
          type: 'errorHandlerNode',
          position: { x: 0, y: 0 },
          data: { label: 'handler', continueOnSuccess: true, outputAlias: 'failure' },
        },
      ],
      [edge('a', 'b')]
    );
    await recover();
    expect(jobIds()).toEqual(['b']);
    expect(mockToolExecute.mock.calls[0]![1]).toEqual({ id: 'a' });
    expect(mockRunLogs.get('run-1')!.nodeResults.h).toMatchObject({
      status: 'success',
      output: { error: 'boom', handled: true },
    });
  });

  it('updates an earlier handler result when the next failure was persisted before restart', async () => {
    const previous = ok('h', { output: { handled: true, failedNodeId: 'a', error: 'first' } });
    mockRunLogs.set('run-1', {
      status: 'running',
      nodeResults: {
        a: { nodeId: 'a', status: 'error', error: 'first' },
        b: { nodeId: 'b', status: 'error', error: 'second' },
        h: previous,
        failure: previous,
      },
    });
    const target = tool('c');
    useWorkflow(
      [
        tool('a'),
        tool('b'),
        { ...target, data: { ...target.data, toolArgs: { id: '{{failure.failedNodeId}}' } } },
        {
          id: 'h',
          type: 'errorHandlerNode',
          position: { x: 0, y: 0 },
          data: { label: 'handler', continueOnSuccess: true, outputAlias: 'failure' },
        },
      ],
      [edge('a', 'b'), edge('b', 'c')]
    );
    await recover();
    expect(jobIds()).toEqual(['c']);
    expect(mockToolExecute.mock.calls[0]![1]).toEqual({ id: 'b' });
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

describe('queued level polling', () => {
  it.each(['reading', 'sleeping', 'deadline'] as const)(
    'releases the run without waiting for another result when %s',
    async (phase) => {
      vi.useFakeTimers();
      const release = Promise.withResolvers<void>();
      const service = new WorkflowService({
        inlineExecution: false,
        jobifiedPollIntervalMs: 500,
        jobifiedMaxWaitMs: phase === 'deadline' ? 5 : 5000,
      });
      mockEnqueue.mockReset().mockResolvedValue({ id: 'job' });
      mockRunRepo.get.mockResolvedValue({
        id: 'wf-1',
        name: 'wf',
        nodes: [{ id: 'a', type: 'toolNode', data: { toolName: 't', toolArgs: {} } }],
        edges: [],
        variables: {},
      });
      const entered = Promise.withResolvers<void>();
      mockRunRepo.getLog.mockImplementationOnce(async () => {
        entered.resolve();
        if (phase === 'reading') await release.promise;
        return null;
      });
      const pending = service.executeWorkflow('wf-1', 'user1');
      try {
        await entered.promise;
        await vi.advanceTimersByTimeAsync(0);
        if (phase !== 'deadline') service.cancelExecution('wf-1');
        await vi.advanceTimersByTimeAsync(phase === 'deadline' ? 5 : 0);
        expect(service.isRunning('wf-1')).toBe(false);
        const log = await pending;
        expect(log.status).toBe(phase === 'deadline' ? 'failed' : 'cancelled');
        expect(mockRunLogs.get('run-1')?.error).toContain(
          phase === 'deadline' ? 'timed out after 5ms' : 'cancelled'
        );
        expect(vi.getTimerCount()).toBe(0);
      } finally {
        release.resolve();
        await vi.advanceTimersByTimeAsync(6000);
        await pending;
        vi.useRealTimers();
      }
    }
  );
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

  it('skips the join and its descendants when separate conditions rule out every input', async () => {
    const log = await runJobified(
      [
        cond('a', 'false'),
        cond('b', 'false'),
        tool('left'),
        tool('right'),
        tool('join'),
        tool('tail'),
      ],
      [
        edge('a', 'left', 'true'),
        edge('b', 'right', 'true'),
        edge('left', 'join'),
        edge('right', 'join'),
        edge('join', 'tail'),
      ]
    );
    expect(log.status).toBe('completed');
    expect(executed()).toEqual([]);
    expect(log.nodeResults.join?.status).toBe('skipped');
    expect(log.nodeResults.tail?.status).toBe('skipped');
  });

  it('collects only active condition handles alongside other live merge inputs', async () => {
    const merge = {
      id: 'm',
      type: 'mergeNode',
      position: { x: 0, y: 0 },
      data: { label: 'm', mode: 'waitAll' },
    };
    const log = await runJobified(
      [cond('off', 'false'), cond('on', 'false'), tool('other'), merge],
      [edge('off', 'm', 'true'), edge('on', 'm', 'false'), edge('other', 'm')]
    );
    expect(log.status).toBe('completed');
    expect(log.nodeResults.m?.output).toEqual({
      mode: 'waitAll',
      results: { on: false, other: 'other' },
      count: 2,
    });
  });

  it('does not select an untaken switch default as the first completed merge input', async () => {
    const choice = {
      id: 'choice',
      type: 'switchNode',
      position: { x: 0, y: 0 },
      data: { label: 'choice', expression: '"blue"', cases: [{ value: 'blue', label: 'match' }] },
    };
    const merge = {
      id: 'm',
      type: 'mergeNode',
      position: { x: 0, y: 0 },
      data: { label: 'm', mode: 'firstCompleted' },
    };
    const log = await runJobified(
      [choice, tool('selected'), merge],
      [edge('choice', 'm', 'default'), edge('choice', 'selected', 'match'), edge('selected', 'm')]
    );
    expect(log.nodeResults.choice?.branchTaken).toBe('match');
    expect(log.nodeResults.m?.output).toEqual({
      mode: 'firstCompleted',
      results: { selected: 'selected' },
      selectedNode: 'selected',
      count: 1,
    });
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

    it.each([
      ['older result', 'old', ok('old', { completedAt: '2026-03-01T10:00:01Z' })],
      ['skipped step', 'skip', { nodeId: 'skip', status: 'skipped' }],
      ['untaken handle', 'off', ok('off', { branchTaken: 'false', output: false })],
      ['unrelated result', 'other', ok('other')],
    ] as const)(
      'uses the live upstream value after recovery despite a later map entry (%s)',
      async (_label, id, result) => {
        mockRunLogs.set('run-1', {
          status: 'running',
          nodeResults: {
            fresh: ok('fresh', { completedAt: '2026-03-01T10:00:02Z', output: { value: 42 } }),
            [id]: result,
          },
        });
        const inputs = (target: string) => [
          edge('fresh', target),
          ...(id === 'other' ? [] : [edge(id, target, id === 'off' ? 'true' : undefined)]),
        ];
        mockRunRepo.get.mockResolvedValue({
          id: 'wf-1',
          nodes: [
            tool('fresh'),
            id === 'off' ? cond(id, 'false') : tool(id),
            code('read', 'data.value'),
            cond('check', 'data.value === 42'),
          ],
          edges: [...inputs('read'), ...inputs('check')],
          variables: {},
        });
        await recover();
        const outputs = mockRunLogs.get('run-1')!.nodeResults;
        expect(outputs.read).toMatchObject({ status: 'success', output: 42 });
        expect(outputs.check).toMatchObject({ branchTaken: 'true' });
      }
    );

    it('keeps named results available without supplying them as trigger data', async () => {
      mockRunLogs.set('run-1', { status: 'running', nodeResults: { other: ok('other') } });
      mockRunRepo.get.mockResolvedValue({
        id: 'wf-1',
        nodes: [trigger('t'), tool('other'), code('read', '[typeof data, other]')],
        edges: [edge('t', 'read')],
        variables: {},
      });
      await recover();
      expect(mockRunLogs.get('run-1')!.nodeResults.read).toMatchObject({
        status: 'success',
        output: ['undefined', 'other'],
      });
    });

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

    it.each(['inner', 'after'])(
      'retains nested work when the outer loop retries at %s',
      async (failure) => {
        const loop = (id: string, arrayExpression: string, itemVariable: string) => ({
          id,
          type: 'forEachNode',
          position: { x: 0, y: 0 },
          data: { label: id, arrayExpression, itemVariable, retryCount: id === 'outer' ? 1 : 0 },
        });
        const step = tool('step');
        const after = tool('after');
        let failed = false;
        mockToolExecute.mockImplementation(async (_name, args) => {
          if (!failed && args.id === (failure === 'inner' ? 'item-b' : 'after-item-b')) {
            failed = true;
            return { content: 'temporary', isError: true };
          }
          return { content: JSON.stringify(args.id), isError: false };
        });
        const log = await runJobified(
          [
            code('list', '[["a","b"],["c"]]'),
            loop('outer', '{{list.output}}', 'group'),
            loop('inner', '{{group}}', 'entry'),
            {
              ...step,
              data: { ...step.data, outputAlias: 'saved', toolArgs: { id: 'item-{{entry}}' } },
            },
            { ...after, data: { ...after.data, toolArgs: { id: 'after-{{saved}}' } } },
          ],
          [
            edge('list', 'outer'),
            edge('outer', 'inner', 'each'),
            edge('inner', 'step', 'each'),
            edge('inner', 'after', 'done'),
          ]
        );
        expect(log.status).toBe('completed');
        expect(log.nodeResults.outer?.output).toMatchObject({
          results: ['after-item-b', 'after-item-c'],
        });
        expect(mockToolExecute.mock.calls.map(([, args]) => args.id)).toEqual([
          'item-a',
          'item-b',
          failure === 'inner' ? 'item-b' : 'after-item-b',
          'after-item-b',
          'item-c',
          'after-item-c',
        ]);
      }
    );

    it('passes collected results through both nested done edges and scopes item indices', async () => {
      const step = tool('step');
      const log = await runJobified(
        [
          code('list', '[[1, 2], [], [3]]'),
          {
            id: 'outer',
            type: 'forEachNode',
            position: { x: 0, y: 0 },
            data: { label: 'outer', arrayExpression: '{{list.output}}', itemVariable: 'group' },
          },
          {
            id: 'inner',
            type: 'forEachNode',
            position: { x: 0, y: 0 },
            data: { label: 'inner', arrayExpression: '{{group}}', itemVariable: 'entry' },
          },
          {
            ...step,
            data: {
              ...step.data,
              toolArgs: { id: '{{group_index}}:{{entry_index}}:{{entry}}' },
            },
          },
          code('afterInner', 'data.results'),
          code('afterOuter', 'data.results'),
        ],
        [
          edge('list', 'outer'),
          edge('outer', 'inner', 'each'),
          edge('inner', 'step', 'each'),
          edge('inner', 'afterInner', 'done'),
          edge('outer', 'afterOuter', 'done'),
        ]
      );
      expect(executed()).toEqual(['0:0:1', '0:1:2', '2:0:3']);
      expect(log.nodeResults.afterOuter?.output).toEqual([['0:0:1', '0:1:2'], [], ['2:0:3']]);
    });

    it('uses the loop output for conditions, switches and schema checks after done', async () => {
      const log = await runJobified(
        [
          code('list', '[1, 2]'),
          {
            id: 'loop',
            type: 'forEachNode',
            position: { x: 0, y: 0 },
            data: { label: 'loop', arrayExpression: '{{list.output}}' },
          },
          tool('step'),
          cond('check', 'Array.isArray(data.results)'),
          {
            id: 'choice',
            type: 'switchNode',
            position: { x: 0, y: 0 },
            data: {
              label: 'choice',
              expression: 'data.count',
              cases: [{ value: '2', label: 'two' }],
            },
          },
          {
            id: 'schema',
            type: 'schemaValidatorNode',
            position: { x: 0, y: 0 },
            data: { label: 'schema', schema: { type: 'object', required: ['results'] } },
          },
        ],
        [
          edge('list', 'loop'),
          edge('loop', 'step', 'each'),
          edge('loop', 'check', 'done'),
          edge('loop', 'choice', 'done'),
          edge('loop', 'schema', 'done'),
        ]
      );
      expect([
        log.nodeResults.check?.branchTaken,
        log.nodeResults.choice?.branchTaken,
        log.nodeResults.schema?.output,
      ]).toEqual(['true', 'two', { valid: true, errors: [] }]);
    });

    it('reuses a successful step and its alias when a later step in the same item fails', async () => {
      const send = tool('send');
      const save = tool('save');
      let failed = false;
      mockToolExecute.mockImplementation(async (_name, args) => {
        if (args.id === 'save-receipt' && !failed) {
          failed = true;
          return { content: 'temporary', isError: true };
        }
        return {
          content: JSON.stringify(args.id === 'send' ? 'receipt' : args.id),
          isError: false,
        };
      });
      const log = await runJobified(
        [
          code('list', '[1]'),
          {
            id: 'loop',
            type: 'forEachNode',
            position: { x: 0, y: 0 },
            data: { label: 'loop', arrayExpression: '{{list.output}}', retryCount: 1 },
          },
          { ...send, data: { ...send.data, outputAlias: 'sent' } },
          { ...save, data: { ...save.data, toolArgs: { id: 'save-{{sent}}' } } },
        ],
        [edge('list', 'loop'), edge('loop', 'send', 'each'), edge('send', 'save')]
      );
      expect(log.status).toBe('completed');
      expect(mockToolExecute.mock.calls.map(([, args]) => args.id)).toEqual([
        'send',
        'save-receipt',
        'save-receipt',
      ]);
      expect(log.nodeResults.loop?.output).toMatchObject({ results: ['save-receipt'] });
    });

    it('resolves an upstream body alias separately for every loop item', async () => {
      const source = tool('source');
      const consumer = tool('consumer');
      const log = await runJobified(
        [
          code('list', '[1, 2]'),
          {
            id: 'loop',
            type: 'forEachNode',
            position: { x: 0, y: 0 },
            data: { label: 'loop', arrayExpression: '{{list.output}}', itemVariable: 'item' },
          },
          {
            ...source,
            data: { ...source.data, outputAlias: 'saved', toolArgs: { id: '{{item}}' } },
          },
          { ...consumer, data: { ...consumer.data, toolArgs: { id: '{{saved}}' } } },
        ],
        [edge('list', 'loop'), edge('loop', 'source', 'each'), edge('source', 'consumer')]
      );
      expect(log.status).toBe('completed');
      expect(mockToolExecute.mock.calls.map(([, args]) => args.id)).toEqual([1, 1, 2, 2]);
      expect(log.nodeResults.loop?.output).toMatchObject({ results: [1, 2] });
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
