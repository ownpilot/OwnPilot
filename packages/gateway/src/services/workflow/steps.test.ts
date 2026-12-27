import { describe, expect, it } from 'vitest';
import { stepsToGraph, type WorkflowStep } from './steps.js';
import { validateWorkflow } from './validate.js';

const tool = (step: Partial<WorkflowStep> = {}): WorkflowStep => ({
  name: 'Fetch',
  type: 'tool',
  tool: 'core.list_tasks',
  ...step,
});

describe('stepsToGraph', () => {
  it('runs steps one after another, and gives an AI step the result before it', () => {
    const { nodes, edges } = stepsToGraph([
      tool({ id: 'tasks', arguments: { status: 'pending' } }),
      { name: 'Sum up', type: 'ai', prompt: 'Sum up' },
      { name: 'Send?', type: 'approval', prompt: 'Send it?' },
    ]);
    expect(validateWorkflow(nodes, edges)).toEqual([]);
    expect(nodes.map((n) => [n.id, n.type])).toEqual([
      ['start', 'triggerNode'],
      ['tasks', 'toolNode'],
      ['step_2', 'llmNode'],
      ['step_3', 'approvalNode'],
    ]);
    expect(edges.map((e) => `${e.source}>${e.target}`)).toEqual([
      'start>tasks',
      'tasks>step_2',
      'step_2>step_3',
    ]);
    expect(nodes[1]!.data).toMatchObject({
      toolName: 'core.list_tasks',
      toolArgs: { status: 'pending' },
    });
    expect(nodes[2]!.data).toMatchObject({
      provider: 'default',
      userMessage: 'Sum up\n\nResult of tasks:\n{{tasks.output}}',
    });
    expect(nodes[3]!.data).toMatchObject({ approvalMessage: 'Send it?' });
  });

  it('lets steps wait for what they name, and keeps the templates of a prompt', () => {
    const { nodes, edges } = stepsToGraph([
      tool({ id: 'a' }),
      tool({ id: 'b', after: [] }),
      { id: 'c', name: 'Both', type: 'ai', prompt: 'Use {{a.output}}', after: ['a', 'b', 'a'] },
    ]);
    expect(edges.map((e) => `${e.source}>${e.target}`)).toEqual([
      'start>a',
      'start>b',
      'a>c',
      'b>c',
    ]);
    expect(nodes[3]!.data).toMatchObject({ userMessage: 'Use {{a.output}}' });
  });

  it.each<[string, WorkflowStep[], RegExp]>([
    ['no steps', [], /at least one step/],
    ['the same id twice', [tool({ id: 'a' }), tool({ id: 'a' })], /id of its own/],
    ['an id for a template to misread', [tool({ id: 'a.b' })], /cannot be the id/],
    ['the id of the start', [tool({ id: 'start' })], /cannot be the id/],
    ['a step that is not there', [tool({ after: ['x'] })], /waits for "x"/],
    [
      'a node of the editor',
      [{ name: 'Run', type: 'code' } as unknown as WorkflowStep],
      /tool, ai or approval/,
    ],
  ])('refuses %s', (_, steps, message) => {
    expect(() => stepsToGraph(steps)).toThrow(message);
  });

  it('leaves circles and missing tools to the check of all workflows', () => {
    const circle = stepsToGraph([
      tool({ id: 'a', after: ['b'] }),
      tool({ id: 'b', after: ['a'], tool: undefined }),
    ]);
    expect(validateWorkflow(circle.nodes, circle.edges).length).toBeGreaterThan(1);
  });
});
