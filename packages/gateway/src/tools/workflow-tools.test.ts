import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  repo: {
    create: vi.fn(),
    get: vi.fn(),
    delete: vi.fn(),
    count: vi.fn(),
    getPage: vi.fn(),
    getLogsForWorkflow: vi.fn(),
  },
  service: { isRunning: vi.fn(), executeWorkflow: vi.fn(), cancelExecution: vi.fn() },
  broadcast: vi.fn(),
}));

vi.mock('../db/repositories/workflows/index.js', () => ({
  createWorkflowsRepository: () => h.repo,
}));
vi.mock('../services/workflow/index.js', () => ({ getWorkflowService: () => h.service }));
vi.mock('../ws/server.js', () => ({ wsGateway: { broadcast: h.broadcast } }));
vi.mock('@ownpilot/core/services', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getToolService: () => ({
    has: (name: string) => name.startsWith('core.'),
    getDefinition: (name: string) => ({ workflowUsable: name !== 'core.use_tool' }),
  }),
}));

const { WORKFLOW_TOOLS, executeWorkflowTool } = await import('./workflow-tools.js');

const workflow = {
  id: 'wf_1',
  name: 'Daily',
  description: null,
  inputSchema: [],
  nodes: [{ id: 'a', type: 'toolNode', data: { label: 'A' } }],
  edges: [{ source: 'start', target: 'a' }],
};
const log = (over: object = {}) => ({
  id: 'log_1',
  status: 'completed',
  error: null,
  durationMs: 5,
  startedAt: new Date(0),
  nodeResults: { a: { status: 'success', output: 'x'.repeat(3000) } },
  ...over,
});
const byId = { workflow_id: 'wf_1' };

beforeEach(() => {
  vi.resetAllMocks();
  h.repo.get.mockResolvedValue(workflow);
  h.repo.create.mockImplementation(async (input: { name: string }) => ({ id: 'wf_2', ...input }));
  h.service.executeWorkflow.mockResolvedValue(log());
});
afterEach(() => vi.useRealTimers());

describe('workflow tools', () => {
  it('are not steps of a workflow', () => {
    expect(WORKFLOW_TOOLS.every((tool) => tool.workflowUsable === false)).toBe(true);
  });

  it('save a workflow', async () => {
    const steps = [{ name: 'Tasks', type: 'tool', tool: 'core.list_tasks' }];
    const made = await executeWorkflowTool('create_workflow', { name: 'New', steps }, 'u');
    expect(made).toEqual({ success: true, result: { id: 'wf_2', name: 'New', steps: 1 } });
    expect(h.repo.create.mock.calls[0]![0]).toMatchObject({ name: 'New', edges: [{}] });
    expect(h.broadcast).toHaveBeenCalledWith('data:changed', {
      entity: 'workflow',
      action: 'created',
      id: 'wf_2',
    });
  });

  it.each([
    [{ name: 'x', steps: [{ name: 'T', type: 'tool', tool: 'nope' }] }, /Not found: nope/],
    [{ name: 'x', steps: [{ name: 'T', type: 'tool' }] }, /toolName/],
    [
      { name: 'x', steps: [{ name: 'T', type: 'tool', tool: 'core.use_tool' }] },
      /Cannot be a step/,
    ],
    [{ name: 'x' }, /at least one step/],
    [{ steps: [{ name: 'A', type: 'ai', prompt: 'p' }] }, /name/],
  ])('do not save %j', async (args, message) => {
    const made = await executeWorkflowTool('create_workflow', args);
    expect(made).toMatchObject({ success: false, error: expect.stringMatching(message) });
    expect(h.repo.create).not.toHaveBeenCalled();
  });

  it('run a workflow with inputs and shorten long results', async () => {
    const ran = await executeWorkflowTool('run_workflow', { ...byId, inputs: { q: 1 } }, 'u');
    expect(h.service.executeWorkflow).toHaveBeenCalledWith('wf_1', 'u', undefined, {
      inputs: { q: 1 },
    });
    const { steps } = ran.result as { steps: { output: string }[] };
    expect(ran.success).toBe(true);
    expect(steps[0]!.output).toHaveLength(2001);
  });

  it('say why a run failed or waits', async () => {
    const nodeResults = { a: { status: 'error', error: 'no access' } };
    h.service.executeWorkflow.mockResolvedValueOnce(log({ status: 'failed', nodeResults }));
    expect((await executeWorkflowTool('run_workflow', byId)).error).toBe(
      'The run failed; a: no access'
    );
    h.service.executeWorkflow.mockResolvedValueOnce(log({ status: 'failed', error: 'no mail' }));
    expect(await executeWorkflowTool('run_workflow', byId)).toMatchObject({
      success: false,
      error: 'no mail',
    });
    h.service.executeWorkflow.mockResolvedValueOnce(log({ status: 'awaiting_approval' }));
    expect(await executeWorkflowTool('run_workflow', byId)).toMatchObject({
      success: true,
      result: { message: expect.stringContaining('approves') },
    });
  });

  it('do not wait for a long run, also when it fails later', async () => {
    vi.useFakeTimers();
    let fail!: (error: Error) => void;
    h.service.executeWorkflow.mockReturnValue(new Promise((_, reject) => (fail = reject)));
    const ran = executeWorkflowTool('run_workflow', byId);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await ran).toMatchObject({ success: true, result: { status: 'running' } });
    fail(new Error('later'));
    await vi.advanceTimersByTimeAsync(0);
  });

  it('show, stop and delete', async () => {
    h.repo.getLogsForWorkflow.mockResolvedValue([log(), log({ status: 'failed', error: 'e' })]);
    expect((await executeWorkflowTool('get_workflow', byId)).result).toMatchObject({
      steps: [{ id: 'a', after: ['start'] }],
      lastRun: { status: 'completed' },
      earlierRuns: [{ status: 'failed', error: 'e' }],
    });
    h.service.isRunning.mockReturnValue(true);
    expect((await executeWorkflowTool('run_workflow', byId)).error).toMatch(/running already/);
    expect((await executeWorkflowTool('delete_workflow', byId)).error).toMatch(/Stop it first/);
    h.service.isRunning.mockReturnValue(false);
    expect((await executeWorkflowTool('stop_workflow', byId)).error).toMatch(/not running/);
    expect((await executeWorkflowTool('delete_workflow', byId)).success).toBe(true);
    expect(h.repo.delete).toHaveBeenCalledWith('wf_1');
  });

  it('list, and name an id that does not exist', async () => {
    h.repo.count.mockResolvedValue(1);
    h.repo.getPage.mockResolvedValue([workflow]);
    expect((await executeWorkflowTool('list_workflows', {})).result).toMatchObject({
      total: 1,
      workflows: [{ id: 'wf_1' }],
    });
    h.repo.get.mockResolvedValue(null);
    expect((await executeWorkflowTool('run_workflow', { workflow_id: 'no' })).error).toMatch(
      /"no"/
    );
  });
});
