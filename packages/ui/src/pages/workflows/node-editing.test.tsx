// @vitest-environment happy-dom

/** The config panel, the canvas and the undo history together, without mocks between them. */

import { act, createElement, useState } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ReactFlowProvider, type Edge, type Node } from '@xyflow/react';
import { NodeConfigPanel } from '../../components/workflows/NodeConfigPanel';
import { cleanup, render } from '../../test-harness';
import { useWorkflowCanvas } from './useWorkflowCanvas';
import { useWorkflowHistory } from './useWorkflowHistory';

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function openEditor(node: Node, initialEdges: Edge[] = []) {
  const now = {} as { nodes: Node[]; edges: Edge[]; undo: () => void };
  function Editor() {
    const [nodes, setNodes] = useState([node]);
    const [edges, setEdges] = useState(initialEdges);
    const history = useWorkflowHistory({
      nodes,
      edges,
      variables: {},
      setNodes,
      setEdges,
      setVariables: () => {},
      setHasUnsavedChanges: () => {},
    });
    const canvas = useWorkflowCanvas({
      nodes,
      edges,
      setNodes,
      setEdges,
      onNodesChange: () => {},
      onEdgesChange: () => {},
      setSelectedNodeId: () => {},
      setHasUnsavedChanges: () => {},
      nodeIdCounter: { current: 1 },
      pushHistory: history.pushHistory,
    });
    Object.assign(now, { nodes, edges, undo: history.undo });
    return createElement(NodeConfigPanel, {
      node: nodes[0]!,
      upstreamNodes: [],
      onUpdate: canvas.updateNodeData,
      onDelete: canvas.deleteNode,
      onClose: () => {},
    });
  }
  const container = render(createElement(ReactFlowProvider, null, createElement(Editor)));
  const type = (selector: string, value: string) => {
    const field = container.querySelector<HTMLTextAreaElement>(selector)!;
    act(() => {
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')!.set!.call(
        field,
        value
      );
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    vi.advanceTimersByTime(200);
  };
  return { now, type, container, undo: () => act(() => now.undo()) };
}

it('undoes what was typed into a field in one step', () => {
  const node: Node = {
    id: 'n1',
    type: 'codeNode',
    position: { x: 0, y: 0 },
    data: { label: 'Code', code: 'x' },
  };
  const editor = openEditor(node);
  for (const code of ['xa', 'xab', 'xabc']) editor.type('textarea', code);
  expect(editor.now.nodes[0]!.data).toMatchObject({ label: 'Code', code: 'xabc' });
  editor.undo();
  expect(editor.now.nodes[0]!.data.code).toBe('x');
  expect(editor.container.querySelector('textarea')!.value).toBe('x');
});

it('keeps the edge of a switch case that gets a new label', () => {
  const editor = openEditor(
    {
      id: 'n1',
      type: 'switchNode',
      position: { x: 0, y: 0 },
      data: { cases: [{ label: 'a', value: '1' }] },
    },
    [{ id: 'e1', source: 'n1', target: 'n2', sourceHandle: 'a' }]
  );
  editor.type('[placeholder="Label"]', 'ab');
  editor.type('[placeholder="Label"]', 'abc');
  expect(editor.now.edges).toMatchObject([{ id: 'e1', sourceHandle: 'abc' }]);
});
