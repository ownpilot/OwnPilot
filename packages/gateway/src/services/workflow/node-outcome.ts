/**
 * What a node's result means for the rest of its workflow.
 */

import type {
  NodeResult,
  SwitchNodeData,
  WorkflowEdge,
  WorkflowNode,
} from '../../db/repositories/workflows/index.js';
import { computeSkippedNodes, getDownstreamNodes, getForEachBodyNodes } from './dag-utils.js';

/** The node is finished: a run that goes on does not execute it again. */
export function isSettled(result: NodeResult | undefined): boolean {
  return result?.status === 'success' || result?.status === 'error' || result?.status === 'skipped';
}

export function skippedResult(nodeId: string): NodeResult {
  return { nodeId, status: 'skipped', completedAt: new Date().toISOString() };
}

export function errorResult(nodeId: string, error: string, startedAt = Date.now()): NodeResult {
  return {
    nodeId,
    status: 'error',
    error,
    startedAt: new Date(startedAt).toISOString(),
    completedAt: new Date().toISOString(),
    durationMs: Date.now() - startedAt,
  };
}

/**
 * The nodes that must not run because of this result: everything after a
 * failure, and after a condition or switch the branches that were not taken. A
 * node where a taken branch joins as well still runs. Keep the untaken edges
 * across decisions in the same run or loop iteration.
 */
export function nodesSkippedBy(
  node: WorkflowNode,
  result: NodeResult,
  edges: WorkflowEdge[],
  untaken: WorkflowEdge[],
  continueAfterError = false
): Set<string> {
  if (result.status === 'error') {
    return continueAfterError ? new Set() : getDownstreamNodes(node.id, edges);
  }
  if (result.status !== 'success' || !result.branchTaken) return new Set();

  let branches: string[];
  if (node.type === 'conditionNode') branches = ['true', 'false'];
  else if (node.type === 'switchNode') {
    branches = [...((node.data as SwitchNodeData).cases ?? []).map((c) => c.label), 'default'];
  } else return new Set();

  const notTaken = new Set(branches.filter((branch) => branch !== result.branchTaken));
  for (const edge of edges) {
    if (edge.source === node.id && notTaken.has(edge.sourceHandle ?? '')) untaken.push(edge);
  }
  return computeSkippedNodes(untaken, edges);
}

/** The nodes inside the body of any of these nodes that is a loop. The loop runs them itself. */
export function loopBodyNodes(nodes: Iterable<WorkflowNode>, edges: WorkflowEdge[]): Set<string> {
  const inside = new Set<string>();
  for (const node of nodes) {
    if (node.type !== 'forEachNode') continue;
    for (const id of getForEachBodyNodes(node.id, edges).bodyNodes) inside.add(id);
  }
  return inside;
}
