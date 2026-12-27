/** The settings of a new installation, and calls that reach a tool by a workflow or a trigger. */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ workflow: vi.fn(), trigger: vi.fn() }));

vi.mock('../db/repositories/workflows/index.js', () => ({
  createWorkflowsRepository: () => ({ get: h.workflow }),
}));
vi.mock('@ownpilot/core/services', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getTriggerService: () => ({ getTrigger: h.trigger }),
  hasToolService: () => false,
}));

const { checkToolCallApproval } = await import('./orchestrator.js');

const ask = async (name: string, args: object) => {
  const inner = { tool_name: `core.${name}`, arguments: args };
  const call = { id: 'c', name: 'use_tool', arguments: JSON.stringify(inner) };
  return (await checkToolCallApproval('new-user', call)).approved;
};
const steps = (tool: string) => ({ name: 'W', steps: [{ name: 'S', type: 'tool', tool }] });
const stored = (toolName: string) => ({ nodes: [{ type: 'toolNode', data: { toolName } }] });

describe('approval of stored calls with the default settings', () => {
  beforeEach(() => {
    h.workflow.mockReset();
    h.trigger.mockReset();
  });

  it('lets the assistant write and run a workflow of everyday tools', async () => {
    expect(await ask('create_workflow', steps('core.add_task'))).toBe(true);
    h.workflow.mockResolvedValue(stored('core.add_task'));
    expect(await ask('run_workflow', { workflow_id: 'w' })).toBe(true);
    expect(await ask('list_workflows', {})).toBe(true);
  });

  it('asks for what needs a confirmation, wherever it is stored', async () => {
    expect(await ask('send_email', {})).toBe(false);
    expect(await ask('create_workflow', steps('core.send_email'))).toBe(false);
    h.workflow.mockResolvedValue(stored('core.send_email'));
    expect(await ask('run_workflow', { workflow_id: 'w' })).toBe(false);
    h.trigger.mockResolvedValue({
      action: { type: 'workflow', payload: { workflowId: 'w' } },
    });
    expect(await ask('fire_trigger', { trigger_id: 't' })).toBe(false);
    expect(await ask('enable_trigger', { trigger_id: 't', enabled: false })).toBe(true);
  });

  it('refuses a batch with a call that nobody can check beside one that needs approval', async () => {
    const calls = [{ tool_name: 'core.send_email', arguments: {} }, { nothing: true }];
    const call = { id: 'c', name: 'batch_use_tool', arguments: JSON.stringify({ calls }) };
    expect((await checkToolCallApproval('new-user', call)).approved).toBe(false);
  });
});
