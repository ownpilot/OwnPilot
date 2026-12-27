import { describe, expect, it } from 'vitest';
import { cleanNodeData } from './node-kinds';

/** What `stepsToGraph()` of the gateway makes when the assistant writes a workflow. */
const NODES = {
  triggerNode: { label: 'Start', triggerType: 'manual' },
  toolNode: {
    label: 'Add',
    toolName: 'core.add_task',
    toolArgs: { title: 't' },
    retryCount: 2,
    timeoutMs: 5000,
  },
  llmNode: {
    label: 'Sum up',
    provider: 'default',
    model: 'default',
    userMessage: 'Sum up\n\n{{add.output}}',
    retryCount: 1,
  },
  approvalNode: { label: 'Go on?', approvalMessage: 'Really?' },
};

describe('a workflow by the assistant in the editor', () => {
  it.each(Object.entries(NODES))('keeps all fields of a %s when it is saved', (type, data) => {
    expect(cleanNodeData(type, data)).toMatchObject(data);
  });
});
