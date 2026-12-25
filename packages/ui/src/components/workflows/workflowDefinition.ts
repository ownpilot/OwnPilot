/**
 * The portable form of a workflow: what the copilot reads and writes and what a .workflow.json
 * file holds. Its nodes are flat, with short type names.
 */

import type { Edge, Node } from '@xyflow/react';
import { formatToolName } from '../../utils/formatters';
import {
  cleanNodeData,
  httpAuthFields,
  isRecord,
  kindOf,
  nodeTypeOf,
  type NodeData,
} from './node-kinds';

export interface WorkflowDefinition {
  name: string;
  nodes: Record<string, unknown>[];
  edges: Array<{ source: string; target: string; sourceHandle?: string; targetHandle?: string }>;
  variables?: Record<string, unknown>;
}

function isWorkflowDefinitionEdge(value: unknown): value is WorkflowDefinition['edges'][number] {
  return (
    isRecord(value) &&
    typeof value.source === 'string' &&
    typeof value.target === 'string' &&
    (value.sourceHandle === undefined || typeof value.sourceHandle === 'string') &&
    (value.targetHandle === undefined || typeof value.targetHandle === 'string')
  );
}

export function parseWorkflowDefinition(value: Record<string, unknown>): WorkflowDefinition | null {
  if (!Array.isArray(value.nodes)) return null;

  return {
    name: typeof value.name === 'string' ? value.name : '',
    nodes: value.nodes.filter(isRecord),
    edges: Array.isArray(value.edges) ? value.edges.filter(isWorkflowDefinitionEdge) : [],
    ...(isRecord(value.variables) ? { variables: value.variables } : {}),
  };
}

/** Only says where the secret is. */
const isTemplate = (value: unknown) => String(value).includes('{{');

function withoutSecret(auth: NodeData): NodeData {
  return Object.fromEntries(
    Object.entries(auth).filter(
      ([key, value]) => !['token', 'password'].includes(key) || isTemplate(value)
    )
  );
}

function defineNode(node: Node): NodeData {
  const { short, hidden = [] } = kindOf(node.type);
  const { toolName, toolArgs, auth, ...data } = cleanNodeData(node.type, node.data);
  for (const key of hidden) delete data[key];
  return {
    id: node.id,
    position: { x: Math.round(node.position.x), y: Math.round(node.position.y) },
    ...(short ? { type: short } : { tool: toolName }),
    ...data,
    ...(isRecord(auth) ? { auth: withoutSecret(auth) } : {}),
    ...(isRecord(toolArgs) && Object.keys(toolArgs).length > 0 ? { args: toolArgs } : {}),
  };
}

export function buildWorkflowDefinition(
  name: string,
  nodes: Node[],
  edges: Edge[] = [],
  variables?: Record<string, unknown>
): WorkflowDefinition {
  return {
    name,
    nodes: nodes.map(defineNode),
    edges: edges.map((edge) => ({
      source: edge.source,
      target: edge.target,
      ...(edge.sourceHandle ? { sourceHandle: edge.sourceHandle } : {}),
      ...(edge.targetHandle ? { targetHandle: edge.targetHandle } : {}),
    })),
    ...(variables && Object.keys(variables).length > 0 ? { variables } : {}),
  };
}

/** The highest N of the `node_N` ids, so that a new node gets a free one. */
export function maxNodeNumber(nodes: Array<{ id?: unknown }>): number {
  return Math.max(
    0,
    ...nodes.map(({ id }) => parseInt(String(id ?? '').replace('node_', ''), 10) || 0)
  );
}

/**
 * The nodes and edges of a definition. A second trigger is dropped. A node of an unknown `type`
 * without a `tool` is dropped too and named in `skippedNodes`, instead of becoming a broken tool
 * node.
 */
export function convertDefinitionToReactFlow(
  definition: WorkflowDefinition,
  availableToolNames?: string[]
): { nodes: Node[]; edges: Edge[]; skippedNodes: string[] } {
  const resolveToolName = buildToolNameResolver(availableToolNames);
  const skippedNodes: string[] = [];
  let lastNumber = maxNodeNumber(definition.nodes);
  let hasTrigger = false;
  const nodes: Node[] = [];

  for (const def of definition.nodes) {
    const type = nodeTypeOf(def.type) ?? (def.tool != null ? 'toolNode' : undefined);
    if (!type) {
      skippedNodes.push(`${(def.id as string) ?? '?'} (${(def.type as string) ?? 'no type'})`);
      continue;
    }
    if (type === 'triggerNode') {
      if (hasTrigger) continue;
      hasTrigger = true;
    }
    nodes.push({
      id: (def.id as string) || `node_${++lastNumber}`,
      type,
      position: (def.position as { x: number; y: number }) || { x: 300, y: 100 },
      data: cleanNodeData(type, importedData(type, def, resolveToolName)),
    });
  }

  const ids = new Set(nodes.map((node) => node.id));
  const edges = definition.edges
    .filter((edge) => ids.has(edge.source) && ids.has(edge.target))
    .map((edge, i) => ({
      id: `edge_${edge.source}_${edge.target}_${i}`,
      source: edge.source,
      target: edge.target,
      ...(edge.sourceHandle ? { sourceHandle: edge.sourceHandle } : {}),
      ...(edge.targetHandle ? { targetHandle: edge.targetHandle } : {}),
    }));

  return { nodes, edges, skippedNodes };
}

/** The fields of a definition node under the names, and in the shapes, the editor uses. */
function importedData(
  type: string,
  { ...def }: NodeData,
  resolveToolName: (name: string) => string
): NodeData {
  // Never from outside: a trigger id of another workflow would take over its trigger.
  for (const key of kindOf(type).hidden ?? []) delete def[key];
  if (type === 'toolNode') {
    const toolName = resolveToolName((def.tool as string) || 'unknown_tool');
    const label = def.label || formatToolName(toolName);
    return { ...def, label, toolName, toolArgs: def.args ?? {} };
  }
  if (type === 'llmNode') {
    // An empty provider or model is the default one of the user.
    const orEmpty = (value: unknown) => (value === 'default' ? '' : value);
    return { ...def, provider: orEmpty(def.provider), model: orEmpty(def.model) };
  }
  if (type === 'httpRequestNode') return { ...def, ...httpAuthFields(def.auth) };
  return def;
}

/** Where the secrets of a node go, or undefined when a template decides it. */
function secretTarget({ type, data }: Node): unknown {
  if (type === 'llmNode') return data.provider;
  if (type === 'triggerNode') return data.triggerType;
  // The scheme and host. What a template becomes is up to the other nodes, variables included: a
  // ForEach node can give its item the name of one.
  const host = /^[^/]*\/\/[^/?#]*|^[^/?#]*/.exec(String(data.url))![0];
  return isTemplate(host) ? undefined : `${data.authType} ${host}`;
}

/** The labels of the HTTP nodes whose auth has no secret. */
export function nodesWithoutSecret(nodes: Node[]): string[] {
  return nodes
    .filter(({ data }) =>
      data.authType === 'basic'
        ? !data.authPassword
        : ['bearer', 'apiKey'].includes(String(data.authType)) && !data.authToken
    )
    .map((node) => String(node.data.label));
}

/**
 * Definitions leave out the hidden fields, such as keys. The copilot answers with a definition of
 * the same workflow, so this gives the nodes that are still there their hidden fields back.
 */
export function restoreHiddenFields(nodes: Node[], previous: Node[]): Node[] {
  const before = new Map(previous.map((node) => [node.id, node]));
  return nodes.map((node) => {
    const old = before.get(node.id);
    const { hidden } = kindOf(node.type);
    if (!old || !hidden || old.type !== node.type) return node;
    const oldData = cleanNodeData(old.type, { ...httpAuthFields(old.data.auth), ...old.data });
    const target = secretTarget({ ...old, data: oldData });
    if (target === undefined || target !== secretTarget(node)) return node;
    const data = { ...node.data };
    for (const key of hidden) {
      // The copilot did not see the old secret, so a new one that is no template is made up.
      const madeUp =
        ['authToken', 'authPassword'].includes(key) &&
        !isTemplate(oldData[key]) &&
        !isTemplate(data[key]);
      if (oldData[key] != null && (data[key] == null || madeUp)) data[key] = oldData[key];
    }
    return { ...node, data: cleanNodeData(node.type, data) };
  });
}

/**
 * Build a tool name resolver that fixes AI-generated names with missing dots.
 * e.g. "mcpgithublist_repositories" → "mcp.github.list_repositories"
 */
function buildToolNameResolver(availableToolNames?: string[]): (name: string) => string {
  if (!availableToolNames || availableToolNames.length === 0) {
    return (name) => name;
  }

  // Build a lookup: normalized (dots removed, lowercased) → original name
  const normalizedMap = new Map<string, string>();
  for (const toolName of availableToolNames) {
    const normalized = toolName.replace(/\./g, '').toLowerCase();
    normalizedMap.set(normalized, toolName);
  }

  // Also index by base name (last segment after dot) for partial matches
  const baseNameMap = new Map<string, string>();
  for (const toolName of availableToolNames) {
    const dot = toolName.lastIndexOf('.');
    const baseName = dot >= 0 ? toolName.substring(dot + 1) : toolName;
    // Only use base name if unambiguous (no duplicates)
    if (baseNameMap.has(baseName)) {
      baseNameMap.set(baseName, ''); // Mark as ambiguous
    } else {
      baseNameMap.set(baseName, toolName);
    }
  }

  return (name: string): string => {
    // Exact match — name is already correct
    if (availableToolNames.includes(name)) return name;

    // Try normalized match (removes dots and lowercases)
    const normalized = name.replace(/\./g, '').toLowerCase();
    const match = normalizedMap.get(normalized);
    if (match) return match;

    // Try base name match (e.g. "list_repositories" → "mcp.github.list_repositories")
    const baseMatch = baseNameMap.get(name);
    if (baseMatch) return baseMatch;

    // No resolution found — return as-is
    return name;
  };
}
