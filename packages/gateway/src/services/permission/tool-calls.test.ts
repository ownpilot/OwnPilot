import { beforeEach, describe, expect, it, vi } from 'vitest';

const get = vi.hoisted(() => vi.fn());
vi.mock('../../db/repositories/workflows/index.js', () => ({
  createWorkflowsRepository: () => ({ get }),
}));

const { dispatchedCalls, governedCalls } = await import('./tool-calls.js');

beforeEach(() => get.mockReset());

const names = (calls: { name: string }[] | null) => calls?.map((call) => call.name) ?? null;
const step = (tool: string) => ({ name: 's', type: 'tool', tool, arguments: { a: 1 } });

describe('tool calls', () => {
  it.each([
    ['a tool', 'core.add_task', { title: 't' }, ['core.add_task']],
    ['use_tool', 'use_tool', { tool_name: 'send_email', arguments: { to: 'x' } }, ['send_email']],
    ['a sanitized name', 'core__use_tool', { tool_name: 'send_email' }, ['send_email']],
    [
      'batch_use_tool',
      'batch_use_tool',
      { calls: [{ tool_name: 'a' }, { tool_name: 'b' }] },
      ['a', 'b'],
    ],
  ])('names what %s runs', async (_, name, args, expected) => {
    expect(names(dispatchedCalls(name, args))).toEqual(expected);
    expect(names(await governedCalls(name, args))).toEqual(expected);
  });

  it.each([
    ['use_tool', undefined],
    ['use_tool', {}],
    ['use_tool', { tool_name: 'core.use_tool', arguments: { tool_name: 'x' } }],
    ['batch_use_tool', { calls: [] }],
    ['batch_use_tool', { calls: [{ tool_name: 'a' }, null] }],
    ['create_workflow', { steps: [step('use_tool')] }],
    ['create_workflow', { steps: [{ ...step('use_tool'), arguments: { tool_name: 'use_tool' } }] }],
  ])('names nothing for %s with %j', async (name, args) => {
    expect(await governedCalls(name, args as Record<string, unknown>)).toBeNull();
  });

  it('reads arguments that come as text', async () => {
    const args = { tool_name: 'send_email', arguments: '{"to":"x"}' };
    expect(await governedCalls('use_tool', args)).toEqual([
      { name: 'send_email', args: { to: 'x' } },
    ]);
  });

  it.each([
    [
      'create_trigger',
      { action_type: 'tool', action_payload: { tool: 'send_email', to: 'x' } },
      { name: 'send_email', args: { to: 'x' } },
    ],
    [
      'create_workflow',
      { steps: [step('delete_file')] },
      { name: 'delete_file', args: { a: 1 }, templated: true },
    ],
    [
      'create_workflow',
      { steps: [{ type: 'tool', tool: 'use_tool', arguments: { tool_name: 'git_push' } }] },
      { name: 'git_push', args: undefined, templated: true },
    ],
  ])('adds what %s stores for later, also through use_tool', async (name, args, later) => {
    expect(await governedCalls(name, args)).toEqual([{ name, args }, later]);
    const wrapped = await governedCalls('use_tool', { tool_name: name, arguments: args });
    expect(wrapped).toEqual([{ name, args }, later]);
    // It does not run now.
    expect(names(dispatchedCalls(name, args))).toEqual([name]);
  });

  it('adds nothing for a trigger without a tool', async () => {
    const args = { action_type: 'chat', action_payload: { prompt: 'p', tool: 'x' } };
    expect(names(await governedCalls('create_trigger', args))).toEqual(['create_trigger']);
  });

  it('follows a trigger inside a workflow to its tool', async () => {
    const trigger = { action_type: 'tool', action_payload: { tool: 'send_email' } };
    const steps = [{ type: 'tool', tool: 'core.create_trigger', arguments: trigger }];
    expect(names(await governedCalls('create_workflow', { steps }))).toEqual([
      'create_workflow',
      'core.create_trigger',
      'send_email',
    ]);
  });

  it('looks into the workflow that a call or a trigger runs', async () => {
    get.mockImplementation(async (id: string) => ({
      nodes:
        id === 'inner'
          ? [{ type: 'codeNode', data: { language: 'shell', code: 'rm -rf {{x}}' } }]
          : [
              { type: 'toolNode', data: { toolName: 'send_email', toolArgs: { to: 'x' } } },
              { type: 'llmNode', data: { userMessage: 'p' } },
              { type: 'httpRequestNode', data: { method: 'POST', url: 'https://x.test' } },
              { type: 'clawNode', data: {} },
              { type: 'subWorkflowNode', data: { subWorkflowId: 'inner' } },
            ],
    }));
    const inside = ['send_email', 'http_request', 'start_claw', 'run_workflow', 'execute_shell'];
    expect(names(await governedCalls('run_workflow', { workflow_id: 'w' }))).toEqual([
      'run_workflow',
      ...inside,
    ]);
    const trigger = { action_type: 'workflow', action_payload: { workflowId: 'w' } };
    expect(names(await governedCalls('create_trigger', trigger))).toEqual([
      'create_trigger',
      'run_workflow',
      ...inside,
    ]);
  });

  it('refuses a workflow that runs itself, and leaves a missing one to the tool', async () => {
    get.mockResolvedValue({ nodes: [{ type: 'subWorkflowNode', data: { subWorkflowId: 'w' } }] });
    expect(await governedCalls('run_workflow', { workflow_id: 'w' })).toBeNull();
    get.mockResolvedValue(null);
    expect(names(await governedCalls('run_workflow', { workflow_id: 'w' }))).toEqual([
      'run_workflow',
    ]);
  });
});
