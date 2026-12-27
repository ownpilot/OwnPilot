import { describe, expect, it } from 'vitest';
import { dispatchedCalls, governedCalls } from './tool-calls.js';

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
  ])('names what %s runs', (_, name, args, expected) => {
    expect(names(dispatchedCalls(name, args))).toEqual(expected);
    expect(names(governedCalls(name, args))).toEqual(expected);
  });

  it.each([
    ['use_tool', undefined],
    ['use_tool', {}],
    ['use_tool', { tool_name: 'core.use_tool', arguments: { tool_name: 'x' } }],
    ['batch_use_tool', { calls: [] }],
    ['batch_use_tool', { calls: [{ tool_name: 'a' }, null] }],
    ['create_workflow', { steps: [step('use_tool')] }],
    ['create_workflow', { steps: [{ ...step('use_tool'), arguments: { tool_name: 'use_tool' } }] }],
  ])('names nothing for %s with %j', (name, args) => {
    expect(governedCalls(name, args as Record<string, unknown>)).toBeNull();
  });

  it('reads arguments that come as text', () => {
    const args = { tool_name: 'send_email', arguments: '{"to":"x"}' };
    expect(governedCalls('use_tool', args)).toEqual([{ name: 'send_email', args: { to: 'x' } }]);
  });

  it.each([
    [
      'create_trigger',
      { action_type: 'tool', action_payload: { tool: 'send_email', to: 'x' } },
      { name: 'send_email', args: { to: 'x' } },
    ],
    ['create_workflow', { steps: [step('delete_file')] }, { name: 'delete_file', args: { a: 1 } }],
    [
      'create_workflow',
      { steps: [{ type: 'tool', tool: 'use_tool', arguments: { tool_name: 'git_push' } }] },
      { name: 'git_push', args: undefined },
    ],
  ])('adds what %s stores for later, also through use_tool', (name, args, later) => {
    expect(governedCalls(name, args)).toEqual([{ name, args }, later]);
    const wrapped = governedCalls('use_tool', { tool_name: name, arguments: args });
    expect(wrapped).toEqual([{ name, args }, later]);
    // It does not run now.
    expect(names(dispatchedCalls(name, args))).toEqual([name]);
  });

  it('adds nothing for a trigger without a tool', () => {
    const args = { action_type: 'chat', action_payload: { prompt: 'p', tool: 'x' } };
    expect(names(governedCalls('create_trigger', args))).toEqual(['create_trigger']);
  });
});
