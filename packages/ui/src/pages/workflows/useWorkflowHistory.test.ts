// @vitest-environment happy-dom

/**
 * useWorkflowHistory — callers push history BEFORE applying an edit (onConnect, updateNodeData,
 * deleteNode, paste/cut, variables). Undo must step back exactly one edit and redo must
 * return to it (round 76, F763: undo used to skip a step and redo never reached the latest edit).
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, createElement, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { Edge, Node } from '@xyflow/react';
import { useWorkflowHistory } from './useWorkflowHistory';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Api = ReturnType<typeof useWorkflowHistory> & {
  nodes: Node[];
  setNodes: (n: Node[]) => void;
  setVariables: (v: Record<string, unknown>) => void;
  variables: Record<string, unknown>;
};

let root: Root | null = null;

afterEach(() => {
  if (root) act(() => root!.unmount());
  root = null;
});

function mount(initial: Node[]) {
  const ref: { current: Api | null } = { current: null };
  function Harness() {
    const [nodes, setNodes] = useState<Node[]>(initial);
    const [edges, setEdges] = useState<Edge[]>([]);
    const [variables, setVariables] = useState<Record<string, unknown>>({});
    const h = useWorkflowHistory({
      nodes,
      edges,
      variables,
      setNodes,
      setEdges,
      setVariables,
      setHasUnsavedChanges: () => {},
    });
    ref.current = { ...h, nodes, setNodes, variables, setVariables };
    return null;
  }
  root = createRoot(document.createElement('div'));
  act(() => root!.render(createElement(Harness)));
  return ref;
}

/** Simulates the editor's load path, which seeds history with the loaded state. */
function seed(ref: { current: Api | null }) {
  act(() => {
    ref.current!.historyRef.current = [{ nodes: ref.current!.nodes, edges: [], variables: {} }];
    ref.current!.historyIndexRef.current = 0;
  });
}

const n = (id: string): Node => ({ id, position: { x: 0, y: 0 }, data: {} });
const ids = (ref: { current: Api | null }) => ref.current!.nodes.map((x) => x.id).join(',');

function edit(ref: { current: Api | null }, next: string[], pushes = 1) {
  act(() => {
    for (let i = 0; i < pushes; i++) ref.current!.pushHistory();
    ref.current!.setNodes(next.map(n));
  });
}

const undo = (ref: { current: Api | null }) => act(() => ref.current!.undo());
const redo = (ref: { current: Api | null }) => act(() => ref.current!.redo());

describe('useWorkflowHistory', () => {
  it('undoes edits of one field that follow each other as one step', () => {
    vi.useFakeTimers();
    const ref = mount([n('a')]);
    seed(ref);
    const type = (next: string, group: string) =>
      act(() => {
        ref.current!.pushHistory(group);
        ref.current!.setNodes([n(next)]);
      });
    type('b', 'label');
    vi.advanceTimersByTime(900);
    type('bc', 'label');
    vi.advanceTimersByTime(900);
    type('bcd', 'label');
    type('x', 'other field');
    vi.advanceTimersByTime(1100);
    type('y', 'other field');

    undo(ref);
    expect(ids(ref)).toBe('x');
    undo(ref);
    expect(ids(ref)).toBe('bcd');
    undo(ref);
    expect(ids(ref)).toBe('a');
    redo(ref);
    expect(ids(ref)).toBe('bcd');
    type('z', 'label');
    undo(ref);
    expect(ids(ref)).toBe('bcd');
    vi.useRealTimers();
  });

  it('undo steps back exactly one edit at a time and redo walks forward again', () => {
    const ref = mount([n('t')]);
    seed(ref);
    edit(ref, ['t', 'a']);
    edit(ref, ['t', 'a', 'b']);

    undo(ref);
    expect(ids(ref)).toBe('t,a');
    undo(ref);
    expect(ids(ref)).toBe('t');
    undo(ref); // nothing older than the loaded state
    expect(ids(ref)).toBe('t');

    redo(ref);
    expect(ids(ref)).toBe('t,a');
    redo(ref);
    expect(ids(ref)).toBe('t,a,b');
    redo(ref); // nothing newer
    expect(ids(ref)).toBe('t,a,b');
  });

  it('a new edit after undo discards the redo states', () => {
    const ref = mount([n('t')]);
    seed(ref);
    edit(ref, ['t', 'a']);
    edit(ref, ['t', 'a', 'b']);
    undo(ref);
    edit(ref, ['t', 'a', 'c']);

    redo(ref);
    expect(ids(ref)).toBe('t,a,c');
    undo(ref);
    expect(ids(ref)).toBe('t,a');
    redo(ref);
    expect(ids(ref)).toBe('t,a,c');
  });

  it('several pushes for one action (node + edge removal) form a single undo step', () => {
    const ref = mount([n('t')]);
    seed(ref);
    edit(ref, ['t', 'a']);
    edit(ref, ['t'], 2);

    undo(ref);
    expect(ids(ref)).toBe('t,a');
  });

  it('works without a seeded history (first edit is undoable back to the start)', () => {
    const ref = mount([]);
    edit(ref, ['a']);
    undo(ref);
    expect(ids(ref)).toBe('');
    redo(ref);
    expect(ids(ref)).toBe('a');
  });

  it('restores variables changed between pushes', () => {
    const ref = mount([n('t')]);
    seed(ref);
    act(() => {
      ref.current!.pushHistory();
      ref.current!.setVariables({ city: 'Izmir' });
    });
    undo(ref);
    expect(ref.current!.variables).toEqual({});
    redo(ref);
    expect(ref.current!.variables).toEqual({ city: 'Izmir' });
  });
});
