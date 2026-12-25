/**
 * Every registered node type must have an entry in the dispatcher. A type
 * without one used to run as a tool node, with `node.data.toolName` undefined;
 * that happened to `clawNode` and to `transformerNode`.
 */

import { describe, it, expect, vi } from 'vitest';
import { WORKFLOW_NODE_TYPES, SYNC_ONLY_NODE_TYPES } from './node-types.js';

const mockExecuteNode = vi.hoisted(() => vi.fn());
vi.mock('./node-executors.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  executeNode: mockExecuteNode,
}));

const { canDispatch, dispatchNode } = await import('./workflow-dispatch.js');

/** A trigger starts the workflow and an error handler is told of a failure: neither is run. */
const NOT_RUN = ['triggerNode', 'errorHandlerNode'];

describe('node-types', () => {
  it('sync-only types are all registered types', () => {
    for (const type of SYNC_ONLY_NODE_TYPES) {
      expect(WORKFLOW_NODE_TYPES.has(type), `${type} is sync-only but not registered`).toBe(true);
    }
  });

  it('has a dispatcher entry for every registered type that is run', () => {
    expect([...WORKFLOW_NODE_TYPES].filter((type) => !canDispatch(type)).sort()).toEqual(
      [...NOT_RUN].sort()
    );
  });

  it.each(['evilNode', 'constructor', ...NOT_RUN])(
    'refuses to run a %s as a tool',
    async (type) => {
      const result = await dispatchNode({
        node: { id: 'n1', type, data: { toolName: 'delete_everything' } },
        nodeOutputs: {},
        workflow: { variables: {}, edges: [] },
      } as never);

      expect(result.status).toBe('error');
      expect(result.error).toContain('Unknown node type');
      expect(mockExecuteNode).not.toHaveBeenCalled();
    }
  );
});
