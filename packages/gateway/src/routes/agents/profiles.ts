/** Unified read-only directory for chat identities and scheduled profile features. */
import { Hono } from 'hono';
import { agentsRepo } from '../../db/repositories/agents/index.js';
import { getSoulsRepository } from '../../db/repositories/souls.js';
import { resolveRecordTools } from '../../services/agent/cache.js';
import {
  apiResponse,
  apiError,
  ERROR_CODES,
  getErrorMessage,
  getPaginationParams,
} from '../helpers.js';

export const profileDirectoryRoutes = new Hono();
profileDirectoryRoutes.get('/', async (c) => {
  const kind = c.req.query('kind') ?? 'all';
  const search = (c.req.query('search') ?? '').trim();
  if (!['all', 'chat', 'scheduled'].includes(kind) || search.length > 200) {
    return apiError(
      c,
      { code: ERROR_CODES.VALIDATION_ERROR, message: 'Invalid profile filter or search query' },
      400
    );
  }
  const filter = { kind: kind as 'all' | 'chat' | 'scheduled', search };
  const { limit, offset } = getPaginationParams(c, 100, 100);
  try {
    const [records, total] = await Promise.all([
      agentsRepo.getDirectoryPage(limit, offset, filter),
      agentsRepo.countDirectory(filter),
    ]);
    const profiles = await getSoulsRepository().listByAgentIds(records.map((record) => record.id));
    const byId = new Map(profiles.map((profile) => [profile.agentId, profile]));
    const items = records.map((record) => ({
      id: record.id,
      name: record.name,
      provider: record.provider,
      model: record.model,
      tools: resolveRecordTools(record.config).tools,
      createdAt: record.createdAt.toISOString(),
      updatedAt: record.updatedAt.toISOString(),
      hasChatProfile: record.hasChatProfile,
      scheduledProfile: byId.get(record.id) ?? null,
    }));
    return apiResponse(c, {
      items,
      total,
      limit,
      offset,
      hasMore: items.length > 0 && offset + limit < total && offset + limit <= 10000,
    });
  } catch (error) {
    return apiError(c, { code: ERROR_CODES.INTERNAL_ERROR, message: getErrorMessage(error) }, 500);
  }
});
