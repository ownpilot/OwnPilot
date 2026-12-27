/** The request logs: what was asked of which model, how long it took and what it cost. */

import { Hono } from 'hono';
import { LOCAL_OWNER_ID, MAX_DAYS_LOOKBACK } from '../../config/defaults.js';
import { LogsRepository } from '../../db/repositories/index.js';
import {
  apiResponse,
  getIntParam,
  getPaginationParams,
  notFoundError,
  validateQueryEnum,
} from '../helpers.js';

const LOG_TYPES = ['chat', 'completion', 'embedding', 'tool', 'agent', 'other'] as const;
/** Older than any log, and still a date that JavaScript can write. */
const MAX_LOG_RETENTION_DAYS = 36_500;

const logsRepo = () => new LogsRepository(LOCAL_OWNER_ID);

export const chatLogsRoutes = new Hono();

chatLogsRoutes.get('/', async (c) => {
  const { limit, offset } = getPaginationParams(c, 100);
  const errors = c.req.query('errors');
  const query = {
    type: validateQueryEnum(c.req.query('type'), LOG_TYPES),
    hasError: errors === 'true' ? true : errors === 'false' ? false : undefined,
    conversationId: c.req.query('conversationId'),
  };
  const repo = logsRepo();
  const [logs, total] = await Promise.all([
    repo.list({ ...query, limit, offset }),
    repo.count(query),
  ]);

  return apiResponse(c, {
    logs: logs.map((log) => ({
      id: log.id,
      type: log.type,
      conversationId: log.conversationId,
      provider: log.provider,
      model: log.model,
      statusCode: log.statusCode,
      durationMs: log.durationMs,
      inputTokens: log.inputTokens,
      outputTokens: log.outputTokens,
      error: log.error,
      createdAt: log.createdAt.toISOString(),
    })),
    total,
    limit,
    offset,
  });
});

chatLogsRoutes.get('/stats', async (c) => {
  const start = new Date();
  start.setDate(start.getDate() - getIntParam(c, 'days', 7, 1, MAX_DAYS_LOOKBACK));
  return apiResponse(c, await logsRepo().getStats(start));
});

chatLogsRoutes.get('/:id', async (c) => {
  const id = c.req.param('id');
  const log = await logsRepo().getLog(id);
  return log ? apiResponse(c, log) : notFoundError(c, 'Log', id);
});

/** Query: `all=true`, or `olderThanDays` (30 when it is absent). */
chatLogsRoutes.delete('/', async (c) => {
  if (c.req.query('all') === 'true') {
    return apiResponse(c, { deleted: await logsRepo().clearAll(), mode: 'all' });
  }
  const days = getIntParam(c, 'olderThanDays', 30, 1, MAX_LOG_RETENTION_DAYS);
  const deleted = await logsRepo().deleteOldLogs(days);
  return apiResponse(c, { deleted, mode: `older than ${days} days` });
});
