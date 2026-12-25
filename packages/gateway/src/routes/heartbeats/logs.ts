/**
 * Heartbeat Log Routes — audit trail API
 *
 * `heartbeat_log.agent_id` is the SOUL's agent id (written by the soul
 * HeartbeatRunner), not a row of the NL-to-cron `heartbeats` table — so these
 * routes must not scope through the repository's `*ByUser` / `isAgentOwnedByUser`
 * helpers, which join `heartbeats` and therefore never match a soul cycle.
 * The gateway is single-tenant (LOCAL_OWNER_ID), so every logged cycle belongs
 * to the owner; per-agent access is gated on the agent having a soul.
 */

import { Hono } from 'hono';
import { getHeartbeatLogRepository } from '../../db/repositories/heartbeats/log.js';
import { getSoulsRepository } from '../../db/repositories/souls.js';
import {
  apiResponse,
  apiError,
  ERROR_CODES,
  getErrorMessage,
  getPaginationParams,
} from '../helpers.js';

export const heartbeatLogRoutes = new Hono();

async function soulExists(agentId: string): Promise<boolean> {
  return (await getSoulsRepository().getByAgentId(agentId)) !== null;
}

// ── GET / — list heartbeat logs (paginated) ─────

heartbeatLogRoutes.get('/', async (c) => {
  try {
    const { limit, offset } = getPaginationParams(c);
    const repo = getHeartbeatLogRepository();
    const [logs, total] = await Promise.all([repo.list(limit, offset), repo.count()]);
    return apiResponse(c, { items: logs, total, limit, offset });
  } catch (err) {
    return apiError(c, { code: ERROR_CODES.INTERNAL_ERROR, message: getErrorMessage(err) }, 500);
  }
});

// ── GET /agent/:id — logs for a specific (soul) agent ──────

heartbeatLogRoutes.get('/agent/:id', async (c) => {
  try {
    const agentId = c.req.param('id');

    if (!(await soulExists(agentId))) {
      return apiError(c, { code: ERROR_CODES.NOT_FOUND, message: 'Agent not found' }, 404);
    }

    const { limit, offset } = getPaginationParams(c);
    const logs = await getHeartbeatLogRepository().listByAgent(agentId, limit, offset);
    return apiResponse(c, logs);
  } catch (err) {
    return apiError(c, { code: ERROR_CODES.INTERNAL_ERROR, message: getErrorMessage(err) }, 500);
  }
});

// ── GET /stats — aggregate statistics ───────────────

heartbeatLogRoutes.get('/stats', async (c) => {
  try {
    const agentId = c.req.query('agentId');

    if (agentId && !(await soulExists(agentId))) {
      return apiError(c, { code: ERROR_CODES.NOT_FOUND, message: 'Agent not found' }, 404);
    }

    const stats = await getHeartbeatLogRepository().getStats(agentId || undefined);
    return apiResponse(c, stats);
  } catch (err) {
    return apiError(c, { code: ERROR_CODES.INTERNAL_ERROR, message: getErrorMessage(err) }, 500);
  }
});
