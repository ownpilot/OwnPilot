/**
 * useWorkflowNodes — adds nodes and keeps the trigger of a workflow in sync.
 */

import { useCallback, useMemo } from 'react';
import type { Node } from '@xyflow/react';

import { apiClient, triggersApi } from '../../api';
import { formatToolName } from '../../utils/formatters';
import { initialData, NODE_KINDS } from '../../components/workflows/node-kinds';
import type { TriggerNodeData } from '../../components/workflows/TriggerNode';

interface WorkflowNodesParams {
  nodes: Node[];
  setNodes: React.Dispatch<React.SetStateAction<Node[]>>;
  setSelectedNodeId: (id: string | null) => void;
  setHasUnsavedChanges: (v: boolean) => void;
  nodeIdCounter: React.MutableRefObject<number>;
  pushHistory: () => void;
  updateNodeData: (nodeId: string, data: Record<string, unknown>) => void;
  toast: { warning: (msg: string) => void; success: (msg: string) => void };
}

/** Calculate auto-position for new nodes based on existing layout */
function calcNewNodePosition(nodes: Node[]): { x: number; y: number } {
  let y = 200;
  let x = 400;
  if (nodes.length > 0) {
    const maxY = Math.max(...nodes.map((n) => n.position.y));
    y = maxY + 120;
    const avgX = nodes.reduce((sum, n) => sum + n.position.x, 0) / nodes.length;
    x = Math.round(avgX / 16) * 16;
  }
  return { x, y };
}

export function useWorkflowNodes(params: WorkflowNodesParams) {
  const {
    nodes,
    setNodes,
    setSelectedNodeId,
    setHasUnsavedChanges,
    nodeIdCounter,
    pushHistory,
    updateNodeData,
    toast,
  } = params;

  const hasTriggerNode = useMemo(() => nodes.some((n) => n.type === 'triggerNode'), [nodes]);

  const append = useCallback(
    (type: string, data: Record<string, unknown>) => {
      pushHistory();
      nodeIdCounter.current += 1;
      const id = `node_${nodeIdCounter.current}`;
      const position = type === 'triggerNode' ? { x: 300, y: 50 } : calcNewNodePosition(nodes);
      setNodes((nds) => [...nds, { id, type, position, data }]);
      setSelectedNodeId(id);
      setHasUnsavedChanges(true);
    },
    [nodes, setNodes, nodeIdCounter, pushHistory, setSelectedNodeId, setHasUnsavedChanges]
  );

  const addToolNode = useCallback(
    (toolName: string, description?: string) =>
      append('toolNode', { toolName, toolArgs: {}, label: formatToolName(toolName), description }),
    [append]
  );

  const handleAddNode = useCallback(
    (type: string) => {
      const kind = NODE_KINDS[type];
      if (!kind) return;
      if (kind.single && nodes.some((n) => n.type === type)) {
        toast.warning(`Only one ${kind.label.toLowerCase()} node per workflow`);
        return;
      }
      append(type, initialData(type));
    },
    [append, nodes, toast]
  );

  const syncTrigger = useCallback(
    async (workflowId: string, wfName: string, td: TriggerNodeData, nodeId: string) => {
      const config: Record<string, unknown> = {};
      if (td.triggerType === 'schedule') {
        config.cron = td.cron ?? '0 8 * * *';
        if (td.timezone) config.timezone = td.timezone;
      } else if (td.triggerType === 'event') {
        config.eventType = td.eventType ?? '';
      } else if (td.triggerType === 'condition') {
        config.condition = td.condition ?? '';
        if (td.threshold) config.threshold = td.threshold;
        if (td.checkInterval) config.checkInterval = td.checkInterval;
      } else if (td.triggerType === 'webhook') {
        if (td.webhookPath) config.webhookPath = td.webhookPath;
      }

      const body = {
        name: `Workflow: ${wfName}`,
        type: td.triggerType,
        config,
        action: { type: 'workflow' as const, payload: { workflowId } },
        enabled: true,
      };

      try {
        let triggerId = td.triggerId;
        if (!triggerId) {
          // The node may lack triggerId even though a trigger exists: handleSave persists the
          // nodes before this sync assigns the id, and definition re-apply drops it. Adopt the
          // trigger already linked to this workflow instead of creating a duplicate that would
          // fire it twice.
          try {
            const { triggers } = await triggersApi.list({ limit: '100' });
            triggerId = triggers.find(
              (t) => t.action?.type === 'workflow' && t.action.payload?.workflowId === workflowId
            )?.id;
          } catch {
            // Lookup failure falls back to creating a trigger (previous behaviour).
          }
        }
        if (triggerId) {
          await triggersApi.update(triggerId, body);
          if (triggerId !== td.triggerId) updateNodeData(nodeId, { triggerId });
        } else {
          const created = await apiClient.post<{ id: string }>('/triggers', body);
          updateNodeData(nodeId, { triggerId: created.id });
        }
      } catch {
        // Non-critical -- trigger sync failure shouldn't block save
      }
    },
    [updateNodeData]
  );

  return {
    hasTriggerNode,
    addToolNode,
    syncTrigger,
    handleAddNode,
  };
}
