import type { Edge, Node } from '@xyflow/react';

import type { WorkflowEdge, WorkflowNode } from '../../api';
import { cleanNodeData, isRecord } from '../../components/workflows/node-kinds';

/** The nodes and edges as the gateway stores them. */
export function serializeWorkflowCanvas(
  nodes: Node[],
  edges: Edge[]
): { nodes: WorkflowNode[]; edges: WorkflowEdge[] } {
  return {
    nodes: nodes.map((node) => {
      const data = cleanNodeData(node.type, node.data);
      if (node.type === 'schemaValidatorNode' && !isRecord(data.schema)) data.schema = {};
      return { id: node.id, type: node.type || 'toolNode', position: node.position, data };
    }),
    edges: edges.map((edge) => ({
      id: edge.id,
      source: edge.source,
      target: edge.target,
      sourceHandle: edge.sourceHandle ?? undefined,
      targetHandle: edge.targetHandle ?? undefined,
    })),
  };
}
