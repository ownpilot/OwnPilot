/**
 * useWorkflowHistory — undo/redo history management for the workflow editor.
 *
 * Callers invoke pushHistory() BEFORE applying a change, so the snapshot it takes is the
 * pre-change state and the post-change "present" is not recorded yet. `pendingRef` tracks that:
 * while it is set, history[index] is the state just before the latest edit; the present is
 * recorded lazily (on the next push, or by undo() so redo can return to it).
 */

import { useCallback, useRef } from 'react';
import type { Edge, Node } from '@xyflow/react';

const MAX_HISTORY = 50;
/** Edits of one group that follow each other faster than this are one undo step. */
const GROUP_MS = 1000;

type HistorySnapshot = { nodes: Node[]; edges: Edge[]; variables: Record<string, unknown> };

interface WorkflowHistoryParams {
  nodes: Node[];
  edges: Edge[];
  variables: Record<string, unknown>;
  setNodes: (nodes: Node[]) => void;
  setEdges: (edges: Edge[]) => void;
  setVariables: (vars: Record<string, unknown>) => void;
  setHasUnsavedChanges: (v: boolean) => void;
}

export function useWorkflowHistory(params: WorkflowHistoryParams) {
  const { nodes, edges, variables, setNodes, setEdges, setVariables, setHasUnsavedChanges } =
    params;

  const historyRef = useRef<HistorySnapshot[]>([]);
  const historyIndexRef = useRef(-1);
  const skipHistoryRef = useRef(false);
  // Set by pushHistory(): `history` is the array that has an unrecorded edit on top of
  // history[index] (compared by identity, so an external reset — the editor assigns
  // historyRef.current on load — clears it); `base` holds the pre-edit state references.
  const pendingRef = useRef<{
    history: HistorySnapshot[];
    base: Pick<HistorySnapshot, 'nodes' | 'edges' | 'variables'>;
    group?: string;
    at: number;
  } | null>(null);

  const snapshotCurrent = useCallback(
    (): HistorySnapshot => ({
      nodes: nodes.map((n) => ({ ...n, data: { ...n.data } })),
      edges: edges.map((e) => ({ ...e })),
      variables: { ...variables },
    }),
    [nodes, edges, variables]
  );

  /** Append the current state after history[index], dropping any redo states. */
  const recordCurrent = useCallback(() => {
    historyRef.current = historyRef.current.slice(0, historyIndexRef.current + 1);
    historyRef.current.push(snapshotCurrent());
    if (historyRef.current.length > MAX_HISTORY) {
      historyRef.current.shift();
    }
    historyIndexRef.current = historyRef.current.length - 1;
  }, [snapshotCurrent]);

  const restore = useCallback(
    (snapshot: HistorySnapshot) => {
      skipHistoryRef.current = true;
      setNodes(snapshot.nodes);
      setEdges(snapshot.edges);
      setVariables(snapshot.variables);
      setHasUnsavedChanges(true);
      skipHistoryRef.current = false;
    },
    [setNodes, setEdges, setVariables, setHasUnsavedChanges]
  );

  /** 'none' | 'unchanged' (pushed, nothing applied yet) | 'changed' (present not recorded) */
  const pendingState = useCallback((): 'none' | 'unchanged' | 'changed' => {
    const pending = pendingRef.current;
    if (!pending || pending.history !== historyRef.current) return 'none';
    const { base } = pending;
    return base.nodes === nodes && base.edges === edges && base.variables === variables
      ? 'unchanged'
      : 'changed';
  }, [nodes, edges, variables]);

  const pushHistory = useCallback(
    (group?: string) => {
      if (skipHistoryRef.current) return;
      const state = pendingState();
      if (state === 'unchanged') return; // several pushes for one action (e.g. node + edge removal)
      const last = pendingRef.current;
      if (
        state === 'changed' &&
        group &&
        last?.group === group &&
        Date.now() - last.at < GROUP_MS
      ) {
        last.at = Date.now(); // the next letter of the same field
        return;
      }
      if (state === 'changed' || historyIndexRef.current < 0) {
        // The current state is not in history yet (it is the result of the previous edit,
        // or there is no history at all) — record it as the state this edit can undo to.
        recordCurrent();
      } else {
        // history[index] already is the current state; just drop the redo states.
        historyRef.current = historyRef.current.slice(0, historyIndexRef.current + 1);
      }
      pendingRef.current = {
        history: historyRef.current,
        base: { nodes, edges, variables },
        group,
        at: Date.now(),
      };
    },
    [pendingState, recordCurrent, nodes, edges, variables]
  );

  const undo = useCallback(() => {
    // Record the present first so redo can come back to it.
    if (pendingState() === 'changed') recordCurrent();
    pendingRef.current = null;
    if (historyIndexRef.current <= 0) return;
    historyIndexRef.current -= 1;
    restore(historyRef.current[historyIndexRef.current]!);
  }, [pendingState, recordCurrent, restore]);

  const redo = useCallback(() => {
    // pushHistory() discarded the redo states for the edit that followed the last undo.
    if (pendingState() !== 'none') return;
    if (historyIndexRef.current >= historyRef.current.length - 1) return;
    historyIndexRef.current += 1;
    restore(historyRef.current[historyIndexRef.current]!);
  }, [pendingState, restore]);

  return {
    historyRef,
    historyIndexRef,
    pushHistory,
    undo,
    redo,
  };
}
