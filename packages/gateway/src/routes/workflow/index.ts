/**
 * Workflow Routes
 *
 * CRUD + execution endpoints for visual DAG tool pipelines.
 * Execution streams progress via SSE for real-time node visualization.
 *
 * Trust boundary: Workflow execution results are typed at the boundary; the casts below adapt stored node-data blobs to the typed node config. The DB row is the source of truth.
 */

import { Hono } from 'hono';
import { z } from 'zod';
import { streamSSE } from 'hono/streaming';
import { silentCatch } from '@ownpilot/core/utils';
import { ERROR_CODES } from '../error-codes.js';
import {
  apiResponse,
  apiError,
  notFoundError,
  parseJsonBody,
  getErrorMessage,
} from '../helpers.js';
import { LOCAL_OWNER_ID } from '../../config/defaults.js';
import { sanitizeId, safeKeyCompare } from '../../utils/common.js';
import { createWorkflowsRepository } from '../../db/repositories/workflows/index.js';
import { createWorkflowApprovalsRepository } from '../../db/repositories/workflows/approvals.js';
import { topologicalSort, getWorkflowService } from '../../services/workflow/index.js';
import { WORKFLOW_NODE_TYPES } from '../../services/workflow/node-types.js';
import {
  detectCycle,
  type ValidationNode,
  type ValidationEdge,
} from '../../services/workflow/dag-utils.js';

import { wsGateway } from '../../ws/server.js';
import { validateBody } from '../../middleware/validation.js';
import { createWorkflowSchema, updateWorkflowSchema } from '../../middleware/validation.js';
import { workflowCopilotRoute } from './copilot.js';
import { pagination } from '../../middleware/pagination.js';

const executeWorkflowBodySchema = z.object({
  inputs: z.record(z.string(), z.unknown()).optional(),
});

// ============================================================================
// Semantic Validation (beyond Zod shape checks)
// ============================================================================

// Use types from dag-utils for consistency
type WfNode = ValidationNode;
type WfEdge = ValidationEdge;
type SemanticNodeInput = { id: string; type: string; data: object };
type SemanticEdgeInput = { source: string; target: string; sourceHandle?: string };

function toRecord(value: object): Record<string, unknown> {
  return Object.fromEntries(Object.entries(value));
}

function toValidationNodes(nodes: readonly SemanticNodeInput[]): WfNode[] {
  return nodes.map((node) => ({
    id: node.id,
    type: node.type,
    data: toRecord(node.data),
  }));
}

function toValidationEdges(edges: readonly SemanticEdgeInput[]): WfEdge[] {
  return edges.map((edge) => ({
    source: edge.source,
    target: edge.target,
    sourceHandle: edge.sourceHandle,
  }));
}

/**
 * Validate workflow-level semantic constraints that Zod can't express.
 * Returns an array of error messages (empty = valid).
 *
 * Trust boundary: Workflow execution results are typed at the boundary; the casts below adapt stored node-data blobs to the typed node config. The DB row is the source of truth.
 */
const MAX_WORKFLOW_NODES = 500;
const DATA_STORE_OPERATIONS = new Set(['get', 'set', 'delete', 'list', 'has']);
const AGGREGATE_OPERATIONS = new Set([
  'sum',
  'count',
  'avg',
  'min',
  'max',
  'groupBy',
  'flatten',
  'unique',
]);
const CLAW_MODES = new Set(['single-shot', 'continuous', 'interval', 'event']);
const CLAW_SANDBOXES = new Set(['auto', 'docker', 'local']);
/** Claw nodes wait on a full autonomous agent run, so they get a higher timeout ceiling (24h).  *
 * Trust boundary: Workflow execution results are typed at the boundary; the casts below adapt stored node-data blobs to the typed node config. The DB row is the source of truth.
 */
const CLAW_MAX_TIMEOUT_MS = 86_400_000;
const DEFAULT_MAX_TIMEOUT_MS = 300_000;

function validateWorkflowSemantics(nodes: WfNode[], edges: WfEdge[]): string[] {
  const errors: string[] = [];
  const nodeIds = new Set(nodes.map((n) => n.id));

  // ── Max node count ──
  if (nodes.length > MAX_WORKFLOW_NODES) {
    errors.push(`Workflow exceeds maximum node count (${nodes.length}/${MAX_WORKFLOW_NODES})`);
  }

  // ── Max 1 trigger ──
  const triggers = nodes.filter((n) => n.type === 'triggerNode');
  if (triggers.length > 1) {
    errors.push(`Only one trigger node allowed (found ${triggers.length})`);
  }

  // ── Max 1 error handler ──
  const errorHandlers = nodes.filter((n) => n.type === 'errorHandlerNode');
  if (errorHandlers.length > 1) {
    errors.push(`Only one error handler node allowed (found ${errorHandlers.length})`);
  }

  // ── Per-node required fields ──
  for (const node of nodes) {
    const d = node.data;

    // Unknown node types would silently execute as tool nodes — reject at save time
    if (node.type && !WORKFLOW_NODE_TYPES.has(node.type)) {
      errors.push(`Node "${node.id}": Unknown node type "${node.type}"`);
      continue;
    }

    switch (node.type) {
      case 'llmNode':
        // provider/model are optional — the executor resolves the user's
        // configured defaults when they are empty or "default"
        if (!d.userMessage) errors.push(`Node "${node.id}": LLM node requires "userMessage"`);
        break;
      case 'conditionNode':
        if (!d.expression) errors.push(`Node "${node.id}": Condition node requires "expression"`);
        break;
      case 'codeNode':
        if (!d.language) errors.push(`Node "${node.id}": Code node requires "language"`);
        if (!d.code) errors.push(`Node "${node.id}": Code node requires "code"`);
        break;
      case 'transformerNode':
        if (!d.expression) errors.push(`Node "${node.id}": Transformer node requires "expression"`);
        break;
      case 'forEachNode':
        if (!d.arrayExpression)
          errors.push(`Node "${node.id}": ForEach node requires "arrayExpression"`);
        break;
      case 'httpRequestNode':
        if (!d.method) errors.push(`Node "${node.id}": HTTP Request node requires "method"`);
        if (!d.url) errors.push(`Node "${node.id}": HTTP Request node requires "url"`);
        break;
      case 'delayNode':
        if (!d.duration) errors.push(`Node "${node.id}": Delay node requires "duration"`);
        if (!d.unit) errors.push(`Node "${node.id}": Delay node requires "unit"`);
        break;
      case 'switchNode':
        if (!d.expression) errors.push(`Node "${node.id}": Switch node requires "expression"`);
        if (!Array.isArray(d.cases) || d.cases.length === 0) {
          errors.push(`Node "${node.id}": Switch node requires at least one case`);
        } else {
          const labels = new Set<string>();
          for (const [index, item] of d.cases.entries()) {
            const label =
              item && typeof item === 'object' && 'label' in item
                ? String((item as { label?: unknown }).label ?? '').trim()
                : '';

            if (!label) {
              errors.push(`Node "${node.id}": Switch case ${index + 1} requires "label"`);
              continue;
            }

            if (label.length > 100) {
              errors.push(`Node "${node.id}": Switch case "${label}" label is too long`);
            }

            if (label.toLowerCase() === 'default') {
              errors.push(`Node "${node.id}": Switch case label "default" is reserved`);
            }

            if (labels.has(label)) {
              errors.push(`Node "${node.id}": Switch case label "${label}" is duplicated`);
            }
            labels.add(label);
          }
        }
        break;
      case 'toolNode':
        if (!d.toolName) errors.push(`Node "${node.id}": Tool node requires "toolName"`);
        break;
      case 'subWorkflowNode':
        if (!d.subWorkflowId)
          errors.push(`Node "${node.id}": Sub-workflow node requires a target workflow`);
        break;
      case 'notificationNode':
        if (!d.message) errors.push(`Node "${node.id}": Notification node requires "message"`);
        break;
      case 'parallelNode':
        if (typeof d.branchCount !== 'number' || d.branchCount < 2)
          errors.push(`Node "${node.id}": Parallel node requires "branchCount" >= 2`);
        break;
      case 'dataStoreNode':
        if (!d.operation) errors.push(`Node "${node.id}": DataStore node requires "operation"`);
        else if (typeof d.operation !== 'string' || !DATA_STORE_OPERATIONS.has(d.operation)) {
          errors.push(`Node "${node.id}": DataStore node has invalid "operation"`);
        }
        if (d.operation !== 'list' && !d.key)
          errors.push(`Node "${node.id}": DataStore node requires "key"`);
        break;
      case 'schemaValidatorNode':
        if (!d.schema || typeof d.schema !== 'object')
          errors.push(`Node "${node.id}": SchemaValidator node requires "schema" (object)`);
        break;
      case 'filterNode':
        if (!d.arrayExpression)
          errors.push(`Node "${node.id}": Filter node requires "arrayExpression"`);
        if (!d.condition) errors.push(`Node "${node.id}": Filter node requires "condition"`);
        break;
      case 'mapNode':
        if (!d.arrayExpression)
          errors.push(`Node "${node.id}": Map node requires "arrayExpression"`);
        if (!d.expression) errors.push(`Node "${node.id}": Map node requires "expression"`);
        break;
      case 'aggregateNode':
        if (!d.arrayExpression)
          errors.push(`Node "${node.id}": Aggregate node requires "arrayExpression"`);
        if (!d.operation) errors.push(`Node "${node.id}": Aggregate node requires "operation"`);
        else if (typeof d.operation !== 'string' || !AGGREGATE_OPERATIONS.has(d.operation)) {
          errors.push(`Node "${node.id}": Aggregate node has invalid "operation"`);
        }
        break;
      case 'webhookResponseNode':
        // All fields are optional
        break;
      case 'clawNode':
        if (!d.name) errors.push(`Node "${node.id}": Claw node requires "name"`);
        if (!d.mission) errors.push(`Node "${node.id}": Claw node requires "mission"`);
        if (d.mode != null && !CLAW_MODES.has(String(d.mode))) {
          errors.push(`Node "${node.id}": Claw node has invalid "mode"`);
        }
        if (d.sandbox != null && !CLAW_SANDBOXES.has(String(d.sandbox))) {
          errors.push(`Node "${node.id}": Claw node has invalid "sandbox"`);
        }
        break;
    }

    // ── Common field range checks ──
    if (d) {
      if (typeof d.retryCount === 'number' && (d.retryCount < 0 || d.retryCount > 5)) {
        errors.push(`Node "${node.id}": retryCount must be between 0 and 5`);
      }
      const maxTimeoutMs = node.type === 'clawNode' ? CLAW_MAX_TIMEOUT_MS : DEFAULT_MAX_TIMEOUT_MS;
      if (typeof d.timeoutMs === 'number' && (d.timeoutMs < 0 || d.timeoutMs > maxTimeoutMs)) {
        errors.push(`Node "${node.id}": timeoutMs must be between 0 and ${maxTimeoutMs}`);
      }
    }
  }

  // ── Edge reference validation ──
  for (const edge of edges) {
    if (!nodeIds.has(edge.source)) {
      errors.push(`Edge source "${edge.source}" references non-existent node`);
    }
    if (!nodeIds.has(edge.target)) {
      errors.push(`Edge target "${edge.target}" references non-existent node`);
    }
  }

  // ── Branching edge sourceHandle validation ──
  const branchingNodes = new Map<string, WfNode>();
  for (const node of nodes) {
    if (['conditionNode', 'forEachNode', 'switchNode', 'parallelNode'].includes(node.type)) {
      branchingNodes.set(node.id, node);
    }
  }

  for (const edge of edges) {
    const branchNode = branchingNodes.get(edge.source);
    if (!branchNode) continue;

    if (!edge.sourceHandle) {
      errors.push(`Edge from "${edge.source}" (${branchNode.type}) requires a sourceHandle`);
      continue;
    }

    if (branchNode.type === 'conditionNode') {
      if (edge.sourceHandle !== 'true' && edge.sourceHandle !== 'false') {
        errors.push(
          `Edge from condition "${edge.source}" has invalid sourceHandle "${edge.sourceHandle}" (must be "true" or "false")`
        );
      }
    } else if (branchNode.type === 'forEachNode') {
      if (edge.sourceHandle !== 'each' && edge.sourceHandle !== 'done') {
        errors.push(
          `Edge from forEach "${edge.source}" has invalid sourceHandle "${edge.sourceHandle}" (must be "each" or "done")`
        );
      }
    } else if (branchNode.type === 'switchNode') {
      const cases = branchNode.data.cases as Array<{ label: string }> | undefined;
      const validHandles = new Set(cases?.map((c) => c.label) ?? []);
      validHandles.add('default');
      if (!validHandles.has(edge.sourceHandle)) {
        errors.push(
          `Edge from switch "${edge.source}" has invalid sourceHandle "${edge.sourceHandle}" (must be a case label or "default")`
        );
      }
    } else if (branchNode.type === 'parallelNode') {
      const branchCount = (branchNode.data.branchCount as number) || 2;
      const validHandles = new Set(Array.from({ length: branchCount }, (_, i) => `branch-${i}`));
      if (!validHandles.has(edge.sourceHandle)) {
        errors.push(
          `Edge from parallel "${edge.source}" has invalid sourceHandle "${edge.sourceHandle}" (must be "branch-0" to "branch-${branchCount - 1}")`
        );
      }
    }
  }

  // ── Output alias validation ──
  const RESERVED_ALIASES = new Set(['variables', 'workflow', 'trigger', 'webhook']);
  const aliasMap = new Map<string, string>(); // alias -> nodeId
  for (const node of nodes) {
    const alias = (node.data as Record<string, unknown>).outputAlias;
    if (typeof alias !== 'string' || !alias.trim()) continue;
    const a = alias.trim();

    if (RESERVED_ALIASES.has(a)) {
      errors.push(`Node "${node.id}": Output alias "${a}" is a reserved word`);
      continue;
    }
    if (!/^[a-zA-Z_]\w*$/.test(a)) {
      errors.push(
        `Node "${node.id}": Output alias "${a}" must be a valid identifier (letters, digits, underscores)`
      );
      continue;
    }
    const existing = aliasMap.get(a);
    if (existing) {
      errors.push(`Duplicate output alias "${a}" on nodes "${existing}" and "${node.id}"`);
    } else {
      aliasMap.set(a, node.id);
    }
  }

  // ── Cycle detection ──
  const cycleError = detectCycle(nodes, edges);
  if (cycleError) {
    errors.push(cycleError);
  }

  return errors;
}

export const workflowRoutes = new Hono();

// Mount copilot sub-route
workflowRoutes.route('/copilot', workflowCopilotRoute);

// ============================================================================
// List Workflows
// ============================================================================

workflowRoutes.get('/', pagination(), async (c) => {
  const userId = LOCAL_OWNER_ID;
  const { limit, offset } = c.get('pagination')!;

  const repo = createWorkflowsRepository(userId);
  const [total, workflows] = await Promise.all([repo.count(), repo.getPage(limit, offset)]);

  return apiResponse(c, {
    workflows,
    total,
    limit,
    offset,
    hasMore: offset + limit < total,
  });
});

// ============================================================================
// Create Workflow
// ============================================================================

workflowRoutes.post('/', async (c) => {
  const userId = LOCAL_OWNER_ID;
  const rawBody = await parseJsonBody(c);
  if (!rawBody)
    return apiError(c, { code: ERROR_CODES.BAD_REQUEST, message: 'Invalid JSON body' }, 400);

  let body;
  try {
    body = validateBody(createWorkflowSchema, rawBody);
  } catch (error) {
    return apiError(
      c,
      { code: ERROR_CODES.VALIDATION_ERROR, message: getErrorMessage(error) },
      400
    );
  }

  // Semantic validation (node completeness, edge references, branching handles)
  const semanticErrors = validateWorkflowSemantics(
    toValidationNodes(body.nodes),
    toValidationEdges(body.edges)
  );
  if (semanticErrors.length > 0) {
    return apiError(
      c,
      { code: ERROR_CODES.VALIDATION_ERROR, message: semanticErrors.join('; ') },
      400
    );
  }

  // Validate DAG (no cycles) if nodes and edges are provided
  if (body.nodes.length > 0 && body.edges.length > 0) {
    try {
      topologicalSort(body.nodes, body.edges);
    } catch {
      return apiError(
        c,
        { code: ERROR_CODES.WORKFLOW_CYCLE_DETECTED, message: 'Workflow graph contains a cycle' },
        400
      );
    }
  }

  const repo = createWorkflowsRepository(userId);
  let workflow;
  try {
    workflow = await repo.create(body);
  } catch (error) {
    return apiError(
      c,
      {
        code: ERROR_CODES.CREATE_FAILED,
        message: getErrorMessage(error, 'Failed to create workflow'),
      },
      500
    );
  }

  wsGateway.broadcast('data:changed', { entity: 'workflow', action: 'created', id: workflow.id });
  return apiResponse(c, workflow, 201);
});

// ============================================================================
// Recent Logs (must be before /:id to avoid route conflict)
// ============================================================================

workflowRoutes.get('/logs/recent', pagination(), async (c) => {
  const userId = LOCAL_OWNER_ID;
  const { limit, offset } = c.get('pagination')!;

  const repo = createWorkflowsRepository(userId);
  const [total, logs] = await Promise.all([repo.countLogs(), repo.getRecentLogs(limit, offset)]);

  return apiResponse(c, {
    logs,
    total,
    limit,
    offset,
    hasMore: offset + limit < total,
  });
});

// ============================================================================
// Log Detail
// ============================================================================

workflowRoutes.get('/logs/:logId', async (c) => {
  const userId = LOCAL_OWNER_ID;
  const logId = sanitizeId(c.req.param('logId'));

  const repo = createWorkflowsRepository(userId);
  const wfLog = await repo.getLog(logId);
  if (!wfLog) return notFoundError(c, 'WorkflowLog', logId);

  return apiResponse(c, wfLog);
});

// ============================================================================
// Active Tool Names (for workflow-usable toggle warnings)
// ============================================================================

workflowRoutes.get('/active-tool-names', async (c) => {
  const userId = LOCAL_OWNER_ID;
  const repo = createWorkflowsRepository(userId);
  const toolNamesArr = await repo.getActiveToolNames();
  const activeToolNames = new Set<string>(toolNamesArr);

  return apiResponse(c, [...activeToolNames]);
});

// ============================================================================
// Clone Workflow
// ============================================================================

workflowRoutes.post('/:id/clone', async (c) => {
  const userId = LOCAL_OWNER_ID;
  const id = sanitizeId(c.req.param('id'));

  const repo = createWorkflowsRepository(userId);
  const original = await repo.get(id);
  if (!original) return notFoundError(c, 'Workflow', id);

  // Build a clone: new node IDs, updated edge references, reset status/runCount
  const idMap = new Map<string, string>();
  let counter = 0;
  for (const node of original.nodes) {
    counter++;
    idMap.set(node.id, `node_${counter}`);
  }

  const clonedNodes = original.nodes.map((node) => ({
    ...node,
    id: idMap.get(node.id) ?? node.id,
    data: {
      ...node.data,
      // Strip trigger link — user must reconfigure triggers
      triggerId: undefined,
    },
  }));

  const clonedEdges = original.edges.map((edge) => ({
    ...edge,
    id: `e_${idMap.get(edge.source) ?? edge.source}-${idMap.get(edge.target) ?? edge.target}`,
    source: idMap.get(edge.source) ?? edge.source,
    target: idMap.get(edge.target) ?? edge.target,
  }));

  let workflow;
  try {
    workflow = await repo.create({
      name: `Copy of ${original.name}`,
      description: original.description ?? undefined,
      nodes: clonedNodes,
      edges: clonedEdges,
      variables: original.variables ?? {},
      inputSchema: original.inputSchema ?? [],
    });
  } catch (error) {
    return apiError(
      c,
      {
        code: ERROR_CODES.CREATE_FAILED,
        message: getErrorMessage(error, 'Failed to clone workflow'),
      },
      500
    );
  }

  wsGateway.broadcast('data:changed', { entity: 'workflow', action: 'created', id: workflow.id });
  return apiResponse(c, workflow, 201);
});

// ============================================================================
// Get Workflow
// ============================================================================

workflowRoutes.get('/:id', async (c) => {
  const userId = LOCAL_OWNER_ID;
  const id = sanitizeId(c.req.param('id'));

  const repo = createWorkflowsRepository(userId);
  const workflow = await repo.get(id);
  if (!workflow) return notFoundError(c, 'Workflow', id);

  return apiResponse(c, workflow);
});

// ============================================================================
// Update Workflow
// ============================================================================

workflowRoutes.patch('/:id', async (c) => {
  const userId = LOCAL_OWNER_ID;
  const id = sanitizeId(c.req.param('id'));
  const rawBody = await parseJsonBody(c);
  if (!rawBody)
    return apiError(c, { code: ERROR_CODES.BAD_REQUEST, message: 'Invalid JSON body' }, 400);

  let body;
  try {
    body = validateBody(updateWorkflowSchema, rawBody);
  } catch (error) {
    return apiError(
      c,
      { code: ERROR_CODES.VALIDATION_ERROR, message: getErrorMessage(error) },
      400
    );
  }

  // Re-validate DAG and semantics if nodes or edges changed
  if (body.nodes || body.edges) {
    const repo = createWorkflowsRepository(userId);
    const existing = await repo.get(id);
    if (!existing) return notFoundError(c, 'Workflow', id);

    const nodes = body.nodes ?? existing.nodes;
    const edges = body.edges ?? existing.edges;

    // Semantic validation
    const semanticErrors = validateWorkflowSemantics(
      toValidationNodes(nodes),
      toValidationEdges(edges)
    );
    if (semanticErrors.length > 0) {
      return apiError(
        c,
        { code: ERROR_CODES.VALIDATION_ERROR, message: semanticErrors.join('; ') },
        400
      );
    }

    if (nodes.length > 0 && edges.length > 0) {
      try {
        topologicalSort(nodes, edges);
      } catch {
        return apiError(
          c,
          { code: ERROR_CODES.WORKFLOW_CYCLE_DETECTED, message: 'Workflow graph contains a cycle' },
          400
        );
      }
    }
  }

  const repo = createWorkflowsRepository(userId);

  // Auto-snapshot version before updating nodes/edges
  if (body.nodes || body.edges) {
    try {
      await repo.createVersion(id);
    } catch {
      // Ignore version errors (e.g. workflow not found — will be caught below)
    }
  }

  const updated = await repo.update(id, body);
  if (!updated) return notFoundError(c, 'Workflow', id);

  wsGateway.broadcast('data:changed', { entity: 'workflow', action: 'updated', id });
  return apiResponse(c, updated);
});

// ============================================================================
// Delete Workflow
// ============================================================================

workflowRoutes.delete('/:id', async (c) => {
  const userId = LOCAL_OWNER_ID;
  const id = sanitizeId(c.req.param('id'));

  const repo = createWorkflowsRepository(userId);
  const deleted = await repo.delete(id);
  if (!deleted) return notFoundError(c, 'Workflow', id);

  wsGateway.broadcast('data:changed', { entity: 'workflow', action: 'deleted', id });
  return apiResponse(c, { message: 'Workflow deleted' });
});

// ============================================================================
// Execute Workflow (SSE stream)
// ============================================================================

workflowRoutes.post('/:id/execute', async (c) => {
  const userId = LOCAL_OWNER_ID;
  const id = sanitizeId(c.req.param('id'));
  const dryRun = c.req.query('dryRun') === 'true';

  // Accept optional input parameters in the body
  let inputs: Record<string, unknown> | undefined;
  const raw = await c.req.json().catch(() => ({}));
  try {
    inputs = validateBody(executeWorkflowBodySchema, raw).inputs;
  } catch (e) {
    return apiError(c, { code: ERROR_CODES.VALIDATION_ERROR, message: getErrorMessage(e) }, 400);
  }

  const repo = createWorkflowsRepository(userId);
  const workflow = await repo.get(id);
  if (!workflow) return notFoundError(c, 'Workflow', id);

  const service = getWorkflowService();
  if (service.isRunning(id)) {
    return apiError(
      c,
      { code: ERROR_CODES.WORKFLOW_ALREADY_RUNNING, message: 'Workflow is already running' },
      409
    );
  }

  return streamSSE(c, async (stream) => {
    try {
      await service.executeWorkflow(
        id,
        userId,
        async (event) => {
          await stream.writeSSE({
            data: JSON.stringify(event),
            event: event.type,
          });
        },
        { dryRun, inputs }
      );
    } catch (error) {
      await stream.writeSSE({
        data: JSON.stringify({ type: 'error', error: getErrorMessage(error) }),
        event: 'error',
      });
    }
  });
});

// ============================================================================
// Cancel Workflow Execution
// ============================================================================

workflowRoutes.post('/:id/cancel', async (c) => {
  const userId = LOCAL_OWNER_ID;
  const id = sanitizeId(c.req.param('id'));

  // Verify workflow ownership before allowing cancel
  const repo = createWorkflowsRepository(userId);
  const workflow = await repo.get(id);
  if (!workflow) return notFoundError(c, 'Workflow', id);

  const service = getWorkflowService();
  const cancelled = service.cancelExecution(id);

  if (!cancelled) {
    return apiError(
      c,
      { code: ERROR_CODES.NOT_FOUND, message: 'No active execution found for this workflow' },
      404
    );
  }

  return apiResponse(c, { message: 'Execution cancelled' });
});

// ============================================================================
// Workflow Versions
// ============================================================================

workflowRoutes.get('/:id/versions', pagination(), async (c) => {
  const userId = LOCAL_OWNER_ID;
  const id = sanitizeId(c.req.param('id'));
  const { limit, offset } = c.get('pagination')!;

  const repo = createWorkflowsRepository(userId);
  const workflow = await repo.get(id);
  if (!workflow) return notFoundError(c, 'Workflow', id);

  const [total, versions] = await Promise.all([
    repo.countVersions(id),
    repo.getVersions(id, limit, offset),
  ]);

  return apiResponse(c, {
    versions,
    total,
    limit,
    offset,
    hasMore: offset + limit < total,
  });
});

workflowRoutes.post('/:id/versions/:version/restore', async (c) => {
  const userId = LOCAL_OWNER_ID;
  const id = sanitizeId(c.req.param('id'));
  const version = parseInt(c.req.param('version'), 10);
  if (isNaN(version) || version < 1) {
    return apiError(c, { code: ERROR_CODES.BAD_REQUEST, message: 'Invalid version number' }, 400);
  }

  const repo = createWorkflowsRepository(userId);
  const restored = await repo.restoreVersion(id, version);
  if (!restored) {
    return apiError(
      c,
      { code: ERROR_CODES.NOT_FOUND, message: `Version ${version} not found for workflow` },
      404
    );
  }

  wsGateway.broadcast('data:changed', { entity: 'workflow', action: 'updated', id });
  return apiResponse(c, restored);
});

// ============================================================================
// Workflow Execution Logs
// ============================================================================

workflowRoutes.get('/:id/logs', pagination(), async (c) => {
  const userId = LOCAL_OWNER_ID;
  const id = sanitizeId(c.req.param('id'));
  const { limit, offset } = c.get('pagination')!;

  const repo = createWorkflowsRepository(userId);
  const workflow = await repo.get(id);
  if (!workflow) return notFoundError(c, 'Workflow', id);

  const [total, logs] = await Promise.all([
    repo.countLogsForWorkflow(id),
    repo.getLogsForWorkflow(id, limit, offset),
  ]);

  return apiResponse(c, {
    logs,
    total,
    limit,
    offset,
    hasMore: offset + limit < total,
  });
});

// ============================================================================
// Workflow Approvals
// ============================================================================

workflowRoutes.get('/approvals/pending', pagination(), async (c) => {
  const userId = LOCAL_OWNER_ID;
  const { limit, offset } = c.get('pagination')!;

  const repo = createWorkflowApprovalsRepository(userId);
  const [total, approvals] = await Promise.all([
    repo.countPending(),
    repo.getPending(limit, offset),
  ]);

  return apiResponse(c, {
    approvals,
    total,
    limit,
    offset,
    hasMore: offset + limit < total,
  });
});

workflowRoutes.get('/approvals/all', pagination(), async (c) => {
  const userId = LOCAL_OWNER_ID;
  const { limit, offset } = c.get('pagination')!;

  const repo = createWorkflowApprovalsRepository(userId);
  const [total, approvals] = await Promise.all([repo.countAll(), repo.getAll(limit, offset)]);

  return apiResponse(c, {
    approvals,
    total,
    limit,
    offset,
    hasMore: offset + limit < total,
  });
});

/** True once an approval gate's window (approval node `timeoutMinutes`) has closed. */
function isApprovalExpired(approval: { expiresAt: Date | null }): boolean {
  return !!approval.expiresAt && approval.expiresAt.getTime() <= Date.now();
}

/** Fail a run that is still paused on its approval gate. */
async function failPausedRun(userId: string, logId: string, error: string): Promise<void> {
  const wfRepo = createWorkflowsRepository(userId);
  const log = await wfRepo.getLog(logId);
  if (log && log.status === 'awaiting_approval') {
    await wfRepo.updateLog(logId, {
      status: 'failed',
      error,
      completedAt: new Date().toISOString(),
    });
  }
}

workflowRoutes.post('/approvals/:id/approve', async (c) => {
  const userId = LOCAL_OWNER_ID;
  const id = sanitizeId(c.req.param('id'));

  const repo = createWorkflowApprovalsRepository(userId);

  // An expired gate can never be approved: settle it as rejected (no sweeper
  // times gates out) and fail the paused run instead of resuming it.
  const expire = async () => {
    const expired = await repo.decide(id, 'rejected');
    if (!expired) {
      return apiError(
        c,
        { code: ERROR_CODES.NOT_FOUND, message: 'Approval not found or already decided' },
        404
      );
    }
    await failPausedRun(userId, expired.workflowLogId, 'Approval expired');
    wsGateway.broadcast('approval:decided', { approvalId: id, status: 'rejected' });
    return apiError(
      c,
      {
        code: ERROR_CODES.APPROVAL_ERROR,
        message: 'Approval has expired and can no longer be approved',
      },
      410
    );
  };

  // Resume needs the per-workflow execution lock. While another run of the
  // same workflow holds it, resuming would throw and the paused run would be
  // failed with the approval already consumed — refuse before deciding.
  const pending = await repo.get(id);
  if (pending?.status === 'pending' && isApprovalExpired(pending)) return expire();
  if (pending?.status === 'pending' && getWorkflowService().isRunning(pending.workflowId)) {
    return apiError(
      c,
      {
        code: ERROR_CODES.WORKFLOW_ALREADY_RUNNING,
        message: 'Workflow is already running; approve again once the current run finishes',
      },
      409
    );
  }

  const approval = await repo.decide(id, 'approved');
  if (!approval || approval.status !== 'approved') {
    // decide() refuses an expired gate atomically; the window may have closed
    // after the read above.
    const current = await repo.get(id);
    if (current?.status === 'pending' && isApprovalExpired(current)) return expire();
    return apiError(
      c,
      { code: ERROR_CODES.NOT_FOUND, message: 'Approval not found or already decided' },
      404
    );
  }

  wsGateway.broadcast('approval:decided', { approvalId: id, status: 'approved' });

  // Resume the workflow execution from the approval point
  if (approval.workflowId && approval.workflowLogId) {
    const service = getWorkflowService();
    service
      .resumeFromApproval(
        approval.workflowId,
        userId,
        approval.nodeId,
        'approved',
        approval.workflowLogId
      )
      .catch((err: unknown) => {
        // Log but don't fail the approval response — workflow resume is best-effort
        const wfRepo = createWorkflowsRepository(userId);
        // The original error (`err`) was already captured in the parent
        // .catch; if updateLog itself fails, we can't do anything useful
        // because the approval response has already been computed.
        wfRepo
          .updateLog(approval.workflowLogId, {
            status: 'failed',
            error: `Resume after approval failed: ${getErrorMessage(err)}`,
            completedAt: new Date().toISOString(),
          })
          .catch(silentCatch('workflow.approval.updateLog'));
      });
  }

  return apiResponse(c, approval);
});

workflowRoutes.post('/approvals/:id/reject', async (c) => {
  const userId = LOCAL_OWNER_ID;
  const id = sanitizeId(c.req.param('id'));

  const repo = createWorkflowApprovalsRepository(userId);
  const approval = await repo.decide(id, 'rejected');
  if (!approval || approval.status !== 'rejected') {
    return apiError(
      c,
      { code: ERROR_CODES.NOT_FOUND, message: 'Approval not found or already decided' },
      404
    );
  }

  // Mark the workflow log as failed
  await failPausedRun(userId, approval.workflowLogId, 'Approval rejected');

  wsGateway.broadcast('approval:decided', { approvalId: id, status: 'rejected' });
  return apiResponse(c, approval);
});

// ============================================================================
// Public API: Run Workflow (requires X-API-Key header)
// ============================================================================

workflowRoutes.post('/:id/run', async (c) => {
  // Authenticate via API key (same as ADMIN_KEY)
  const adminKey = process.env.ADMIN_KEY;
  if (!adminKey) {
    return apiError(
      c,
      {
        code: ERROR_CODES.UNAUTHORIZED,
        message: 'ADMIN_KEY environment variable must be set to use the workflow API.',
      },
      403
    );
  }
  const providedKey = c.req.header('X-API-Key') ?? c.req.header('X-Admin-Key');
  if (!safeKeyCompare(providedKey, adminKey)) {
    return apiError(
      c,
      { code: ERROR_CODES.UNAUTHORIZED, message: 'Valid API key required. Set X-API-Key header.' },
      403
    );
  }

  const userId = LOCAL_OWNER_ID;
  const id = sanitizeId(c.req.param('id'));

  let inputs: Record<string, unknown> | undefined;
  const rawTriggerBody = await c.req.json().catch(() => ({}));
  try {
    inputs = validateBody(executeWorkflowBodySchema, rawTriggerBody).inputs;
  } catch (e) {
    return apiError(c, { code: ERROR_CODES.VALIDATION_ERROR, message: getErrorMessage(e) }, 400);
  }

  const repo = createWorkflowsRepository(userId);
  const workflow = await repo.get(id);
  if (!workflow) return notFoundError(c, 'Workflow', id);

  // Validate inputs against schema if defined
  if (workflow.inputSchema && workflow.inputSchema.length > 0) {
    const providedInputs = inputs ?? {};
    const missing = workflow.inputSchema
      .filter((p) => p.required && !(p.name in providedInputs))
      .map((p) => p.name);
    if (missing.length > 0) {
      return apiError(
        c,
        {
          code: ERROR_CODES.VALIDATION_ERROR,
          message: `Missing required inputs: ${missing.join(', ')}`,
        },
        400
      );
    }
  }

  const service = getWorkflowService();
  if (service.isRunning(id)) {
    return apiError(
      c,
      { code: ERROR_CODES.WORKFLOW_ALREADY_RUNNING, message: 'Workflow is already running' },
      409
    );
  }

  // Promise that resolves as soon as the 'started' event fires with a logId
  let resolveLogId!: (id: string) => void;
  const logIdPromise = new Promise<string>((resolve) => {
    resolveLogId = resolve;
  });

  // Start execution in background — signal logIdPromise on first 'started' event
  const executionPromise = service.executeWorkflow(
    id,
    userId,
    async (event) => {
      if (event.type === 'started' && event.logId) {
        resolveLogId(event.logId);
      }
    },
    { inputs }
  );

  // Race: logId arrives quickly (typical) vs 5 s timeout (workflow crashed
  // before started). Clear the timeout when logIdPromise wins so the timer
  // does not stay armed under a hot-request scenario.
  let logIdTimer: ReturnType<typeof setTimeout> | null = null;
  const logId = await Promise.race([
    logIdPromise,
    new Promise<null>((resolve) => {
      logIdTimer = setTimeout(() => {
        logIdTimer = null;
        resolve(null);
      }, 5000);
    }),
  ]);
  if (logIdTimer !== null) {
    clearTimeout(logIdTimer);
    logIdTimer = null;
  }

  // Don't await the full execution — it runs in the background.
  // Execution errors are persisted to the workflow log row by the runner.
  executionPromise.catch(silentCatch('workflow.execution.background'));

  if (!logId) {
    return apiError(
      c,
      { code: ERROR_CODES.INTERNAL_ERROR, message: 'Workflow did not start within timeout' },
      500
    );
  }

  return apiResponse(c, {
    logId,
    workflowId: id,
    status: 'running',
    pollUrl: `/workflows/logs/${logId}`,
  });
});

// ============================================================================
// Public API: Poll Workflow Run Status
// ============================================================================

workflowRoutes.get('/:id/run/:logId', async (c) => {
  // Authenticate via API key
  const adminKey = process.env.ADMIN_KEY;
  if (!adminKey) {
    return apiError(
      c,
      { code: ERROR_CODES.UNAUTHORIZED, message: 'ADMIN_KEY environment variable must be set.' },
      403
    );
  }
  const providedKey = c.req.header('X-API-Key') ?? c.req.header('X-Admin-Key');
  if (!safeKeyCompare(providedKey, adminKey)) {
    return apiError(
      c,
      { code: ERROR_CODES.UNAUTHORIZED, message: 'Valid API key required. Set X-API-Key header.' },
      403
    );
  }

  const userId = LOCAL_OWNER_ID;
  const workflowId = sanitizeId(c.req.param('id'));
  const logId = sanitizeId(c.req.param('logId'));

  const repo = createWorkflowsRepository(userId);
  const log = await repo.getLog(logId);
  if (!log || log.workflowId !== workflowId) return notFoundError(c, 'Workflow log', logId);

  return apiResponse(c, log);
});

// ============================================================================
// Replay Execution — re-run a workflow from a completed log
// ============================================================================

workflowRoutes.post('/logs/:logId/replay', async (c) => {
  const userId = LOCAL_OWNER_ID;
  const logId = sanitizeId(c.req.param('logId'));

  const repo = createWorkflowsRepository(userId);
  const log = await repo.getLog(logId);
  if (!log) return notFoundError(c, 'Workflow log', logId);
  if (!log.workflowId) {
    return apiError(
      c,
      {
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Log has no associated workflow (it may have been deleted)',
      },
      400
    );
  }

  const workflow = await repo.get(log.workflowId);
  if (!workflow) return notFoundError(c, 'Workflow', log.workflowId);

  const service = getWorkflowService();
  if (service.isRunning(workflow.id)) {
    return apiError(
      c,
      { code: ERROR_CODES.WORKFLOW_ALREADY_RUNNING, message: 'Workflow is already running' },
      409
    );
  }

  return streamSSE(c, async (stream) => {
    try {
      await service.executeWorkflow(workflow.id, userId, async (event) => {
        await stream.writeSSE({ data: JSON.stringify(event), event: event.type });
      });
    } catch (error) {
      await stream.writeSSE({
        data: JSON.stringify({ type: 'error', error: getErrorMessage(error) }),
        event: 'error',
      });
    }
  });
});
