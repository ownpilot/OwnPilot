/**
 * Plans Routes
 *
 * API for managing and executing autonomous plans.
 *
 * Trust boundary: Plan step records are stored as a flexible JSON blob; the casts below read typed fields off the blob after the request body has been parsed and validated. The DB row is the source of truth.
 */

import { LOCAL_OWNER_ID } from '../config/defaults.js';
import { Hono } from 'hono';
import {
  type CreatePlanInput,
  type UpdatePlanInput,
  type CreateStepInput,
  type StepType,
} from '../db/repositories/plans.js';
import { getPlanExecutor } from '../plans/index.js';
import { getPlanService, Services } from '@ownpilot/core/services';
import {
  apiResponse,
  apiError,
  getIntParam,
  ERROR_CODES,
  notFoundError,
  getErrorMessage,
  validateQueryEnum,
  parseJsonBody,
} from './helpers.js';
import { wsGateway } from '../ws/server.js';
import { getLog } from '../services/log.js';
import { pagination } from '../middleware/pagination.js';
import { createCrudRoutes } from './crud-factory.js';

const log = getLog('Plans');

// A run that stops because a step asked for input (user_input) or the user
// paused / aborted it ended as requested; only failures are errors (5xx).
function isSuccessfulRunEnd(status: string): boolean {
  return status === 'completed' || status === 'paused' || status === 'cancelled';
}

function runEndMessage(status: string, completedMessage: string): string {
  if (status === 'paused') return 'Plan paused.';
  if (status === 'cancelled') return 'Plan execution cancelled.';
  return completedMessage;
}

export const plansRoutes = new Hono();

interface ValidatedCreatePlanStepBody {
  name: string;
  type: StepType;
  orderNum: number;
  description?: string;
  config?: Record<string, unknown>;
  action?: Record<string, unknown>;
}

function toCreatePlanStepInput(body: ValidatedCreatePlanStepBody): CreateStepInput {
  return {
    name: body.name,
    type: body.type,
    orderNum: body.orderNum,
    description: body.description,
    config: body.config ?? body.action ?? {},
  };
}

// ============================================================================
// Plan Routes
// ============================================================================

/**
 * GET /plans - List plans
 *
 * Trust boundary: Plan step records are stored as a flexible JSON blob; the casts below read typed fields off the blob after the request body has been parsed and validated. The DB row is the source of truth.
 */
plansRoutes.get('/', pagination(), async (c) => {
  const userId = LOCAL_OWNER_ID;
  const status = validateQueryEnum(c.req.query('status'), [
    'pending',
    'running',
    'paused',
    'completed',
    'failed',
    'cancelled',
  ] as const);
  const goalId = c.req.query('goalId');
  const triggerId = c.req.query('triggerId');
  const { limit, offset } = c.get('pagination')!;

  const service = getPlanService();
  const [total, plans] = await Promise.all([
    service.countPlans(userId, { status, goalId, triggerId }),
    service.listPlans(userId, { status, goalId, triggerId, limit, offset }),
  ]);

  return apiResponse(c, {
    plans,
    total,
    limit,
    offset,
    hasMore: offset + limit < total,
  });
});

/**
 * POST /plans - Create a new plan
 *
 * Trust boundary: Plan step records are stored as a flexible JSON blob; the casts below read typed fields off the blob after the request body has been parsed and validated. The DB row is the source of truth.
 */
plansRoutes.post('/', async (c) => {
  const userId = LOCAL_OWNER_ID;
  const rawBody = await parseJsonBody(c);
  const { validateBody, createPlanSchema } = await import('../middleware/validation.js');
  const body = validateBody(createPlanSchema, rawBody) satisfies CreatePlanInput;

  const service = getPlanService();
  const plan = await service.createPlan(userId, body);

  wsGateway.broadcast('data:changed', { entity: 'plan', action: 'created', id: plan.id });

  return apiResponse(
    c,
    {
      plan,
      message: 'Plan created successfully.',
    },
    201
  );
});

/**
 * GET /plans/stats - Get plan statistics
 *
 * Trust boundary: Plan step records are stored as a flexible JSON blob; the casts below read typed fields off the blob after the request body has been parsed and validated. The DB row is the source of truth.
 */
plansRoutes.get('/stats', async (c) => {
  const userId = LOCAL_OWNER_ID;
  const service = getPlanService();
  const stats = await service.getStats(userId);

  return apiResponse(c, stats);
});

/**
 * GET /plans/active - Get active plans
 *
 * Trust boundary: Plan step records are stored as a flexible JSON blob; the casts below read typed fields off the blob after the request body has been parsed and validated. The DB row is the source of truth.
 */
plansRoutes.get('/active', async (c) => {
  const userId = LOCAL_OWNER_ID;
  const service = getPlanService();
  const plans = await service.getActive(userId);

  return apiResponse(c, {
    plans,
    count: plans.length,
  });
});

/**
 * GET /plans/pending - Get pending plans
 *
 * Trust boundary: Plan step records are stored as a flexible JSON blob; the casts below read typed fields off the blob after the request body has been parsed and validated. The DB row is the source of truth.
 */
plansRoutes.get('/pending', async (c) => {
  const userId = LOCAL_OWNER_ID;
  const service = getPlanService();
  const plans = await service.getPending(userId);

  return apiResponse(c, {
    plans,
    count: plans.length,
  });
});

/**
 * GET /plans/:id - Get a specific plan
 *
 * Trust boundary: Plan step records are stored as a flexible JSON blob; the casts below read typed fields off the blob after the request body has been parsed and validated. The DB row is the source of truth.
 */
plansRoutes.get('/:id', async (c) => {
  const userId = LOCAL_OWNER_ID;
  const id = c.req.param('id');

  const service = getPlanService();
  const plan = await service.getPlan(userId, id);

  if (!plan) {
    return notFoundError(c, 'Plan', id);
  }

  // Get steps and history
  const steps = await service.getSteps(userId, id);
  const history = await service.getHistory(userId, id, 20);

  return apiResponse(c, {
    ...plan,
    steps,
    recentHistory: history,
  });
});

/**
 * PATCH /plans/:id - Update a plan
 *
 * Trust boundary: Plan step records are stored as a flexible JSON blob; the casts below read typed fields off the blob after the request body has been parsed and validated. The DB row is the source of truth.
 */
plansRoutes.patch('/:id', async (c) => {
  const userId = LOCAL_OWNER_ID;
  const id = c.req.param('id');
  const rawBody = await parseJsonBody(c);
  const { validateBody, updatePlanSchema } = await import('../middleware/validation.js');
  const body = validateBody(updatePlanSchema, rawBody) satisfies UpdatePlanInput;

  const service = getPlanService();
  const updated = await service.updatePlan(userId, id, body);

  if (!updated) {
    return notFoundError(c, 'Plan', id);
  }

  wsGateway.broadcast('data:changed', { entity: 'plan', action: 'updated', id });

  return apiResponse(c, updated);
});

// Factory-generated DELETE /:id route
const planCrudRoutes = createCrudRoutes<ReturnType<typeof getPlanService>>({
  entity: 'plan',
  serviceToken: Services.Plan,
  methods: ['delete'],
  serviceMethods: { delete: 'deletePlan' },
});
plansRoutes.route('/', planCrudRoutes);

// ============================================================================
// Plan Execution Routes
// ============================================================================

/**
 * POST /plans/:id/execute - Execute a plan
 *
 * Query params:
 *   - waveExecution: Enable parallel wave execution for dependency-aware plans (default: false)
 *   - maxConcurrent: Maximum concurrent steps in wave mode (default: 5)
 *
 * Trust boundary: Plan step records are stored as a flexible JSON blob; the casts below read typed fields off the blob after the request body has been parsed and validated. The DB row is the source of truth.
 */
plansRoutes.post('/:id/execute', async (c) => {
  const userId = LOCAL_OWNER_ID;
  const id = c.req.param('id');
  const waveExecution = c.req.query('waveExecution') === 'true';
  const maxConcurrent = getIntParam(c, 'maxConcurrent', 5, 1, 20);

  const service = getPlanService();
  const plan = await service.getPlan(userId, id);

  if (!plan) {
    return notFoundError(c, 'Plan', id);
  }

  if (plan.status === 'running') {
    return apiError(
      c,
      { code: ERROR_CODES.ALREADY_RUNNING, message: 'Plan is already running' },
      400
    );
  }

  try {
    log.info('Plan execution started', { userId, planId: id, name: plan.name, waveExecution });
    const executor = getPlanExecutor({ userId, enableWaveExecution: waveExecution, maxConcurrent });
    const result = await executor.execute(id);

    log.info('Plan execution completed', {
      userId,
      planId: id,
      status: result.status,
      completedSteps: result.completedSteps,
    });

    if (!isSuccessfulRunEnd(result.status)) {
      wsGateway.broadcast('data:changed', { entity: 'plan', action: 'updated', id });
      return apiError(
        c,
        {
          code: ERROR_CODES.EXECUTION_ERROR,
          message: result.error ?? `Plan execution ended with status: ${result.status}`,
        },
        500
      );
    }

    wsGateway.broadcast('data:changed', { entity: 'plan', action: 'updated', id });

    return apiResponse(c, {
      result,
      message: runEndMessage(result.status, 'Plan executed successfully.'),
    });
  } catch (error) {
    const errorMessage = getErrorMessage(error);
    return apiError(c, { code: ERROR_CODES.EXECUTION_ERROR, message: errorMessage }, 500);
  }
});

/**
 * POST /plans/:id/pause - Pause a running plan
 *
 * Trust boundary: Plan step records are stored as a flexible JSON blob; the casts below read typed fields off the blob after the request body has been parsed and validated. The DB row is the source of truth.
 */
plansRoutes.post('/:id/pause', async (c) => {
  const userId = LOCAL_OWNER_ID;
  const id = c.req.param('id');

  const service = getPlanService();
  const plan = await service.getPlan(userId, id);

  if (!plan) {
    return notFoundError(c, 'Plan', id);
  }

  try {
    const executor = getPlanExecutor({ userId });
    const paused = await executor.pause(id);

    if (paused) wsGateway.broadcast('data:changed', { entity: 'plan', action: 'updated', id });

    return apiResponse(c, {
      paused,
      message: paused ? 'Plan paused.' : 'Plan was not running.',
    });
  } catch (error) {
    const errorMessage = getErrorMessage(error);
    return apiError(c, { code: ERROR_CODES.PAUSE_ERROR, message: errorMessage }, 500);
  }
});

/**
 * POST /plans/:id/resume - Resume a paused plan
 *
 * Trust boundary: Plan step records are stored as a flexible JSON blob; the casts below read typed fields off the blob after the request body has been parsed and validated. The DB row is the source of truth.
 */
plansRoutes.post('/:id/resume', async (c) => {
  const userId = LOCAL_OWNER_ID;
  const id = c.req.param('id');

  const service = getPlanService();
  const plan = await service.getPlan(userId, id);

  if (!plan) {
    return notFoundError(c, 'Plan', id);
  }

  if (plan.status !== 'paused') {
    return apiError(c, { code: ERROR_CODES.NOT_PAUSED, message: 'Plan is not paused' }, 400);
  }

  try {
    const executor = getPlanExecutor({ userId });
    const result = await executor.resume(id);

    wsGateway.broadcast('data:changed', { entity: 'plan', action: 'updated', id });

    if (!isSuccessfulRunEnd(result.status)) {
      return apiError(
        c,
        {
          code: ERROR_CODES.RESUME_ERROR,
          message: result.error ?? `Plan resume ended with status: ${result.status}`,
        },
        500
      );
    }

    return apiResponse(c, {
      result,
      message: runEndMessage(result.status, 'Plan resumed.'),
    });
  } catch (error) {
    const errorMessage = getErrorMessage(error);
    return apiError(c, { code: ERROR_CODES.RESUME_ERROR, message: errorMessage }, 500);
  }
});

/**
 * POST /plans/:id/abort - Abort a running plan
 *
 * Trust boundary: Plan step records are stored as a flexible JSON blob; the casts below read typed fields off the blob after the request body has been parsed and validated. The DB row is the source of truth.
 */
plansRoutes.post('/:id/abort', async (c) => {
  const userId = LOCAL_OWNER_ID;
  const id = c.req.param('id');

  const service = getPlanService();
  const plan = await service.getPlan(userId, id);

  if (!plan) {
    return notFoundError(c, 'Plan', id);
  }

  try {
    const executor = getPlanExecutor({ userId });
    const aborted = await executor.abort(id);

    if (aborted) wsGateway.broadcast('data:changed', { entity: 'plan', action: 'updated', id });

    return apiResponse(c, {
      aborted,
      message: aborted ? 'Plan aborted.' : 'Plan was not running.',
    });
  } catch (error) {
    const errorMessage = getErrorMessage(error);
    return apiError(c, { code: ERROR_CODES.ABORT_ERROR, message: errorMessage }, 500);
  }
});

/**
 * POST /plans/:id/checkpoint - Create a checkpoint
 *
 * Trust boundary: Plan step records are stored as a flexible JSON blob; the casts below read typed fields off the blob after the request body has been parsed and validated. The DB row is the source of truth.
 */
plansRoutes.post('/:id/checkpoint', async (c) => {
  const userId = LOCAL_OWNER_ID;
  const id = c.req.param('id');
  const body = await c.req.json<{ data?: unknown }>().catch((): { data?: unknown } => ({}));

  const service = getPlanService();
  const plan = await service.getPlan(userId, id);

  if (!plan) {
    return notFoundError(c, 'Plan', id);
  }

  const dataStr = JSON.stringify(body.data ?? {});
  if (dataStr.length > 500000) {
    return apiError(
      c,
      {
        code: ERROR_CODES.PAYLOAD_TOO_LARGE,
        message: 'Checkpoint data exceeds maximum size (500KB)',
      },
      400
    );
  }

  try {
    const executor = getPlanExecutor({ userId });
    await executor.checkpoint(id, body.data);

    wsGateway.broadcast('data:changed', { entity: 'plan', action: 'updated', id });

    return apiResponse(c, {
      message: 'Checkpoint created.',
    });
  } catch (error) {
    const errorMessage = getErrorMessage(error);
    return apiError(c, { code: ERROR_CODES.CHECKPOINT_ERROR, message: errorMessage }, 500);
  }
});

/**
 * POST /plans/:id/start - Start a plan (alias for /execute)
 *
 * Trust boundary: Plan step records are stored as a flexible JSON blob; the casts below read typed fields off the blob after the request body has been parsed and validated. The DB row is the source of truth.
 */
plansRoutes.post('/:id/start', async (c) => {
  const userId = LOCAL_OWNER_ID;
  const id = c.req.param('id');

  const service = getPlanService();
  const plan = await service.getPlan(userId, id);

  if (!plan) {
    return notFoundError(c, 'Plan', id);
  }

  if (plan.status === 'running') {
    return apiError(
      c,
      { code: ERROR_CODES.ALREADY_RUNNING, message: 'Plan is already running' },
      400
    );
  }

  try {
    log.info('Plan execution started', { userId, planId: id, name: plan.name });
    const executor = getPlanExecutor({ userId });
    const result = await executor.execute(id);

    log.info('Plan execution completed', {
      userId,
      planId: id,
      status: result.status,
      completedSteps: result.completedSteps,
    });

    wsGateway.broadcast('data:changed', { entity: 'plan', action: 'updated', id });

    if (!isSuccessfulRunEnd(result.status)) {
      return apiError(
        c,
        {
          code: ERROR_CODES.EXECUTION_ERROR,
          message: result.error ?? `Plan execution ended with status: ${result.status}`,
        },
        500
      );
    }

    return apiResponse(c, {
      result,
      message: runEndMessage(result.status, 'Plan executed successfully.'),
    });
  } catch (error) {
    const errorMessage = getErrorMessage(error);
    return apiError(c, { code: ERROR_CODES.EXECUTION_ERROR, message: errorMessage }, 500);
  }
});

/**
 * POST /plans/:id/rollback - Rollback plan to last checkpoint
 *
 * Trust boundary: Plan step records are stored as a flexible JSON blob; the casts below read typed fields off the blob after the request body has been parsed and validated. The DB row is the source of truth.
 */
plansRoutes.post('/:id/rollback', async (c) => {
  const userId = LOCAL_OWNER_ID;
  const id = c.req.param('id');

  const service = getPlanService();
  const plan = await service.getPlan(userId, id);

  if (!plan) {
    return notFoundError(c, 'Plan', id);
  }

  if (!plan.checkpoint) {
    return apiError(
      c,
      { code: ERROR_CODES.NO_CHECKPOINT, message: 'No checkpoint available for rollback' },
      400
    );
  }

  try {
    const executor = getPlanExecutor({ userId });
    const checkpointData = await executor.restoreFromCheckpoint(id);

    // Reset failed/completed steps back to pending
    const steps = await service.getSteps(userId, id);
    if (steps.length > 200) {
      return apiError(
        c,
        {
          code: ERROR_CODES.BATCH_LIMIT_EXCEEDED,
          message: 'Too many steps in batch update (max 200)',
        },
        400
      );
    }
    for (const step of steps) {
      if (step.status === 'failed' || step.status === 'completed') {
        await service.updateStep(userId, step.id, {
          status: 'pending',
          error: undefined,
          result: undefined,
        });
      }
    }

    // Reset plan status to pending so it can be re-executed
    await service.updatePlan(userId, id, { status: 'pending' });
    await service.recalculateProgress(userId, id);
    await service.logEvent(userId, id, 'rollback', undefined, { checkpoint: checkpointData });

    wsGateway.broadcast('data:changed', { entity: 'plan', action: 'updated', id });

    return apiResponse(c, {
      message: 'Plan rolled back to last checkpoint.',
      checkpoint: checkpointData,
    });
  } catch (error) {
    const errorMessage = getErrorMessage(error);
    return apiError(c, { code: ERROR_CODES.ROLLBACK_ERROR, message: errorMessage }, 500);
  }
});

// ============================================================================
// Step Routes
// ============================================================================

/**
 * GET /plans/:id/steps - Get all steps for a plan
 *
 * Trust boundary: Plan step records are stored as a flexible JSON blob; the casts below read typed fields off the blob after the request body has been parsed and validated. The DB row is the source of truth.
 */
plansRoutes.get('/:id/steps', async (c) => {
  const userId = LOCAL_OWNER_ID;
  const id = c.req.param('id');

  const service = getPlanService();
  const plan = await service.getPlan(userId, id);

  if (!plan) {
    return notFoundError(c, 'Plan', id);
  }

  const steps = await service.getSteps(userId, id);

  return apiResponse(c, {
    planId: id,
    steps,
    count: steps.length,
  });
});

/**
 * POST /plans/:id/steps - Add a step to a plan
 *
 * Trust boundary: Plan step records are stored as a flexible JSON blob; the casts below read typed fields off the blob after the request body has been parsed and validated. The DB row is the source of truth.
 */
plansRoutes.post('/:id/steps', async (c) => {
  const userId = LOCAL_OWNER_ID;
  const id = c.req.param('id');
  const rawBody = await parseJsonBody(c);
  const { validateBody, createPlanStepSchema } = await import('../middleware/validation.js');
  const body = toCreatePlanStepInput(validateBody(createPlanStepSchema, rawBody));

  try {
    const service = getPlanService();
    const step = await service.addStep(userId, id, body);

    wsGateway.broadcast('data:changed', { entity: 'plan', action: 'updated', id });

    return apiResponse(
      c,
      {
        step,
        message: 'Step added successfully.',
      },
      201
    );
  } catch (error) {
    const errorMessage = getErrorMessage(error);
    return apiError(c, { code: ERROR_CODES.ADD_STEP_ERROR, message: errorMessage }, 500);
  }
});

/**
 * GET /plans/:id/steps/:stepId - Get a specific step
 *
 * Trust boundary: Plan step records are stored as a flexible JSON blob; the casts below read typed fields off the blob after the request body has been parsed and validated. The DB row is the source of truth.
 */
plansRoutes.get('/:id/steps/:stepId', async (c) => {
  const userId = LOCAL_OWNER_ID;
  const stepId = c.req.param('stepId');

  const service = getPlanService();
  const step = await service.getStep(userId, stepId);

  if (!step) {
    return notFoundError(c, 'Step', stepId);
  }

  return apiResponse(c, step);
});

/**
 * PATCH /plans/:id/steps/:stepId - Update a step
 *
 * Trust boundary: Plan step records are stored as a flexible JSON blob; the casts below read typed fields off the blob after the request body has been parsed and validated. The DB row is the source of truth.
 */
plansRoutes.patch('/:id/steps/:stepId', async (c) => {
  const userId = LOCAL_OWNER_ID;
  const stepId = c.req.param('stepId');
  const rawBody = await parseJsonBody(c);

  // Validate step update body
  const { validateBody, updatePlanStepSchema } = await import('../middleware/validation.js');
  const body = validateBody(updatePlanStepSchema, rawBody);

  const service = getPlanService();
  const updated = await service.updateStep(userId, stepId, body);

  if (!updated) {
    return notFoundError(c, 'Step', stepId);
  }

  wsGateway.broadcast('data:changed', { entity: 'plan', action: 'updated', id: c.req.param('id') });

  return apiResponse(c, updated);
});

// ============================================================================
// History Routes
// ============================================================================

/**
 * GET /plans/:id/history - Get history for a plan
 *
 * Trust boundary: Plan step records are stored as a flexible JSON blob; the casts below read typed fields off the blob after the request body has been parsed and validated. The DB row is the source of truth.
 */
plansRoutes.get('/:id/history', async (c) => {
  const userId = LOCAL_OWNER_ID;
  const id = c.req.param('id');
  const limit = getIntParam(c, 'limit', 50, 1, 200);

  const service = getPlanService();
  const plan = await service.getPlan(userId, id);

  if (!plan) {
    return notFoundError(c, 'Plan', id);
  }

  const history = await service.getHistory(userId, id, limit);

  return apiResponse(c, {
    planId: id,
    history,
    count: history.length,
  });
});

// ============================================================================
// Executor Status Routes
// ============================================================================

/**
 * GET /plans/executor/status - Get executor status
 *
 * Trust boundary: Plan step records are stored as a flexible JSON blob; the casts below read typed fields off the blob after the request body has been parsed and validated. The DB row is the source of truth.
 */
plansRoutes.get('/executor/status', (c) => {
  const userId = LOCAL_OWNER_ID;
  const executor = getPlanExecutor({ userId });

  return apiResponse(c, {
    runningPlans: executor.getRunningPlans(),
  });
});
