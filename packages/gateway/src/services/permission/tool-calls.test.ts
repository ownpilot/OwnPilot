import { beforeEach, describe, expect, it, vi } from 'vitest';

const { get, getTrigger } = vi.hoisted(() => ({ get: vi.fn(), getTrigger: vi.fn() }));
vi.mock('@ownpilot/core/services', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getTriggerService: () => ({ getTrigger }),
  hasToolService: () => true,
  getToolService: () => ({
    has: (name: string) => name === 'core.send_email',
    getDefinitions: () => [{ name: 'core.send_email' }],
  }),
}));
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

  it('looks once into a workflow that runs itself, and leaves a missing one to the tool', async () => {
    get.mockResolvedValue({
      nodes: [
        { type: 'subWorkflowNode', data: { subWorkflowId: 'w' } },
        { type: 'toolNode', data: { toolName: 'a' } },
      ],
    });
    const run = { workflow_id: 'w' };
    expect(names(await governedCalls('run_workflow', run))).toEqual([
      'run_workflow',
      'run_workflow',
      'a',
    ]);
    get.mockResolvedValue(null);
    expect(names(await governedCalls('run_workflow', run))).toEqual(['run_workflow']);
  });

  it('knows a tool by the name that the workflow finds it with', async () => {
    get.mockResolvedValue({ nodes: [{ type: 'toolNode', data: { toolName: 'coresend_email' } }] });
    expect(names(await governedCalls('run_workflow', { workflow_id: 'w' }))).toEqual([
      'run_workflow',
      'core.send_email',
    ]);
  });

  it('looks into a stored trigger that is fired or switched on', async () => {
    getTrigger.mockResolvedValue({ action: { type: 'tool', payload: { tool: 'send_email' } } });
    const id = { trigger_id: 't' };
    expect(names(await governedCalls('fire_trigger', id))).toEqual(['fire_trigger', 'send_email']);
    expect(names(await governedCalls('enable_trigger', { ...id, enabled: true }))).toEqual([
      'enable_trigger',
      'send_email',
    ]);
    expect(names(await governedCalls('enable_trigger', { ...id, enabled: false }))).toEqual([
      'enable_trigger',
    ]);
  });

  it.each([
    ['run_workflow', { workflow_id: ['w'] }],
    ['fire_trigger', { trigger_id: { toString: 1 } }],
    ['fire_trigger', { enabled: false }],
    ['run_workflow', {}],
  ])('refuses %s with an id that is no text: %j', async (name, args) => {
    expect(await governedCalls(name, args)).toBeNull();
  });

  it.each([
    [{ type: 'tool', tool: 'use_tool', arguments: { tool_name: '{{a.output}}' } }],
    [{ type: 'tool', tool: 'core.fire_trigger', arguments: { trigger_id: '{{a.output}}' } }],
    [{ type: 'tool', tool: 'core.run_workflow', arguments: { workflow_id: 'x{{a.output}}' } }],
  ])('refuses a step that only a template can name: %j', async (step) => {
    expect(await governedCalls('create_workflow', { steps: [step] })).toBeNull();
  });

  it('comes to an end with a trigger that switches itself on, and with endless calls', async () => {
    const payload = { tool: 'enable_trigger', trigger_id: 't', enabled: true };
    getTrigger.mockResolvedValue({ action: { type: 'tool', payload } });
    expect(names(await governedCalls('fire_trigger', { trigger_id: 't' }))).toEqual([
      'fire_trigger',
      'enable_trigger',
    ]);
    const calls = Array.from({ length: 1_001 }, () => ({ tool_name: 'a' }));
    expect(await governedCalls('batch_use_tool', { calls })).toBeNull();
  });

  it('does not take two triggers for one because of an id that they do not use', async () => {
    const trigger = (tool: string) => ({
      tool_name: 'create_trigger',
      arguments: { workflow_id: 'x', action_type: 'tool', action_payload: { tool } },
    });
    const calls = [trigger('add_task'), trigger('send_email')];
    expect(names(await governedCalls('batch_use_tool', { calls }))).toContain('send_email');
  });

  it.each([
    ['core.use_tool', { tool_name: 'send_email', arguments: '{{a.output}}' }],
    ['core.create_trigger', { action_type: '{{a.output}}', action_payload: { tool: 'x' } }],
    ['core.create_workflow', { steps: '{{a.output}}' }],
  ])('refuses %s in a workflow when a template decides what it starts', async (toolName, args) => {
    get.mockResolvedValue({ nodes: [{ type: 'toolNode', data: { toolName, toolArgs: args } }] });
    expect(await governedCalls('run_workflow', { workflow_id: 'w' })).toBeNull();
  });

  it('keeps in mind that a call inside a call comes from a workflow', async () => {
    const steps = [{ type: 'tool', tool: 'fire_trigger', arguments: { trigger_id: 't' } }];
    getTrigger.mockResolvedValue({ action: { type: 'tool', payload: { tool: 'read_file' } } });
    const calls = await governedCalls('create_workflow', { steps });
    expect(calls?.at(-1)).toMatchObject({ name: 'read_file', templated: true });
  });

  it('looks into a trigger that a batch switches off and then on', async () => {
    getTrigger.mockResolvedValue({ action: { type: 'tool', payload: { tool: 'send_email' } } });
    const calls = [false, true].map((enabled) => ({
      tool_name: 'enable_trigger',
      arguments: { trigger_id: 't', enabled },
    }));
    expect(names(await governedCalls('batch_use_tool', { calls }))).toContain('send_email');
  });

  it.each(['core.create_trigger', 'core.execute_shell', 'core.add_task'])(
    'refuses %s in a workflow when a template takes the place of all its arguments',
    async (tool) => {
      const data = { toolName: tool, toolArgs: '{{a.output}}' };
      get.mockResolvedValue({ nodes: [{ type: 'toolNode', data }] });
      expect(await governedCalls('run_workflow', { workflow_id: 'w' })).toBeNull();
      const steps = [{ type: 'tool', tool, arguments: '{{a.output}}' }];
      expect(await governedCalls('create_workflow', { steps })).toBeNull();
      get.mockResolvedValue({ nodes: [{ type: 'toolNode', data: { toolName: tool } }] });
      expect(await governedCalls('run_workflow', { workflow_id: 'w' })).toHaveLength(2);
    }
  );
});
