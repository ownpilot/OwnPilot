/**
 * Productivity Routes
 *
 * API for Pomodoro, Habits, and Captures functionality
 */

import { LOCAL_OWNER_ID } from '../config/defaults.js';
import { Hono } from 'hono';
import { z } from 'zod';
import { PomodoroRepository, type UpdateSettingsInput } from '../db/repositories/pomodoro.js';
import { HabitsRepository, type UpdateHabitInput } from '../db/repositories/habits.js';
import { CapturesRepository } from '../db/repositories/captures.js';
import {
  apiResponse,
  apiError,
  getIntParam,
  ERROR_CODES,
  validateQueryEnum,
  notFoundError,
} from './helpers.js';
import {
  validateBody,
  startPomodoroSchema,
  createHabitSchema,
  createCaptureSchema,
  processCaptureSchema,
} from '../middleware/validation.js';
import { wsGateway } from '../ws/server.js';
import { pagination } from '../middleware/pagination.js';

export const productivityRoutes = new Hono();

// =============================================================================
// POMODORO ROUTES
// =============================================================================

const pomodoroRoutes = new Hono();

// Get repository instance
function getPomodoroRepo(userId = 'default'): PomodoroRepository {
  return new PomodoroRepository(userId);
}

/**
 * GET /pomodoro/session - Get active session
 */
pomodoroRoutes.get('/session', async (c) => {
  const userId = LOCAL_OWNER_ID;
  const repo = getPomodoroRepo(userId);
  const session = await repo.getActiveSession();

  return apiResponse(c, { session });
});

/**
 * POST /pomodoro/session/start - Start a new session
 */
pomodoroRoutes.post('/session/start', async (c) => {
  try {
    const userId = LOCAL_OWNER_ID;
    const body = validateBody(startPomodoroSchema, await c.req.json());

    const repo = getPomodoroRepo(userId);

    // Check for active session
    const active = await repo.getActiveSession();
    if (active) {
      return apiError(
        c,
        { code: ERROR_CODES.SESSION_ACTIVE, message: 'A session is already running' },
        400
      );
    }

    const session = await repo.startSession(body);

    wsGateway.broadcast('data:changed', { entity: 'pomodoro', action: 'created', id: session.id });

    return apiResponse(c, { session, message: `${body.type} session started!` }, 201);
  } catch (err) {
    if (err instanceof Error && err.message.startsWith('Validation failed:'))
      return apiError(c, { code: ERROR_CODES.VALIDATION_ERROR, message: err.message }, 400);
    throw err;
  }
});

/**
 * POST /pomodoro/session/:id/complete - Complete a session
 */
pomodoroRoutes.post('/session/:id/complete', async (c) => {
  const userId = LOCAL_OWNER_ID;
  const id = c.req.param('id');

  const repo = getPomodoroRepo(userId);
  const session = await repo.completeSession(id);

  if (!session) {
    return notFoundError(c, 'Session', id);
  }

  wsGateway.broadcast('data:changed', { entity: 'pomodoro', action: 'updated', id });

  return apiResponse(c, { session, message: 'Session completed!' });
});

/**
 * POST /pomodoro/session/:id/interrupt - Interrupt a session
 */
pomodoroRoutes.post('/session/:id/interrupt', async (c) => {
  const userId = LOCAL_OWNER_ID;
  const id = c.req.param('id');
  const body = await c.req.json<{ reason?: string }>().catch((): { reason?: string } => ({}));

  const repo = getPomodoroRepo(userId);
  const session = await repo.interruptSession(id, body.reason);

  if (!session) {
    return notFoundError(c, 'Session', id);
  }

  wsGateway.broadcast('data:changed', { entity: 'pomodoro', action: 'updated', id });

  return apiResponse(c, { session, message: 'Session interrupted.' });
});

/**
 * GET /pomodoro/sessions - List sessions
 */
pomodoroRoutes.get('/sessions', async (c) => {
  const userId = LOCAL_OWNER_ID;
  const type = validateQueryEnum(c.req.query('type'), [
    'work',
    'short_break',
    'long_break',
  ] as const);
  const limit = getIntParam(c, 'limit', 20, 1, 100);

  const repo = getPomodoroRepo(userId);
  const sessions = await repo.listSessions({ type, limit });

  return apiResponse(c, { sessions, count: sessions.length });
});

/**
 * GET /pomodoro/settings - Get settings
 */
pomodoroRoutes.get('/settings', async (c) => {
  const userId = LOCAL_OWNER_ID;
  const repo = getPomodoroRepo(userId);
  const settings = await repo.getSettings();

  return apiResponse(c, settings);
});

/**
 * PATCH /pomodoro/settings - Update settings
 */
pomodoroRoutes.patch('/settings', async (c) => {
  const userId = LOCAL_OWNER_ID;
  const body = await c.req.json<UpdateSettingsInput>().catch(() => null);
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return apiError(c, { code: ERROR_CODES.VALIDATION_ERROR, message: 'Invalid JSON body' }, 400);
  }

  const repo = getPomodoroRepo(userId);
  const settings = await repo.updateSettings(body);

  wsGateway.broadcast('data:changed', { entity: 'pomodoro', action: 'updated' });

  return apiResponse(c, settings);
});

/**
 * GET /pomodoro/stats - Get statistics
 */
pomodoroRoutes.get('/stats', async (c) => {
  const userId = LOCAL_OWNER_ID;
  const repo = getPomodoroRepo(userId);
  const stats = await repo.getTotalStats();
  const today = await repo.getDailyStats();

  return apiResponse(c, { ...stats, today });
});

/**
 * GET /pomodoro/stats/daily/:date - Get daily stats
 */
pomodoroRoutes.get('/stats/daily/:date', async (c) => {
  const userId = LOCAL_OWNER_ID;
  const date = c.req.param('date');

  const repo = getPomodoroRepo(userId);
  const stats = await repo.getDailyStats(date);

  return apiResponse(
    c,
    stats ?? {
      date,
      completedSessions: 0,
      totalWorkMinutes: 0,
      totalBreakMinutes: 0,
      interruptions: 0,
    }
  );
});

// =============================================================================
// HABITS ROUTES
// =============================================================================

const habitsRoutes = new Hono();

function getHabitsRepo(userId = 'default'): HabitsRepository {
  return new HabitsRepository(userId);
}

/**
 * GET /habits - List habits
 */
habitsRoutes.get('/', async (c) => {
  const userId = LOCAL_OWNER_ID;
  const category = c.req.query('category');
  const isArchived = c.req.query('archived') === 'true';

  const repo = getHabitsRepo(userId);
  const habits = await repo.list({ category: category ?? undefined, isArchived });

  return apiResponse(c, { habits, count: habits.length });
});

/**
 * POST /habits - Create a habit
 */
habitsRoutes.post('/', async (c) => {
  try {
    const userId = LOCAL_OWNER_ID;
    const body = validateBody(createHabitSchema, await c.req.json());

    const repo = getHabitsRepo(userId);
    const habit = await repo.create(body);

    wsGateway.broadcast('data:changed', { entity: 'habit', action: 'created', id: habit.id });

    return apiResponse(c, { habit, message: 'Habit created!' }, 201);
  } catch (err) {
    if (err instanceof Error && err.message.startsWith('Validation failed:'))
      return apiError(c, { code: ERROR_CODES.VALIDATION_ERROR, message: err.message }, 400);
    throw err;
  }
});

/**
 * GET /habits/today - Get today's habits with status
 */
habitsRoutes.get('/today', async (c) => {
  const userId = LOCAL_OWNER_ID;
  const repo = getHabitsRepo(userId);
  const progress = await repo.getTodayProgress();

  return apiResponse(c, progress);
});

/**
 * GET /habits/categories - Get all categories
 */
habitsRoutes.get('/categories', async (c) => {
  const userId = LOCAL_OWNER_ID;
  const repo = getHabitsRepo(userId);
  const categories = await repo.getCategories();

  return apiResponse(c, { categories });
});

/**
 * GET /habits/:id - Get a habit
 */
habitsRoutes.get('/:id', async (c) => {
  const userId = LOCAL_OWNER_ID;
  const id = c.req.param('id');

  const repo = getHabitsRepo(userId);
  const stats = await repo.getHabitStats(id);

  if (!stats) {
    return notFoundError(c, 'Habit', id);
  }

  return apiResponse(c, stats);
});

/**
 * PATCH /habits/:id - Update a habit
 */
// Same rules as POST /habits (and the update_habit tool). Unchecked, a bad
// frequency / fractional targetCount was a Postgres 500, and targetCount 0,
// targetDays [7] or an empty name were stored.
const updateHabitSchema = createHabitSchema
  .partial()
  .extend({ isArchived: z.boolean().optional() });

habitsRoutes.patch('/:id', async (c) => {
  try {
    const userId = LOCAL_OWNER_ID;
    const id = c.req.param('id');
    const body: UpdateHabitInput = validateBody(updateHabitSchema, await c.req.json());

    const repo = getHabitsRepo(userId);
    const habit = await repo.update(id, body);

    if (!habit) {
      return notFoundError(c, 'Habit', id);
    }

    wsGateway.broadcast('data:changed', { entity: 'habit', action: 'updated', id });

    return apiResponse(c, habit);
  } catch (err) {
    if (err instanceof Error && err.message.startsWith('Validation failed:'))
      return apiError(c, { code: ERROR_CODES.VALIDATION_ERROR, message: err.message }, 400);
    throw err;
  }
});

/**
 * DELETE /habits/:id - Delete a habit
 */
habitsRoutes.delete('/:id', async (c) => {
  const userId = LOCAL_OWNER_ID;
  const id = c.req.param('id');

  const repo = getHabitsRepo(userId);
  const deleted = await repo.delete(id);

  if (!deleted) {
    return notFoundError(c, 'Habit', id);
  }

  wsGateway.broadcast('data:changed', { entity: 'habit', action: 'deleted', id });

  return apiResponse(c, { message: 'Habit deleted.' });
});

/**
 * POST /habits/:id/archive - Archive a habit
 */
habitsRoutes.post('/:id/archive', async (c) => {
  const userId = LOCAL_OWNER_ID;
  const id = c.req.param('id');

  const repo = getHabitsRepo(userId);
  const habit = await repo.archive(id);

  if (!habit) {
    return notFoundError(c, 'Habit', id);
  }

  wsGateway.broadcast('data:changed', { entity: 'habit', action: 'updated', id });

  return apiResponse(c, { habit, message: 'Habit archived.' });
});

const habitLogSchema = z.object({
  date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'expected YYYY-MM-DD')
    .refine((value) => {
      const [y, m, d] = value.split('-').map(Number) as [number, number, number];
      const date = new Date(Date.UTC(y, m - 1, d));
      return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
    }, 'not a calendar day')
    .optional(),
  count: z.number().int().min(1).max(1000).optional(),
  notes: z.string().max(2000).optional(),
});

/**
 * POST /habits/:id/log - Log habit completion
 */
habitsRoutes.post('/:id/log', async (c) => {
  const userId = LOCAL_OWNER_ID;
  const id = c.req.param('id');
  const raw = await c.req.json<unknown>().catch(() => ({}));
  // The body goes straight into habit_logs (date TEXT, count INTEGER): an
  // unchecked count was a cast error (1.5 -> 500) or string-concatenated onto
  // the day's existing count (1 + "2" = 12), and a malformed date was stored
  // and fed NaN into the streak math.
  const parsed = habitLogSchema.safeParse(raw ?? {});
  if (!parsed.success) {
    return apiError(
      c,
      {
        code: ERROR_CODES.VALIDATION_ERROR,
        message: `Validation failed: ${parsed.error.issues
          .map((i) => `${i.path.join('.') || 'body'}: ${i.message}`)
          .join('; ')}`,
      },
      400
    );
  }

  const repo = getHabitsRepo(userId);
  const log = await repo.logHabit(id, parsed.data);

  if (!log) {
    return notFoundError(c, 'Habit', id);
  }

  // Get updated habit stats
  const habit = await repo.get(id);

  wsGateway.broadcast('data:changed', { entity: 'habit', action: 'updated', id });

  return apiResponse(c, { log, habit, message: 'Habit logged!' });
});

/**
 * GET /habits/:id/logs - Get habit logs
 */
habitsRoutes.get('/:id/logs', async (c) => {
  const userId = LOCAL_OWNER_ID;
  const id = c.req.param('id');
  const startDate = c.req.query('startDate');
  const endDate = c.req.query('endDate');
  const limit = getIntParam(c, 'limit', 30, 1, 100);

  const repo = getHabitsRepo(userId);
  const logs = await repo.getLogs(id, {
    startDate: startDate ?? undefined,
    endDate: endDate ?? undefined,
    limit,
  });

  return apiResponse(c, { logs, count: logs.length });
});

// =============================================================================
// CAPTURES ROUTES
// =============================================================================

const capturesRoutes = new Hono();

function getCapturesRepo(userId = 'default'): CapturesRepository {
  return new CapturesRepository(userId);
}

/**
 * GET /captures - List captures
 */
capturesRoutes.get('/', pagination(), async (c) => {
  const userId = LOCAL_OWNER_ID;
  const type = validateQueryEnum(c.req.query('type'), [
    'idea',
    'thought',
    'todo',
    'link',
    'quote',
    'snippet',
    'question',
    'other',
  ] as const);
  const tag = c.req.query('tag');
  const processed = c.req.query('processed');
  const { limit, offset } = c.get('pagination')!;

  const repo = getCapturesRepo(userId);
  const captures = await repo.list({
    type,
    tag: tag ?? undefined,
    processed: processed === 'true' ? true : processed === 'false' ? false : undefined,
    limit,
    offset,
  });

  return apiResponse(c, { captures, count: captures.length, limit, offset });
});

/**
 * POST /captures - Create a capture
 */
capturesRoutes.post('/', async (c) => {
  try {
    const userId = LOCAL_OWNER_ID;
    const body = validateBody(createCaptureSchema, await c.req.json());

    const repo = getCapturesRepo(userId);
    const capture = await repo.create(body);
    const inboxCount = await repo.getInboxCount();

    wsGateway.broadcast('data:changed', { entity: 'capture', action: 'created', id: capture.id });

    return apiResponse(
      c,
      {
        capture,
        inboxCount,
        message: 'Captured!',
      },
      201
    );
  } catch (err) {
    if (err instanceof Error && err.message.startsWith('Validation failed:'))
      return apiError(c, { code: ERROR_CODES.VALIDATION_ERROR, message: err.message }, 400);
    throw err;
  }
});

/**
 * GET /captures/inbox - Get unprocessed captures
 */
capturesRoutes.get('/inbox', async (c) => {
  const userId = LOCAL_OWNER_ID;
  const limit = getIntParam(c, 'limit', 10, 1, 50);

  const repo = getCapturesRepo(userId);
  const captures = await repo.getInbox(limit);
  const totalUnprocessed = await repo.getInboxCount();

  // Group by type
  const byType: Record<string, number> = {};
  captures.forEach((cap) => {
    byType[cap.type] = (byType[cap.type] || 0) + 1;
  });

  return apiResponse(c, {
    inbox: captures,
    count: captures.length,
    totalUnprocessed,
    byType,
    message:
      captures.length === 0
        ? 'Inbox is empty! Great job processing your captures.'
        : `${totalUnprocessed} items need processing`,
  });
});

/**
 * GET /captures/stats - Get capture statistics
 */
capturesRoutes.get('/stats', async (c) => {
  const userId = LOCAL_OWNER_ID;
  const repo = getCapturesRepo(userId);
  const stats = await repo.getStats();

  return apiResponse(c, stats);
});

/**
 * GET /captures/:id - Get a capture
 */
capturesRoutes.get('/:id', async (c) => {
  const userId = LOCAL_OWNER_ID;
  const id = c.req.param('id');

  const repo = getCapturesRepo(userId);
  const capture = await repo.get(id);

  if (!capture) {
    return notFoundError(c, 'Capture', id);
  }

  return apiResponse(c, capture);
});

/**
 * POST /captures/:id/process - Process a capture
 */
capturesRoutes.post('/:id/process', async (c) => {
  try {
    const userId = LOCAL_OWNER_ID;
    const id = c.req.param('id');
    const body = validateBody(processCaptureSchema, await c.req.json());

    const repo = getCapturesRepo(userId);
    const capture = await repo.process(id, body);

    if (!capture) {
      return notFoundError(c, 'Capture', id);
    }

    wsGateway.broadcast('data:changed', { entity: 'capture', action: 'updated', id });

    return apiResponse(c, {
      capture,
      message:
        body.processedAsType === 'discarded'
          ? 'Capture discarded.'
          : `Capture marked as ${body.processedAsType}.`,
    });
  } catch (err) {
    if (err instanceof Error && err.message.startsWith('Validation failed:'))
      return apiError(c, { code: ERROR_CODES.VALIDATION_ERROR, message: err.message }, 400);
    throw err;
  }
});

/**
 * DELETE /captures/:id - Delete a capture
 */
capturesRoutes.delete('/:id', async (c) => {
  const userId = LOCAL_OWNER_ID;
  const id = c.req.param('id');

  const repo = getCapturesRepo(userId);
  const deleted = await repo.delete(id);

  if (!deleted) {
    return notFoundError(c, 'Capture', id);
  }

  wsGateway.broadcast('data:changed', { entity: 'capture', action: 'deleted', id });

  return apiResponse(c, { message: 'Capture deleted.' });
});

// =============================================================================
// Mount sub-routes
// =============================================================================

productivityRoutes.route('/pomodoro', pomodoroRoutes);
productivityRoutes.route('/habits', habitsRoutes);
productivityRoutes.route('/captures', capturesRoutes);
