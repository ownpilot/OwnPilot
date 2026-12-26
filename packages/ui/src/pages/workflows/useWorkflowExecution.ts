/**
 * useWorkflowExecution — save, execute (SSE streaming), cancel, and related
 * helpers for the workflow editor.
 *
 * Trust boundary: generic node-data blobs are narrowed at the workflow API
 * boundary. DB row is the source of truth.
 */

import { useCallback, useRef, useState } from 'react';
import type { Edge, Node } from '@xyflow/react';

import { workflowsApi, triggersApi } from '../../api';
import type { Workflow, WorkflowProgressEvent } from '../../api';
import type { TriggerNodeData } from '../../components/workflows/TriggerNode';
import { serializeWorkflowCanvas } from './workflowPersistence';

interface WorkflowExecutionParams {
  id: string | undefined;
  workflow: Workflow | null;
  nodes: Node[];
  edges: Edge[];
  workflowName: string;
  variables: Record<string, unknown>;
  inputSchema: Array<{
    name: string;
    type: 'string' | 'number' | 'boolean' | 'json';
    required: boolean;
    defaultValue?: string;
    description?: string;
  }>;
  isExecuting: boolean;
  hasUnsavedChanges: boolean;
  setNodes: React.Dispatch<React.SetStateAction<Node[]>>;
  setEdges: React.Dispatch<React.SetStateAction<Edge[]>>;
  setIsSaving: (v: boolean) => void;
  setIsExecuting: (v: boolean) => void;
  setIsDryRun: (v: boolean) => void;
  setHasUnsavedChanges: (v: boolean) => void;
  abortRef: React.MutableRefObject<AbortController | null>;
  updateNodeData: (nodeId: string, data: Record<string, unknown>) => void;
  syncTrigger: (
    workflowId: string,
    wfName: string,
    td: TriggerNodeData,
    nodeId: string
  ) => Promise<string | undefined>;
  toast: {
    success: (msg: string) => void;
    error: (msg: string) => void;
  };
}

export function useWorkflowExecution(params: WorkflowExecutionParams) {
  const {
    id,
    workflow,
    nodes,
    edges,
    workflowName,
    variables,
    inputSchema,
    isExecuting,
    hasUnsavedChanges,
    setNodes,
    setEdges,
    setIsSaving,
    setIsExecuting,
    setIsDryRun,
    setHasUnsavedChanges,
    abortRef,
    updateNodeData,
    syncTrigger,
    toast,
  } = params;

  // ========================================================================
  // Execution progress tracking
  // ========================================================================

  const [executionProgress, setExecutionProgress] = useState<{
    total: number;
    completed: number;
    running: string | null;
    failed: number;
    retries: number;
  } | null>(null);

  // ========================================================================
  // Save
  // ========================================================================

  // A save in flight; concurrent callers (Run during Save, double-clicked Run) join it instead of
  // racing a second save + trigger sync.
  const saveInFlightRef = useRef<Promise<boolean> | null>(null);
  // Trigger id this workflow was linked to at its last save. `workflow` is the row loaded at
  // mount and is not refreshed by in-session saves, so it is only the initial fallback.
  const linkedTriggerRef = useRef<{ workflowId: string; triggerId: string | undefined } | null>(
    null
  );

  const handleSave = useCallback((): Promise<boolean> => {
    if (!id || !workflow) return Promise.resolve(false);
    if (saveInFlightRef.current) return saveInFlightRef.current;

    const save = (async () => {
      setIsSaving(true);
      try {
        const triggerNode = nodes.find((n) => n.type === 'triggerNode');
        const td = triggerNode?.data as TriggerNodeData | undefined;
        const scheduled = !!triggerNode && !!td && td.triggerType !== 'manual';

        const persist = (triggerId: string | undefined) => {
          const persistedNodes = triggerNode
            ? nodes.map((n) =>
                n.id === triggerNode.id ? { ...n, data: { ...n.data, triggerId } } : n
              )
            : nodes;
          const { nodes: wfNodes, edges: wfEdges } = serializeWorkflowCanvas(persistedNodes, edges);
          return workflowsApi.update(id, {
            name: workflowName,
            nodes: wfNodes,
            edges: wfEdges,
            variables,
            inputSchema,
          });
        };

        let previousTriggerId: string | undefined;
        if (linkedTriggerRef.current?.workflowId === id) {
          previousTriggerId = linkedTriggerRef.current.triggerId;
        } else {
          const loaded = workflow.nodes.find((n) => n.type === 'triggerNode')?.data as
            Record<string, unknown> | undefined;
          previousTriggerId = typeof loaded?.triggerId === 'string' ? loaded.triggerId : undefined;
        }

        // A manual node must not keep the id of the trigger deleted below, or re-scheduling it
        // later updates a dead trigger.
        await persist(scheduled ? td.triggerId : undefined);

        // Sync trigger node with trigger system
        let linkedTriggerId: string | undefined;
        if (scheduled) {
          linkedTriggerId = await syncTrigger(id, workflowName, td, triggerNode.id);
          // A newly created/adopted trigger: persist its id so a reload can still unlink it.
          if (linkedTriggerId !== td.triggerId) await persist(linkedTriggerId);
        } else {
          // Manual mode or trigger node removed -- delete the linked trigger
          const unlinkId = td?.triggerId ?? previousTriggerId;
          if (unlinkId) {
            try {
              await triggersApi.delete(unlinkId);
            } catch {
              /* may not exist */
            }
          }
          if (triggerNode && td?.triggerId)
            updateNodeData(triggerNode.id, { triggerId: undefined });
        }
        linkedTriggerRef.current = { workflowId: id, triggerId: linkedTriggerId };

        setHasUnsavedChanges(false);
        toast.success('Workflow saved');
        return true;
      } catch (err) {
        toast.error(err instanceof Error ? err.message : 'Failed to save');
        return false;
      } finally {
        setIsSaving(false);
      }
    })();

    saveInFlightRef.current = save;
    void save.finally(() => {
      if (saveInFlightRef.current === save) saveInFlightRef.current = null;
    });
    return save;
  }, [
    id,
    workflow,
    nodes,
    edges,
    workflowName,
    variables,
    inputSchema,
    toast,
    updateNodeData,
    syncTrigger,
    setIsSaving,
    setHasUnsavedChanges,
  ]);

  // ========================================================================
  // SSE progress event handler
  // ========================================================================

  /** Resolve a node label from the current nodes array */
  const getNodeLabel = useCallback(
    (nodeId: string | undefined): string | null => {
      if (!nodeId) return null;
      const node = nodes.find((n) => n.id === nodeId);
      if (!node) return nodeId;
      const label = (node.data as Record<string, unknown>).label;
      return typeof label === 'string' && label ? label : nodeId;
    },
    [nodes]
  );

  const handleProgressEvent = useCallback(
    (event: WorkflowProgressEvent) => {
      switch (event.type) {
        case 'started':
          setExecutionProgress({
            total: nodes.length,
            completed: 0,
            running: null,
            failed: 0,
            retries: 0,
          });
          break;

        case 'node_start':
          setNodes((nds) =>
            nds.map((n) =>
              n.id === event.nodeId ? { ...n, data: { ...n.data, executionStatus: 'running' } } : n
            )
          );
          setExecutionProgress((prev) =>
            prev ? { ...prev, running: getNodeLabel(event.nodeId) } : null
          );
          break;

        case 'node_complete':
          setNodes((nds) =>
            nds.map((n) =>
              n.id === event.nodeId
                ? {
                    ...n,
                    data: {
                      ...n.data,
                      executionStatus: event.status ?? 'success',
                      executionDuration: event.durationMs,
                      executionOutput: event.output,
                      resolvedArgs: event.resolvedArgs,
                      branchTaken: event.branchTaken,
                    },
                  }
                : n
            )
          );
          setExecutionProgress((prev) =>
            prev ? { ...prev, completed: prev.completed + 1, running: null } : null
          );
          break;

        case 'node_error':
          setNodes((nds) =>
            nds.map((n) =>
              n.id === event.nodeId
                ? {
                    ...n,
                    data: {
                      ...n.data,
                      executionStatus: 'error',
                      executionError: event.error,
                    },
                  }
                : n
            )
          );
          setExecutionProgress((prev) =>
            prev ? { ...prev, failed: prev.failed + 1, running: null } : null
          );
          break;

        case 'node_retry':
          setNodes((nds) =>
            nds.map((n) =>
              n.id === event.nodeId
                ? {
                    ...n,
                    data: {
                      ...n.data,
                      executionStatus: 'running',
                      retryAttempt: event.retryAttempt,
                    },
                  }
                : n
            )
          );
          setExecutionProgress((prev) => (prev ? { ...prev, retries: prev.retries + 1 } : null));
          break;

        case 'foreach_iteration_start':
        case 'foreach_iteration_complete':
          setNodes((nds) =>
            nds.map((n) =>
              n.id === event.nodeId
                ? {
                    ...n,
                    data: {
                      ...n.data,
                      currentIteration: event.iterationIndex,
                      totalIterations: event.iterationTotal,
                    },
                  }
                : n
            )
          );
          break;

        case 'done':
          setExecutionProgress((prev) => (prev ? { ...prev, running: null } : null));
          toast.success(
            event.logStatus === 'completed'
              ? `Workflow completed in ${event.durationMs ? `${(event.durationMs / 1000).toFixed(1)}s` : 'N/A'}`
              : `Workflow ${event.logStatus ?? 'finished'}`
          );
          break;

        case 'error':
          toast.error(event.error ?? 'Execution error');
          break;
      }
    },
    [setNodes, toast, nodes, getNodeLabel]
  );

  // ========================================================================
  // Execute -- SSE stream with real-time node coloring
  // ========================================================================

  const runInFlightRef = useRef(false);

  const handleExecute = useCallback(
    async (dryRun = false) => {
      // The ref closes the window before isExecuting renders (pre-run save in flight), where a
      // second Run click would start a second execution.
      if (!id || isExecuting || runInFlightRef.current) return;
      runInFlightRef.current = true;

      if (hasUnsavedChanges) {
        const saved = await handleSave();
        if (!saved) {
          runInFlightRef.current = false;
          return;
        }
      }

      setIsExecuting(true);
      setIsDryRun(dryRun);

      // Reset all node statuses
      setNodes((nds) =>
        nds.map((n) => ({
          ...n,
          data: {
            ...n.data,
            executionStatus: 'pending',
            executionError: undefined,
            executionDuration: undefined,
            executionOutput: undefined,
            resolvedArgs: undefined,
            branchTaken: undefined,
            currentIteration: undefined,
            totalIterations: undefined,
          },
        }))
      );

      // Animate edges during execution
      setEdges((eds) => eds.map((e) => ({ ...e, animated: true })));

      const abort = new AbortController();
      abortRef.current = abort;

      try {
        const response = await workflowsApi.execute(id, { dryRun, signal: abort.signal });
        const reader = response.body?.getReader();
        if (!reader) throw new Error('No stream available');

        const decoder = new TextDecoder();
        let buffer = '';

        const processLine = (line: string) => {
          if (!line.startsWith('data:')) return;
          const dataStr = line.slice(5).trim();
          if (!dataStr) return;

          let event: WorkflowProgressEvent;
          try {
            event = JSON.parse(dataStr);
          } catch {
            return;
          }

          handleProgressEvent(event);
        };

        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) {
              buffer += decoder.decode();
              if (buffer) {
                for (const line of buffer.split('\n')) processLine(line);
              }
              break;
            }

            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split('\n');
            buffer = lines.pop() ?? '';

            for (const line of lines) processLine(line);
          }
        } finally {
          reader.releaseLock();
        }
      } catch (err) {
        if ((err as Error).name !== 'AbortError') {
          toast.error(err instanceof Error ? err.message : 'Execution failed');
        }
      } finally {
        runInFlightRef.current = false;
        setIsExecuting(false);
        setIsDryRun(false);
        setExecutionProgress(null);
        abortRef.current = null;
        setEdges((eds) => eds.map((e) => ({ ...e, animated: false })));
      }
    },
    [
      id,
      isExecuting,
      hasUnsavedChanges,
      handleSave,
      toast,
      setNodes,
      setEdges,
      setIsExecuting,
      setIsDryRun,
      abortRef,
      handleProgressEvent,
    ]
  );

  const handleCancel = useCallback(async () => {
    if (!id) return;
    abortRef.current?.abort();
    try {
      await workflowsApi.cancel(id);
      toast.success('Execution cancelled');
    } catch {
      // May already be finished
    }
  }, [id, toast, abortRef]);

  return {
    handleSave,
    handleExecute,
    handleCancel,
    executionProgress,
  };
}
