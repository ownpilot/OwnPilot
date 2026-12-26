/**
 * What makes a workflow runnable, beyond the shape that the Zod schema checks:
 * complete nodes, edges that lead somewhere, and no cycle.
 */

import { detectCycle, type ValidationEdge, type ValidationNode } from './dag-utils.js';
import { WORKFLOW_NODE_TYPES } from './node-types.js';

const MAX_NODES = 500;
const MAX_RETRIES = 5;
const MAX_TIMEOUT_MS = 300_000;
/** A claw node waits for the whole run of an autonomous agent. */
const MAX_CLAW_TIMEOUT_MS = 86_400_000;

/** Names that templates use for something else. */
const RESERVED_ALIASES = new Set(['variables', 'workflow', 'trigger', 'webhook']);

type NodeData = Record<string, unknown>;

interface NodeRule {
  label: string;
  required?: string[];
  /** Fields that take only these values, when they are set */
  oneOf?: Record<string, string[]>;
  /** What the lists above cannot say; the messages go after the name of the node */
  check?: (data: NodeData) => string[];
}

const NODE_RULES: Record<string, NodeRule> = {
  // provider and model are optional: the executor takes the defaults of the user
  llmNode: { label: 'LLM', required: ['userMessage'] },
  conditionNode: { label: 'Condition', required: ['expression'] },
  codeNode: { label: 'Code', required: ['language', 'code'] },
  transformerNode: { label: 'Transformer', required: ['expression'] },
  forEachNode: { label: 'ForEach', required: ['arrayExpression'] },
  httpRequestNode: { label: 'HTTP Request', required: ['method', 'url'] },
  delayNode: { label: 'Delay', required: ['duration', 'unit'] },
  switchNode: {
    label: 'Switch',
    required: ['expression'],
    check: ({ cases }) => checkSwitchCases(cases),
  },
  toolNode: { label: 'Tool', required: ['toolName'] },
  subWorkflowNode: {
    label: 'Sub-workflow',
    check: (data) => (data.subWorkflowId ? [] : ['Sub-workflow node requires a target workflow']),
  },
  notificationNode: { label: 'Notification', required: ['message'] },
  parallelNode: {
    label: 'Parallel',
    check: ({ branchCount }) =>
      typeof branchCount === 'number' && branchCount >= 2
        ? []
        : ['Parallel node requires "branchCount" >= 2'],
  },
  dataStoreNode: {
    label: 'DataStore',
    required: ['operation'],
    oneOf: { operation: ['get', 'set', 'delete', 'list', 'has'] },
    check: ({ operation, key }) =>
      operation === 'list' || key ? [] : ['DataStore node requires "key"'],
  },
  schemaValidatorNode: {
    label: 'SchemaValidator',
    check: ({ schema }) =>
      schema && typeof schema === 'object'
        ? []
        : ['SchemaValidator node requires "schema" (object)'],
  },
  filterNode: { label: 'Filter', required: ['arrayExpression', 'condition'] },
  mapNode: { label: 'Map', required: ['arrayExpression', 'expression'] },
  aggregateNode: {
    label: 'Aggregate',
    required: ['arrayExpression', 'operation'],
    oneOf: { operation: ['sum', 'count', 'avg', 'min', 'max', 'groupBy', 'flatten', 'unique'] },
  },
  clawNode: {
    label: 'Claw',
    required: ['name', 'mission'],
    oneOf: {
      mode: ['single-shot', 'continuous', 'interval', 'event'],
      sandbox: ['auto', 'docker', 'local'],
    },
  },
};

/** Returns what is wrong, one message each; empty when the workflow can run. */
export function validateWorkflow(
  nodes: readonly { id: string; type: string; data: object }[],
  edges: readonly ValidationEdge[]
): string[] {
  const list = nodes.map(({ id, type, data }) => ({ id, type, data: { ...data } }));
  const cycle = detectCycle(list, [...edges]);
  return [
    ...checkCounts(list),
    ...list.flatMap(checkNode),
    ...checkEdges(list, edges),
    ...checkAliases(list),
    ...(cycle ? [cycle] : []),
  ];
}

function checkCounts(nodes: ValidationNode[]): string[] {
  const errors: string[] = [];
  if (nodes.length > MAX_NODES) {
    errors.push(`Workflow exceeds maximum node count (${nodes.length}/${MAX_NODES})`);
  }
  for (const [type, label] of [
    ['triggerNode', 'trigger'],
    ['errorHandlerNode', 'error handler'],
  ]) {
    const count = nodes.filter((node) => node.type === type).length;
    if (count > 1) errors.push(`Only one ${label} node allowed (found ${count})`);
  }
  return errors;
}

function checkNode({ id, type, data }: ValidationNode): string[] {
  if (type && !WORKFLOW_NODE_TYPES.has(type)) return [`Node "${id}": Unknown node type "${type}"`];

  const { label, required = [], oneOf = {}, check } = NODE_RULES[type] ?? { label: type };
  const errors = required
    .filter((field) => !data[field])
    .map((field) => `${label} node requires "${field}"`);
  for (const [field, values] of Object.entries(oneOf)) {
    const value = data[field];
    const isMissing = value == null || (required.includes(field) && !value);
    if (!isMissing && !(values as unknown[]).includes(value)) {
      errors.push(`${label} node has invalid "${field}"`);
    }
  }
  if (check) errors.push(...check(data));

  const { retryCount, timeoutMs } = data;
  if (isOutside(retryCount, MAX_RETRIES)) {
    errors.push(`retryCount must be between 0 and ${MAX_RETRIES}`);
  }
  const maxTimeout = type === 'clawNode' ? MAX_CLAW_TIMEOUT_MS : MAX_TIMEOUT_MS;
  if (isOutside(timeoutMs, maxTimeout)) {
    errors.push(`timeoutMs must be between 0 and ${maxTimeout}`);
  }
  return errors.map((error) => `Node "${id}": ${error}`);
}

function isOutside(value: unknown, max: number): boolean {
  return typeof value === 'number' && (value < 0 || value > max);
}

function checkSwitchCases(cases: unknown): string[] {
  if (!Array.isArray(cases) || cases.length === 0) {
    return ['Switch node requires at least one case'];
  }
  const labels = caseLabels(cases);
  return labels.flatMap((label, index) => {
    if (!label) return [`Switch case ${index + 1} requires "label"`];
    const errors: string[] = [];
    if (label.length > 100) errors.push(`Switch case "${label}" label is too long`);
    if (label.toLowerCase() === 'default') {
      errors.push('Switch case label "default" is reserved');
    }
    if (labels.indexOf(label) < index) errors.push(`Switch case label "${label}" is duplicated`);
    return errors;
  });
}

function caseLabels(cases: unknown): string[] {
  if (!Array.isArray(cases)) return [];
  return cases.map((item: { label?: unknown } | null) => String(item?.label ?? '').trim());
}

/** The exits of a node that branches, with the way to say so in a message. */
function exitsOf({ type, data }: ValidationNode): { handles: string[]; hint: string } | null {
  switch (type) {
    case 'conditionNode':
      return { handles: ['true', 'false'], hint: '"true" or "false"' };
    case 'forEachNode':
      return { handles: ['each', 'done'], hint: '"each" or "done"' };
    case 'switchNode':
      return { handles: [...caseLabels(data.cases), 'default'], hint: 'a case label or "default"' };
    case 'parallelNode': {
      const count = Math.min(Number(data.branchCount) || 2, MAX_NODES);
      return {
        handles: Array.from({ length: count }, (_, index) => `branch-${index}`),
        hint: `"branch-0" to "branch-${count - 1}"`,
      };
    }
    default:
      return null;
  }
}

function checkEdges(nodes: ValidationNode[], edges: readonly ValidationEdge[]): string[] {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  return edges.flatMap(({ source, target, sourceHandle }) => {
    const errors: string[] = [];
    const node = byId.get(source);
    if (!node) errors.push(`Edge source "${source}" references non-existent node`);
    if (!byId.has(target)) errors.push(`Edge target "${target}" references non-existent node`);

    const exits = node && exitsOf(node);
    if (!exits) return errors;
    const kind = node.type.replace(/Node$/, '');
    if (!sourceHandle) {
      errors.push(`Edge from "${source}" (${node.type}) requires a sourceHandle`);
    } else if (!exits.handles.includes(sourceHandle)) {
      errors.push(
        `Edge from ${kind} "${source}" has invalid sourceHandle "${sourceHandle}" (must be ${exits.hint})`
      );
    }
    return errors;
  });
}

function checkAliases(nodes: ValidationNode[]): string[] {
  const errors: string[] = [];
  const owners = new Map<string, string>();
  for (const { id, data } of nodes) {
    const alias = typeof data.outputAlias === 'string' ? data.outputAlias.trim() : '';
    if (!alias) continue;
    const owner = owners.get(alias);
    if (RESERVED_ALIASES.has(alias)) {
      errors.push(`Node "${id}": Output alias "${alias}" is a reserved word`);
    } else if (!/^[a-zA-Z_]\w*$/.test(alias)) {
      errors.push(
        `Node "${id}": Output alias "${alias}" must be a valid identifier (letters, digits, underscores)`
      );
    } else if (owner) {
      errors.push(`Duplicate output alias "${alias}" on nodes "${owner}" and "${id}"`);
    } else {
      owners.set(alias, id);
    }
  }
  return errors;
}
