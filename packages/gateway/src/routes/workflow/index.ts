/** Workflows: the graphs themselves, their versions, runs, logs and approvals. */

import { Hono, type Context } from 'hono';
import { streamSSE } from 'hono/streaming';
import { z } from 'zod';
import { silentCatch } from '@ownpilot/core/utils';
import { LOCAL_OWNER_ID } from '../../config/defaults.js';
import { createWorkflowApprovalsRepository } from '../../db/repositories/workflows/approvals.js';
import { createWorkflowsRepository } from '../../db/repositories/workflows/index.js';
import { pagination } from '../../middleware/pagination.js';
import {
  createWorkflowSchema,
  readBody,
  updateWorkflowSchema,
  validateBody,
} from '../../middleware/validation.js';
import { getLog } from '../../services/log.js';
import { getWorkflowService } from '../../services/workflow/index.js';
import { validateWorkflow } from '../../services/workflow/validate.js';
import { safeKeyCompare, sanitizeId } from '../../utils/common.js';
import { wsGateway } from '../../ws/server.js';
import { ERROR_CODES } from '../error-codes.js';
import { apiError, apiResponse, getErrorMessage, notFoundError } from '../helpers.js';
import { workflowCopilotRoute } from './copilot.js';

const log = getLog('Workflows');

/** How long the public API waits for a run to get its log. */
const START_TIMEOUT_MS = 5_000;

const runSchema = z.object({ inputs: z.record(z.string(), z.unknown()).optional() });

const workflowsRepo = () => createWorkflowsRepository(LOCAL_OWNER_ID);
const approvalsRepo = () => createWorkflowApprovalsRepository(LOCAL_OWNER_ID);
const idOf = (c: Context, name = 'id') => sanitizeId(c.req.param(name) ?? '');

function announce(action: 'created' | 'updated' | 'deleted', id: string): void {
  wsGateway.broadcast('data:changed', { entity: 'workflow', action, id });
}

/** One page of a list, as `{ [name]: items, total, ... }`. */
function page(c: Context, name: string, [total, items]: [number, unknown[]]) {
  const { limit, offset } = c.get('pagination')!;
  return apiResponse(c, { [name]: items, total, limit, offset, hasMore: offset + limit < total });
}

const invalid = (c: Context, message: string) =>
  apiError(c, { code: ERROR_CODES.VALIDATION_ERROR, message }, 400);

const alreadyRunning = (c: Context, message = 'Workflow is already running') =>
  apiError(c, { code: ERROR_CODES.WORKFLOW_ALREADY_RUNNING, message }, 409);

export const workflowRoutes = new Hono();

workflowRoutes.route('/copilot', workflowCopilotRoute);

// ============================================================================
// Workflows. Fixed paths come before /:id.
// ============================================================================

workflowRoutes.get('/', pagination(), async (c) => {
  const { limit, offset } = c.get('pagination')!;
  const repo = workflowsRepo();
  return page(c, 'workflows', await Promise.all([repo.count(), repo.getPage(limit, offset)]));
});

workflowRoutes.post('/', async (c) => {
  const body = await readBody(c, createWorkflowSchema);
  const errors = validateWorkflow(body.nodes, body.edges);
  if (errors.length > 0) return invalid(c, errors.join('; '));

  const workflow = await workflowsRepo().create(body);
  announce('created', workflow.id);
  return apiResponse(c, workflow, 201);
});

/** So that the tools page can warn before it takes a tool away from a workflow. */
workflowRoutes.get('/active-tool-names', async (c) => {
  return apiResponse(c, [...new Set(await workflowsRepo().getActiveToolNames())]);
});

workflowRoutes.get('/logs/recent', pagination(), async (c) => {
  const { limit, offset } = c.get('pagination')!;
  const repo = workflowsRepo();
  return page(c, 'logs', await Promise.all([repo.countLogs(), repo.getRecentLogs(limit, offset)]));
});

workflowRoutes.get('/logs/:logId', async (c) => {
  const logId = idOf(c, 'logId');
  const log = await workflowsRepo().getLog(logId);
  return log ? apiResponse(c, log) : notFoundError(c, 'WorkflowLog', logId);
});

workflowRoutes.get('/:id', async (c) => {
  const id = idOf(c);
  const workflow = await workflowsRepo().get(id);
  return workflow ? apiResponse(c, workflow) : notFoundError(c, 'Workflow', id);
});

workflowRoutes.patch('/:id', async (c) => {
  const id = idOf(c);
  const body = await readBody(c, updateWorkflowSchema);
  const repo = workflowsRepo();

  if (body.nodes || body.edges) {
    const existing = await repo.get(id);
    if (!existing) return notFoundError(c, 'Workflow', id);
    const errors = validateWorkflow(body.nodes ?? existing.nodes, body.edges ?? existing.edges);
    if (errors.length > 0) return invalid(c, errors.join('; '));
    await repo.createVersion(id).catch((error: unknown) => {
      log.warn('No version of the workflow was kept', { id, error: getErrorMessage(error) });
    });
  }

  const updated = await repo.update(id, body);
  if (!updated) return notFoundError(c, 'Workflow', id);
  announce('updated', id);
  return apiResponse(c, updated);
});

workflowRoutes.delete('/:id', async (c) => {
  const id = idOf(c);
  if (!(await workflowsRepo().delete(id))) return notFoundError(c, 'Workflow', id);
  announce('deleted', id);
  return apiResponse(c, { message: 'Workflow deleted' });
});

workflowRoutes.post('/:id/clone', async (c) => {
  const id = idOf(c);
  const repo = workflowsRepo();
  const original = await repo.get(id);
  if (!original) return notFoundError(c, 'Workflow', id);

  const workflow = await repo.create({
    name: `Copy of ${original.name}`,
    description: original.description ?? undefined,
    // The ids stay: they are unique in one workflow only, and templates such as
    // {{node_2.output}} name them. The trigger belongs to the original.
    nodes: original.nodes.map((node) => ({
      ...node,
      data: { ...node.data, triggerId: undefined },
    })),
    edges: original.edges,
    variables: original.variables ?? {},
    inputSchema: original.inputSchema ?? [],
  });
  announce('created', workflow.id);
  return apiResponse(c, workflow, 201);
});

// ============================================================================
// Versions
// ============================================================================

workflowRoutes.get('/:id/versions', pagination(), async (c) => {
  const id = idOf(c);
  const { limit, offset } = c.get('pagination')!;
  const repo = workflowsRepo();
  if (!(await repo.get(id))) return notFoundError(c, 'Workflow', id);
  return page(
    c,
    'versions',
    await Promise.all([repo.countVersions(id), repo.getVersions(id, limit, offset)])
  );
});

workflowRoutes.post('/:id/versions/:version/restore', async (c) => {
  const id = idOf(c);
  const version = Number(c.req.param('version'));
  if (!Number.isInteger(version) || version < 1) {
    return apiError(c, { code: ERROR_CODES.BAD_REQUEST, message: 'Invalid version number' }, 400);
  }
  const restored = await workflowsRepo().restoreVersion(id, version);
  if (!restored) return notFoundError(c, 'Workflow version', String(version));
  announce('updated', id);
  return apiResponse(c, restored);
});

// ============================================================================
// Runs
// ============================================================================

workflowRoutes.post('/:id/execute', async (c) => {
  const id = idOf(c);
  const inputs = await readInputs(c);
  if (!(await workflowsRepo().get(id))) return notFoundError(c, 'Workflow', id);
  return streamRun(c, id, { dryRun: c.req.query('dryRun') === 'true', inputs });
});

/** Run a workflow again as it was started then, with the same inputs. */
workflowRoutes.post('/logs/:logId/replay', async (c) => {
  const logId = idOf(c, 'logId');
  const repo = workflowsRepo();
  const log = await repo.getLog(logId);
  if (!log) return notFoundError(c, 'Workflow log', logId);
  if (!log.workflowId) {
    return invalid(c, 'Log has no associated workflow (it may have been deleted)');
  }
  if (!(await repo.get(log.workflowId))) return notFoundError(c, 'Workflow', log.workflowId);
  const { variables, dryRun } = await repo.getRunOptions(logId);
  return streamRun(c, log.workflowId, { variables, dryRun });
});

workflowRoutes.post('/:id/cancel', async (c) => {
  const id = idOf(c);
  if (!(await workflowsRepo().get(id))) return notFoundError(c, 'Workflow', id);
  if (!getWorkflowService().cancelExecution(id)) {
    return apiError(
      c,
      { code: ERROR_CODES.NOT_FOUND, message: 'No active execution found for this workflow' },
      404
    );
  }
  return apiResponse(c, { message: 'Execution cancelled' });
});

workflowRoutes.get('/:id/logs', pagination(), async (c) => {
  const id = idOf(c);
  const { limit, offset } = c.get('pagination')!;
  const repo = workflowsRepo();
  if (!(await repo.get(id))) return notFoundError(c, 'Workflow', id);
  return page(
    c,
    'logs',
    await Promise.all([repo.countLogsForWorkflow(id), repo.getLogsForWorkflow(id, limit, offset)])
  );
});

/** The body is optional. */
async function readInputs(c: Context): Promise<Record<string, unknown> | undefined> {
  const text = await c.req.text();
  return text.trim() ? validateBody(runSchema, JSON.parse(text)).inputs : undefined;
}

/** Run a workflow and send its progress as server-sent events. */
function streamRun(
  c: Context,
  id: string,
  options: {
    dryRun?: boolean;
    inputs?: Record<string, unknown>;
    variables?: Record<string, unknown>;
  }
) {
  const service = getWorkflowService();
  if (service.isRunning(id)) return alreadyRunning(c);

  return streamSSE(c, async (stream) => {
    const send = (event: { type: string }) =>
      stream.writeSSE({ event: event.type, data: JSON.stringify(event) });
    try {
      await service.executeWorkflow(id, LOCAL_OWNER_ID, send, options);
    } catch (error) {
      await send({ type: 'error', error: getErrorMessage(error) } as { type: string });
    }
  });
}

// ============================================================================
// Runs for other programs, with the ADMIN_KEY as API key
// ============================================================================

/** An answer when the caller may not use this API. */
function refuseWithoutKey(c: Context): Response | null {
  const adminKey = process.env.ADMIN_KEY;
  const refuse = (message: string) => apiError(c, { code: ERROR_CODES.UNAUTHORIZED, message }, 403);
  if (!adminKey) return refuse('ADMIN_KEY environment variable must be set to use this API.');
  const key = c.req.header('X-API-Key') ?? c.req.header('X-Admin-Key');
  return safeKeyCompare(key, adminKey)
    ? null
    : refuse('Valid API key required. Set X-API-Key header.');
}

/** Answers when the run has started; the caller polls the log for the result. */
workflowRoutes.post('/:id/run', async (c) => {
  const refused = refuseWithoutKey(c);
  if (refused) return refused;

  const id = idOf(c);
  const inputs = await readInputs(c);
  const workflow = await workflowsRepo().get(id);
  if (!workflow) return notFoundError(c, 'Workflow', id);

  const missing = (workflow.inputSchema ?? [])
    .filter((input) => input.required && !(input.name in (inputs ?? {})))
    .map((input) => input.name);
  if (missing.length > 0) return invalid(c, `Missing required inputs: ${missing.join(', ')}`);

  const service = getWorkflowService();
  if (service.isRunning(id)) return alreadyRunning(c);

  const logId = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error('Workflow did not start within timeout')),
      START_TIMEOUT_MS
    );
    service
      .executeWorkflow(
        id,
        LOCAL_OWNER_ID,
        (event) => {
          if (event.type === 'started' && event.logId) resolve(event.logId);
        },
        { inputs }
      )
      // After the start this changes nothing: the log has the error.
      .catch(reject)
      .finally(() => clearTimeout(timer));
  }).catch((error: unknown) => error as Error);

  if (typeof logId !== 'string') {
    return apiError(c, { code: ERROR_CODES.INTERNAL_ERROR, message: logId.message }, 500);
  }
  return apiResponse(c, {
    logId,
    workflowId: id,
    status: 'running',
    pollUrl: `/workflows/logs/${logId}`,
  });
});

workflowRoutes.get('/:id/run/:logId', async (c) => {
  const refused = refuseWithoutKey(c);
  if (refused) return refused;

  const logId = idOf(c, 'logId');
  const log = await workflowsRepo().getLog(logId);
  if (log?.workflowId !== idOf(c)) return notFoundError(c, 'Workflow log', logId);
  return apiResponse(c, log);
});

// ============================================================================
// Approvals
// ============================================================================

workflowRoutes.get('/approvals/pending', pagination(), async (c) => {
  const { limit, offset } = c.get('pagination')!;
  const repo = approvalsRepo();
  return page(
    c,
    'approvals',
    await Promise.all([repo.countPending(), repo.getPending(limit, offset)])
  );
});

workflowRoutes.get('/approvals/all', pagination(), async (c) => {
  const { limit, offset } = c.get('pagination')!;
  const repo = approvalsRepo();
  return page(c, 'approvals', await Promise.all([repo.countAll(), repo.getAll(limit, offset)]));
});

const approvalNotFound = (c: Context) =>
  apiError(
    c,
    { code: ERROR_CODES.NOT_FOUND, message: 'Approval not found or already decided' },
    404
  );

const isExpired = (approval: { status: string; expiresAt: Date | null } | null) =>
  approval?.status === 'pending' &&
  approval.expiresAt !== null &&
  approval.expiresAt.getTime() <= Date.now();

workflowRoutes.post('/approvals/:id/approve', async (c) => {
  const id = idOf(c);
  const repo = approvalsRepo();

  const pending = await repo.get(id);
  if (isExpired(pending)) return expire(c, id);
  // The run could not go on now, and would fail with its approval used up.
  if (pending?.status === 'pending' && getWorkflowService().isRunning(pending.workflowId)) {
    return alreadyRunning(
      c,
      'Workflow is already running; approve again once the current run finishes'
    );
  }

  const approval = await repo.decide(id, 'approved');
  if (approval?.status !== 'approved') {
    // It may have expired since the read above; decide() refuses it then.
    return isExpired(await repo.get(id)) ? expire(c, id) : approvalNotFound(c);
  }
  wsGateway.broadcast('approval:decided', { approvalId: id, status: 'approved' });

  if (approval.workflowId && approval.workflowLogId) {
    const { workflowId, workflowLogId, nodeId } = approval;
    // Not awaited: the rest of the run can take long.
    getWorkflowService()
      .resumeFromApproval(workflowId, LOCAL_OWNER_ID, nodeId, 'approved', workflowLogId)
      .catch((error: unknown) =>
        failRun(workflowLogId, `Resume after approval failed: ${getErrorMessage(error)}`)
      )
      .catch(silentCatch('workflow.approval.updateLog'));
  }
  return apiResponse(c, approval);
});

workflowRoutes.post('/approvals/:id/reject', async (c) => {
  const approval = await reject(idOf(c), 'Approval rejected');
  return approval ? apiResponse(c, approval) : approvalNotFound(c);
});

/** Nothing watches the time of an approval, so it ends here, when somebody comes too late. */
async function expire(c: Context, id: string) {
  if (!(await reject(id, 'Approval expired'))) return approvalNotFound(c);
  const message = 'Approval has expired and can no longer be approved';
  return apiError(c, { code: ERROR_CODES.APPROVAL_ERROR, message }, 410);
}

/** Reject an approval and fail the run that waits for it. Null when it was decided before. */
async function reject(id: string, reason: string) {
  const approval = await approvalsRepo().decide(id, 'rejected');
  if (approval?.status !== 'rejected') return null;
  const log = await workflowsRepo().getLog(approval.workflowLogId);
  if (log?.status === 'awaiting_approval') await failRun(approval.workflowLogId, reason);
  wsGateway.broadcast('approval:decided', { approvalId: id, status: 'rejected' });
  return approval;
}

async function failRun(logId: string, error: string): Promise<void> {
  const completedAt = new Date().toISOString();
  await workflowsRepo().updateLog(logId, { status: 'failed', error, completedAt });
}
