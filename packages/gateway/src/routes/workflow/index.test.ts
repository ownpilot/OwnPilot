import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { errorHandler } from '../../middleware/error-handler.js';

const { repo, approvals, service, broadcast } = vi.hoisted(() => {
  const mocks = <K extends string>(...names: K[]) =>
    Object.fromEntries(names.map((name) => [name, vi.fn()])) as Record<K, ReturnType<typeof vi.fn>>;
  return {
    repo: mocks(
      ...(['count', 'getPage', 'create', 'get', 'update', 'delete'] as const),
      ...(['getLog', 'updateLog', 'getRunOptions', 'countLogs', 'getRecentLogs'] as const),
      ...(['countLogsForWorkflow', 'getLogsForWorkflow', 'getActiveToolNames'] as const),
      ...(['countVersions', 'getVersions', 'restoreVersion', 'createVersion'] as const)
    ),
    approvals: mocks('countPending', 'getPending', 'countAll', 'getAll', 'get', 'decide'),
    service: mocks('executeWorkflow', 'cancelExecution', 'isRunning', 'resumeFromApproval'),
    broadcast: vi.fn(),
  };
});

vi.mock('../../db/repositories/workflows/index.js', () => ({
  createWorkflowsRepository: () => repo,
}));
vi.mock('../../db/repositories/workflows/approvals.js', () => ({
  createWorkflowApprovalsRepository: () => approvals,
}));
vi.mock('../../services/workflow/index.js', () => ({ getWorkflowService: () => service }));
vi.mock('../../ws/server.js', () => ({ wsGateway: { broadcast } }));
vi.mock('./copilot.js', async () => ({ workflowCopilotRoute: new (await import('hono')).Hono() }));

import { workflowRoutes } from './index.js';

const app = new Hono();
app.route('/workflows', workflowRoutes);
app.onError(errorHandler);

const call = async (method: string, path: string, body?: unknown, headers = {}) => {
  const res = await app.request(`/workflows${path.replace(/^\/(?=\?|$)/, '')}`, {
    method,
    headers,
    body: body === undefined || typeof body === 'string' ? body : JSON.stringify(body),
  });
  const text = await res.text();
  const isJson = res.headers.get('content-type')?.includes('json');
  const { data, error } = isJson ? JSON.parse(text) : { data: text, error: undefined };
  return { status: res.status, data, error };
};

const tool = (id: string, data = {}) => ({
  id,
  type: 'toolNode',
  position: { x: 0, y: 0 },
  data: { toolName: 'get_time', toolArgs: {}, label: id, ...data },
});
const workflow = { id: 'wf', name: 'Mine', nodes: [], edges: [], variables: {}, inputSchema: [] };

beforeEach(() => {
  vi.resetAllMocks();
  repo.get.mockResolvedValue(workflow);
  repo.createVersion.mockResolvedValue({});
  service.isRunning.mockReturnValue(false);
  service.resumeFromApproval.mockResolvedValue({});
});

describe('lists', () => {
  it.each([
    ['/', 'workflows', () => [repo.count, repo.getPage], []],
    ['/logs/recent', 'logs', () => [repo.countLogs, repo.getRecentLogs], []],
    ['/wf/logs', 'logs', () => [repo.countLogsForWorkflow, repo.getLogsForWorkflow], ['wf']],
    ['/wf/versions', 'versions', () => [repo.countVersions, repo.getVersions], ['wf']],
    ['/approvals/pending', 'approvals', () => [approvals.countPending, approvals.getPending], []],
    ['/approvals/all', 'approvals', () => [approvals.countAll, approvals.getAll], []],
  ])('%s has one page of %s', async (path, name, methods, args) => {
    const [count, list] = methods();
    count!.mockResolvedValue(3);
    list!.mockResolvedValue([{ id: 'x' }]);
    const first = await call('GET', `${path}?limit=2`);
    expect(first.data).toEqual({
      [name]: [{ id: 'x' }],
      total: 3,
      limit: 2,
      offset: 0,
      hasMore: true,
    });
    const second = await call('GET', `${path}?limit=2&offset=2`);
    expect(second.data.hasMore).toBe(false);
    expect(list).toHaveBeenLastCalledWith(...args, 2, 2);
  });

  it('names each active tool once', async () => {
    repo.getActiveToolNames.mockResolvedValue(['a', 'b', 'a']);
    expect((await call('GET', '/active-tool-names')).data).toEqual(['a', 'b']);
  });
});

it.each([
  ['GET', '/wf'],
  ['PATCH', '/wf', { name: 'x' }],
  ['PATCH', '/wf', { nodes: [] }],
  ['DELETE', '/wf'],
  ['POST', '/wf/clone'],
  ['GET', '/wf/logs'],
  ['GET', '/wf/versions'],
  ['POST', '/wf/versions/3/restore'],
  ['POST', '/wf/execute'],
  ['POST', '/wf/cancel'],
  ['GET', '/logs/l'],
  ['POST', '/logs/l/replay'],
  ['POST', '/approvals/a/approve'],
  ['POST', '/approvals/a/reject'],
])('%s %s answers 404 when there is none', async (method, path, body?: unknown) => {
  repo.get.mockResolvedValue(null);
  const { status, error } = await call(method, path, body);
  expect([status, error.code]).toEqual([404, 'NOT_FOUND']);
  expect(broadcast).not.toHaveBeenCalled();
});

describe('saving', () => {
  it('creates a workflow', async () => {
    repo.create.mockResolvedValue(workflow);
    const { status, data } = await call('POST', '/', { name: 'Mine', nodes: [tool('a')] });
    expect([status, data.id]).toEqual([201, 'wf']);
    expect(broadcast).toHaveBeenCalledWith('data:changed', {
      entity: 'workflow',
      action: 'created',
      id: 'wf',
    });
  });

  it.each([
    ['no JSON', '{'],
    ['no name', { nodes: [] }],
    ['an incomplete node', { name: 'x', nodes: [tool('a', { toolName: '' })] }],
    [
      'a cycle',
      {
        name: 'x',
        nodes: [tool('a'), tool('b')],
        edges: [
          { id: '1', source: 'a', target: 'b' },
          { id: '2', source: 'b', target: 'a' },
        ],
      },
    ],
  ])('refuses %s', async (_case, body) => {
    for (const [method, path] of [
      ['POST', '/'],
      ['PATCH', '/wf'],
    ] as const) {
      if (_case === 'no name' && method === 'PATCH') continue;
      const { status, error } = await call(method, path, body);
      expect([status, error.code]).toEqual([400, 'VALIDATION_ERROR']);
    }
    expect(repo.create).not.toHaveBeenCalled();
    expect(repo.update).not.toHaveBeenCalled();
  });

  it('checks new edges with the nodes that are there', async () => {
    repo.get.mockResolvedValue({ ...workflow, nodes: [tool('a')] });
    const edges = [{ id: '1', source: 'a', target: 'gone' }];
    expect((await call('PATCH', '/wf', { edges })).error.message).toContain('"gone"');
  });

  it('keeps a version before the graph changes, and saves also when that fails', async () => {
    repo.update.mockResolvedValue(workflow);
    await call('PATCH', '/wf', { name: 'New' });
    expect(repo.createVersion).not.toHaveBeenCalled();
    repo.createVersion.mockRejectedValue(new Error('duplicate version'));
    expect((await call('PATCH', '/wf', { nodes: [tool('a')] })).status).toBe(200);
    expect(repo.createVersion).toHaveBeenCalledWith('wf');
  });

  it('deletes', async () => {
    repo.delete.mockResolvedValue(true);
    expect((await call('DELETE', '/wf')).status).toBe(200);
  });

  it('clones with everything that names a node intact', async () => {
    const nodes = [
      tool('b', { triggerId: 't' }),
      tool('a', { toolArgs: { text: '{{b.output}}' } }),
    ];
    const edges = [
      { id: '1', source: 'b', target: 'a', sourceHandle: 'true' },
      { id: '2', source: 'b', target: 'a', sourceHandle: 'false' },
    ];
    repo.get.mockResolvedValue({ ...workflow, nodes, edges, description: null });
    repo.create.mockResolvedValue({ ...workflow, id: 'copy' });
    expect((await call('POST', '/wf/clone')).data.id).toBe('copy');
    const copy = repo.create.mock.calls[0]![0];
    expect(copy.name).toBe('Copy of Mine');
    expect(copy.edges).toEqual(edges);
    expect(copy.nodes[0].data.triggerId).toBeUndefined();
    expect(copy.nodes[1]).toEqual({
      ...nodes[1],
      data: { ...nodes[1]!.data, triggerId: undefined },
    });
  });

  it('restores a version', async () => {
    repo.restoreVersion.mockResolvedValue(workflow);
    expect((await call('POST', '/wf/versions/2/restore')).status).toBe(200);
    expect(repo.restoreVersion).toHaveBeenCalledWith('wf', 2);
    for (const version of ['x', '0', '1.5']) {
      expect((await call('POST', `/wf/versions/${version}/restore`)).status).toBe(400);
    }
  });
});

describe('running', () => {
  it('streams the progress', async () => {
    service.executeWorkflow.mockImplementation(async (_id, _user, onEvent) => {
      await onEvent({ type: 'started', logId: 'l' });
      throw new Error('node failed');
    });
    const { data } = await call('POST', '/wf/execute?dryRun=true', { inputs: { a: 1 } });
    expect(data).toBe(
      'event: started\ndata: {"type":"started","logId":"l"}\n\n' +
        'event: error\ndata: {"type":"error","error":"node failed"}\n\n'
    );
    expect(service.executeWorkflow).toHaveBeenCalledWith('wf', 'default', expect.any(Function), {
      dryRun: true,
      inputs: { a: 1 },
    });
  });

  it('needs no body, but refuses a broken one', async () => {
    expect((await call('POST', '/wf/execute')).status).toBe(200);
    expect((await call('POST', '/wf/execute', '{')).status).toBe(400);
    expect((await call('POST', '/wf/execute', { inputs: 'x' })).status).toBe(400);
  });

  it('replays a run with its inputs', async () => {
    repo.getLog.mockResolvedValue({ id: 'l', workflowId: 'wf' });
    repo.getRunOptions.mockResolvedValue({ variables: { __inputs: { a: 1 } }, depth: 2 });
    expect((await call('POST', '/logs/l/replay')).status).toBe(200);
    expect(service.executeWorkflow).toHaveBeenCalledWith('wf', 'default', expect.any(Function), {
      variables: { __inputs: { a: 1 } },
      dryRun: undefined,
    });

    repo.getLog.mockResolvedValue({ id: 'l', workflowId: null });
    expect((await call('POST', '/logs/l/replay')).status).toBe(400);
  });

  it('runs a workflow once at a time', async () => {
    service.isRunning.mockReturnValue(true);
    repo.getLog.mockResolvedValue({ id: 'l', workflowId: 'wf' });
    repo.getRunOptions.mockResolvedValue({});
    for (const path of ['/wf/execute', '/logs/l/replay']) {
      expect((await call('POST', path)).error.code).toBe('WORKFLOW_ALREADY_RUNNING');
    }
  });

  it('cancels a run', async () => {
    service.cancelExecution.mockReturnValue(true);
    expect((await call('POST', '/wf/cancel')).status).toBe(200);
  });
});

describe('the API for other programs', () => {
  const key = { 'X-API-Key': 'secret' };
  const run = (body?: unknown, headers: object = key) => call('POST', '/wf/run', body, headers);
  beforeEach(() => vi.stubEnv('ADMIN_KEY', 'secret'));
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  it('needs the key', async () => {
    for (const [method, path] of [
      ['POST', '/wf/run'],
      ['GET', '/wf/run/l'],
    ] as const) {
      expect((await call(method, path)).status).toBe(403);
      expect((await call(method, path, undefined, { 'X-API-Key': 'x' })).status).toBe(403);
    }
    vi.stubEnv('ADMIN_KEY', '');
    expect((await run()).status).toBe(403);
    expect(service.executeWorkflow).not.toHaveBeenCalled();
  });

  it('answers when the run has started', async () => {
    service.executeWorkflow.mockImplementation((_id, _user, onEvent) => {
      onEvent({ type: 'started', logId: 'l' });
      return new Promise(() => {});
    });
    const { data } = await run({ inputs: { a: 1 } }, { 'X-Admin-Key': 'secret' });
    expect(data).toEqual({
      logId: 'l',
      workflowId: 'wf',
      status: 'running',
      pollUrl: '/workflows/logs/l',
    });
  });

  it('says at once why a run did not start', async () => {
    service.executeWorkflow.mockRejectedValue(new Error('Workflow has no nodes'));
    const { status, error } = await run();
    expect([status, error.message]).toEqual([500, 'Workflow has no nodes']);
  });

  it('gives up when nothing happens', async () => {
    vi.useFakeTimers();
    service.executeWorkflow.mockReturnValue(new Promise(() => {}));
    const answer = run();
    await vi.advanceTimersByTimeAsync(5_000);
    expect((await answer).error.message).toContain('did not start');
  });

  it('refuses a run without its inputs, and a second one', async () => {
    repo.get.mockResolvedValue({ ...workflow, inputSchema: [{ name: 'a', required: true }] });
    expect((await run()).error.message).toBe('Missing required inputs: a');
    service.isRunning.mockReturnValue(true);
    expect((await run({ inputs: { a: 1 } })).status).toBe(409);
  });

  it('gives the log of this workflow only', async () => {
    repo.getLog.mockResolvedValue({ id: 'l', workflowId: 'wf' });
    expect((await call('GET', '/wf/run/l', undefined, key)).data.id).toBe('l');
    expect((await call('GET', '/other/run/l', undefined, key)).status).toBe(404);
  });
});

describe('approvals', () => {
  const approval = {
    id: 'a',
    status: 'pending',
    workflowId: 'wf',
    workflowLogId: 'l',
    nodeId: 'n',
    expiresAt: null as Date | null,
  };
  const expired = { ...approval, expiresAt: new Date(Date.now() - 1) };
  beforeEach(() => {
    approvals.get.mockResolvedValue(approval);
    approvals.decide.mockImplementation(async (_id, status) => ({ ...approval, status }));
    repo.getLog.mockResolvedValue({ id: 'l', status: 'awaiting_approval' });
    repo.updateLog.mockResolvedValue(undefined);
  });

  it('goes on with the run', async () => {
    expect((await call('POST', '/approvals/a/approve')).data.status).toBe('approved');
    expect(service.resumeFromApproval).toHaveBeenCalledWith('wf', 'default', 'n', 'approved', 'l');
  });

  it('fails the run when it cannot go on', async () => {
    service.resumeFromApproval.mockRejectedValue(new Error('gone'));
    expect((await call('POST', '/approvals/a/approve')).status).toBe(200);
    await vi.waitFor(() =>
      expect(repo.updateLog).toHaveBeenCalledWith(
        'l',
        expect.objectContaining({
          status: 'failed',
          error: 'Resume after approval failed: gone',
        })
      )
    );
  });

  it('waits while another run of the workflow goes on', async () => {
    service.isRunning.mockReturnValue(true);
    expect((await call('POST', '/approvals/a/approve')).status).toBe(409);
    expect(approvals.decide).not.toHaveBeenCalled();
  });

  it.each([
    ['before', () => approvals.get.mockResolvedValue(expired)],
    [
      'just when it is decided',
      () => {
        approvals.get.mockResolvedValueOnce(approval).mockResolvedValue(expired);
        approvals.decide.mockResolvedValueOnce(null);
      },
    ],
  ])('ends the run when the time was up %s', async (_case, prepare) => {
    prepare();
    expect((await call('POST', '/approvals/a/approve')).status).toBe(410);
    expect(approvals.decide).toHaveBeenLastCalledWith('a', 'rejected');
    expect(repo.updateLog).toHaveBeenCalledWith(
      'l',
      expect.objectContaining({ status: 'failed', error: 'Approval expired' })
    );
    expect(service.resumeFromApproval).not.toHaveBeenCalled();
  });

  it('rejects, and fails the run only while it waits', async () => {
    expect((await call('POST', '/approvals/a/reject')).data.status).toBe('rejected');
    expect(repo.updateLog).toHaveBeenCalledTimes(1);
    expect(broadcast).toHaveBeenCalledWith('approval:decided', {
      approvalId: 'a',
      status: 'rejected',
    });

    repo.getLog.mockResolvedValue({ id: 'l', status: 'cancelled' });
    await call('POST', '/approvals/a/reject');
    expect(repo.updateLog).toHaveBeenCalledTimes(1);
  });

  it.each(['approve', 'reject'])('cannot %s what was decided before', async (action) => {
    approvals.get.mockResolvedValue({ ...approval, status: 'approved' });
    approvals.decide.mockResolvedValue(null);
    expect((await call('POST', `/approvals/a/${action}`)).status).toBe(404);
    expect(repo.updateLog).not.toHaveBeenCalled();
  });
});
