// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReactFlowProps } from '@xyflow/react';
import { cleanup, hasText, render } from '../../test-harness';

const flow = vi.hoisted(() => ({ props: {} as Record<string, unknown> }));
vi.mock('@xyflow/react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@xyflow/react')>()),
  ReactFlow: (props: ReactFlowProps) => {
    flow.props = { ...props };
    return null;
  },
}));

const { WorkflowCanvas } = await import('./WorkflowCanvas');

const show = (isExecuting: boolean) =>
  render(
    <WorkflowCanvas
      nodes={[]}
      edges={[]}
      isExecuting={isExecuting}
      onNodesChange={vi.fn()}
      onEdgesChange={vi.fn()}
      onConnect={vi.fn()}
      isValidConnection={() => true}
      onNodeClick={vi.fn()}
      onPaneClick={vi.fn()}
      onDragOver={vi.fn()}
      onDrop={vi.fn()}
    />
  );

describe('WorkflowCanvas', () => {
  afterEach(cleanup);

  it('does not follow the color scheme of the system, and says how to start', () => {
    const page = show(false);
    expect(flow.props.forceColorMode).toBe('light');
    expect(flow.props.nodesDraggable).toBe(true);
    expect(hasText(page, 'Drag tools from the left panel')).toBe(true);
  });

  it('cannot be changed during a run', () => {
    show(true);
    expect(flow.props).toMatchObject({
      nodesDraggable: false,
      nodesConnectable: false,
      deleteKeyCode: null,
    });
  });
});
