/**
 * Soul Routes — CRUD + evolution + versioning
 *
 * Implementation split:
 * - souls-deploy.ts:        POST /deploy — atomic agent+soul+trigger creation
 * - souls-agent-routes.ts:  /:agentId/* sub-routes (logs, memories, goals, etc.)
 * - souls.ts:               List, create, GET/PUT/DELETE /:agentId (this file)
 *
 * Route order matters in Hono:
 * 1. Static routes first (/)
 * 2. Specific sub-routes (/:agentId/versions, /:agentId/feedback, etc.)
 * 3. Generic dynamic route (/:agentId) - MUST be last
 */

import { Hono } from 'hono';
import type { AgentSoul } from '@ownpilot/core/agent';
import { getSoulsRepository } from '../../db/repositories/souls.js';
import { getHeartbeatLogRepository } from '../../db/repositories/heartbeats/log.js';
import { createTriggersRepository } from '../../db/repositories/triggers.js';
import { isValidHeartbeatCron, syncHeartbeatTriggers } from './heartbeat-triggers.js';
import {
  updateScheduledProfile,
  ProfileConfigurationValidationError,
} from '../../services/agent/profile-config.js';
import {
  apiResponse,
  apiError,
  ERROR_CODES,
  getErrorMessage,
  getPaginationParams,
} from '../helpers.js';
import { z } from 'zod';
import { readBody, createSoulSchema } from '../../middleware/validation.js';

// Import sub-routes
import { soulDeployRoutes } from './deploy.js';
import { soulAgentRoutes } from './agent-routes.js';

export const soulRoutes = new Hono();
type CreateSoulInput = Parameters<ReturnType<typeof getSoulsRepository>['create']>[0];

function stringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : [];
}

function normalizeSoulProvider(providerId: string | undefined): CreateSoulInput['provider'] {
  return providerId ? { providerId, modelId: 'default' } : undefined;
}

function normalizeSkillAccess(
  skillAccess: Record<string, unknown> | undefined
): CreateSoulInput['skillAccess'] {
  if (!skillAccess) return undefined;
  return {
    allowed: stringArray(skillAccess.allowed),
    blocked: stringArray(skillAccess.blocked),
  };
}

function coerceSoulField<T>(value: unknown): T {
  return value as T;
}

// Mount sub-routes (order matters: deploy + agent sub-routes BEFORE /:agentId catch-all)
soulRoutes.route('/', soulDeployRoutes);
soulRoutes.route('/', soulAgentRoutes);

// ── GET /stats — Aggregate soul/heartbeat statistics ────────────────────────

soulRoutes.get('/stats', async (c) => {
  try {
    const userId = c.get('userId') as string | undefined;
    // Reject unauthenticated requests — do not fall back to 'default'
    if ((!userId || userId === 'default') && !c.get('sessionAuthenticated')) {
      return apiError(
        c,
        { code: ERROR_CODES.UNAUTHORIZED, message: 'Authentication required' },
        401
      );
    }
    const hbRepo = getHeartbeatLogRepository();

    const stats = await hbRepo.getStats();

    return apiResponse(c, {
      totalCycles: stats.totalCycles,
      totalCost: stats.totalCost,
      avgDurationMs: stats.avgDurationMs,
      failureRate: stats.failureRate,
    });
  } catch (err) {
    return apiError(c, { code: ERROR_CODES.INTERNAL_ERROR, message: getErrorMessage(err) }, 500);
  }
});

// ── GET /health — Soul heartbeat health indicators ──────────────────────────

soulRoutes.get('/health', async (c) => {
  try {
    const userId = c.get('userId') as string | undefined;
    // Reject unauthenticated requests — do not fall back to 'default'
    if ((!userId || userId === 'default') && !c.get('sessionAuthenticated')) {
      return apiError(
        c,
        { code: ERROR_CODES.UNAUTHORIZED, message: 'Authentication required' },
        401
      );
    }
    const hbRepo = getHeartbeatLogRepository();

    const stats = await hbRepo.getStats();

    const signals: string[] = [];
    const recommendations: string[] = [];

    const score = stats.failureRate > 0.5 ? 30 : stats.failureRate > 0.2 ? 55 : 90;
    const status: 'healthy' | 'watch' | 'stuck' | 'failed' =
      stats.failureRate > 0.5 ? 'failed' : stats.failureRate > 0.2 ? 'watch' : 'healthy';

    if (stats.failureRate > 0.2) {
      signals.push(`high failure rate: ${(stats.failureRate * 100).toFixed(1)}%`);
      recommendations.push('Review failed heartbeat tasks and agent configuration');
    }

    return apiResponse(c, {
      status,
      score,
      signals,
      recommendations,
      totalCycles: stats.totalCycles,
      totalCost: stats.totalCost,
      failureRate: stats.failureRate,
    });
  } catch (err) {
    return apiError(c, { code: ERROR_CODES.INTERNAL_ERROR, message: getErrorMessage(err) }, 500);
  }
});

/**
 * Validate and protect core traits during soul evolution.
 * AGENT-HIGH-005: Core trait protection - prevents modification of core DNA.
 */
function validateEvolutionChanges(
  existing: AgentSoul,
  updates: Partial<AgentSoul>
): { valid: true } | { valid: false; error: string } {
  if (!updates.evolution) {
    return { valid: true };
  }

  const newCoreTraits = updates.evolution.coreTraits;
  const oldCoreTraits = existing.evolution.coreTraits;

  if (newCoreTraits !== undefined) {
    const isSame =
      newCoreTraits.length === oldCoreTraits.length &&
      newCoreTraits.every((trait: string, i: number) => trait === oldCoreTraits[i]);

    if (!isSame && oldCoreTraits.length > 0) {
      return {
        valid: false,
        error:
          'Core traits (DNA) cannot be modified after creation. Use mutableTraits for evolution.',
      };
    }
  }

  const oldMode = existing.evolution.evolutionMode;
  const newMode = updates.evolution.evolutionMode;

  if (newMode && newMode !== oldMode) {
    if (oldMode === 'manual' && newMode === 'autonomous') {
      return {
        valid: false,
        error:
          'Cannot transition directly from manual to autonomous evolution. Use supervised first.',
      };
    }
  }

  return { valid: true };
}

// ── GET / — list all souls ──────────────────────────

soulRoutes.get('/', async (c) => {
  try {
    const { limit, offset } = getPaginationParams(c);
    const rawUserId = c.get('userId') as string | undefined;
    const userId = rawUserId && rawUserId !== 'default' ? rawUserId : null;
    const repo = getSoulsRepository();
    const [souls, total] = await Promise.all([
      repo.list(userId, limit, offset),
      repo.count(userId),
    ]);
    return apiResponse(c, { items: souls, total, limit, offset });
  } catch (err) {
    return apiError(c, { code: ERROR_CODES.INTERNAL_ERROR, message: getErrorMessage(err) }, 500);
  }
});

// ── POST / — create soul ────────────────────────────

soulRoutes.post('/', async (c) => {
  try {
    const body = await readBody(c, createSoulSchema);

    const soulData: CreateSoulInput = {
      agentId: body.agentId,
      identity: coerceSoulField<CreateSoulInput['identity']>(body.identity),
      purpose: coerceSoulField<CreateSoulInput['purpose']>(body.purpose),
      autonomy: coerceSoulField<CreateSoulInput['autonomy']>(body.autonomy),
      heartbeat: coerceSoulField<CreateSoulInput['heartbeat']>(body.heartbeat),
      relationships: coerceSoulField<CreateSoulInput['relationships']>(body.relationships ?? {}),
      evolution: coerceSoulField<CreateSoulInput['evolution']>(body.evolution),
      bootSequence: coerceSoulField<CreateSoulInput['bootSequence']>(body.bootSequence ?? {}),
      provider: normalizeSoulProvider(body.provider),
      skillAccess: normalizeSkillAccess(body.skillAccess),
      workspaceId: body.workspaceId,
    };
    const soul = await getSoulsRepository().create(soulData);
    return apiResponse(c, soul, 201);
  } catch (err) {
    if (err instanceof Error && err.message.startsWith('Validation failed:'))
      return apiError(c, { code: ERROR_CODES.VALIDATION_ERROR, message: err.message }, 400);
    return apiError(c, { code: ERROR_CODES.INTERNAL_ERROR, message: getErrorMessage(err) }, 500);
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// GENERIC DYNAMIC ROUTES (/:agentId) - MUST be last
// These catch-all routes must come after all specific /:agentId/... routes
// ═══════════════════════════════════════════════════════════════════════════

// ── GET /:agentId — get soul by agent ID ────────────

soulRoutes.get('/:agentId', async (c) => {
  try {
    const agentId = c.req.param('agentId');
    const soul = await getSoulsRepository().getByAgentId(agentId);
    if (!soul) {
      return apiError(c, { code: ERROR_CODES.NOT_FOUND, message: 'Soul not found' }, 404);
    }
    return apiResponse(c, soul);
  } catch (err) {
    return apiError(c, { code: ERROR_CODES.INTERNAL_ERROR, message: getErrorMessage(err) }, 500);
  }
});

// ── PUT /:agentId — update soul ─────────────────────

soulRoutes.put('/:agentId', async (c) => {
  try {
    const agentId = c.req.param('agentId');
    const rawBody = await readBody(c, z.unknown());
    if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
      return apiError(
        c,
        { code: ERROR_CODES.VALIDATION_ERROR, message: 'Body must be an object' },
        400
      );
    }
    const body = rawBody as Partial<AgentSoul>;

    // Only allow explicitly listed fields — prevent mass assignment
    const allowedUpdates: Partial<AgentSoul> = {};
    if (body.identity !== undefined) allowedUpdates.identity = body.identity;
    if (body.purpose !== undefined) allowedUpdates.purpose = body.purpose;
    if (body.autonomy !== undefined) allowedUpdates.autonomy = body.autonomy;
    if (body.heartbeat !== undefined) allowedUpdates.heartbeat = body.heartbeat;
    if (body.relationships !== undefined) allowedUpdates.relationships = body.relationships;
    if (body.evolution !== undefined) allowedUpdates.evolution = body.evolution;
    if (body.bootSequence !== undefined) allowedUpdates.bootSequence = body.bootSequence;
    if (body.provider !== undefined) {
      // PATCH may send `provider` as a bare provider-id string (the same shape
      // the create endpoint accepts) or as a full {providerId, modelId} object.
      // Coerce a string into the object shape so we never persist a raw string,
      // which would leave soul.provider.providerId undefined at heartbeat time.
      allowedUpdates.provider =
        typeof body.provider === 'string' ? normalizeSoulProvider(body.provider) : body.provider;
    }
    if (body.skillAccess !== undefined) allowedUpdates.skillAccess = body.skillAccess;
    if (body.workspaceId !== undefined) allowedUpdates.workspaceId = body.workspaceId;

    const soul = await updateScheduledProfile(agentId, allowedUpdates, {
      validate: (existing, updated) => {
        const validation = validateEvolutionChanges(existing, allowedUpdates);
        if (!validation.valid) throw new ProfileConfigurationValidationError(validation.error);
        if (
          allowedUpdates.heartbeat &&
          updated.heartbeat.enabled &&
          updated.heartbeat.interval !== existing.heartbeat.interval &&
          !isValidHeartbeatCron(updated.heartbeat.interval)
        ) {
          throw new ProfileConfigurationValidationError(
            'heartbeat.interval must be a valid cron expression (e.g. "0 */6 * * *")'
          );
        }
      },
      afterSave: allowedUpdates.heartbeat
        ? async (updated) => {
            await syncHeartbeatTriggers(agentId, updated.heartbeat);
          }
        : undefined,
    });
    if (!soul) return apiError(c, { code: ERROR_CODES.NOT_FOUND, message: 'Soul not found' }, 404);
    return apiResponse(c, soul);
  } catch (err) {
    if (err instanceof ProfileConfigurationValidationError)
      return apiError(c, { code: err.code, message: err.message }, 400);
    if (err instanceof Error && err.message.startsWith('Validation failed:'))
      return apiError(c, { code: ERROR_CODES.VALIDATION_ERROR, message: err.message }, 400);
    return apiError(c, { code: ERROR_CODES.INTERNAL_ERROR, message: getErrorMessage(err) }, 500);
  }
});

// ── DELETE /:agentId — delete soul ──────────────────

soulRoutes.delete('/:agentId', async (c) => {
  try {
    const agentId = c.req.param('agentId');
    // Drop the soul's heartbeat schedule first (as crew delete does): without
    // a soul it would keep waking run_heartbeat every interval, forever.
    await createTriggersRepository().deleteHeartbeatTriggersForAgent(agentId);
    const deleted = await getSoulsRepository().delete(agentId);
    if (!deleted) {
      return apiError(c, { code: ERROR_CODES.NOT_FOUND, message: 'Soul not found' }, 404);
    }
    return apiResponse(c, { deleted: true });
  } catch (err) {
    return apiError(c, { code: ERROR_CODES.INTERNAL_ERROR, message: getErrorMessage(err) }, 500);
  }
});
