/**
 * Soul Agent Sub-Routes
 *
 * All /:agentId/* endpoints for agent operations:
 * memories, tools, versions, feedback.
 *
 * IMPORTANT: These routes must be mounted BEFORE the generic /:agentId catch-all.
 */

import { Hono } from 'hono';
import { getMemoryService } from '@ownpilot/core/services';
import type { SoulFeedback } from '@ownpilot/core/agent';
import { getSoulsRepository } from '../../db/repositories/souls.js';
import { getSharedToolRegistry } from '../../services/tool/executor.js';
import {
  apiResponse,
  apiError,
  ERROR_CODES,
  getErrorMessage,
  getPaginationParams,
} from '../helpers.js';
import { readBody, soulToolsSchema, soulFeedbackSchema } from '../../middleware/validation.js';

export const soulAgentRoutes = new Hono();

// Reserved keywords that cannot be agent IDs
const RESERVED_KEYWORDS = ['tools', 'deploy', 'memories'];

// ── GET /:agentId/memories — get agent memories ───────────────────────────

soulAgentRoutes.get('/:agentId/memories', async (c) => {
  try {
    const agentId = c.req.param('agentId');
    if (RESERVED_KEYWORDS.includes(agentId)) {
      return apiError(c, { code: ERROR_CODES.NOT_FOUND, message: 'Invalid agent ID' }, 404);
    }

    const { limit, offset } = getPaginationParams(c);
    const repo = getSoulsRepository();

    const soul = await repo.getByAgentId(agentId);
    if (!soul) {
      return apiError(c, { code: ERROR_CODES.NOT_FOUND, message: 'Soul not found' }, 404);
    }

    const memories = await getMemoryService().listMemories(agentId, { limit, offset });

    return apiResponse(c, {
      agentId,
      memories: memories.map(
        (m: { id: string; content: string; source?: string; createdAt?: Date }) => ({
          id: m.id,
          content: m.content,
          source: m.source,
          createdAt: m.createdAt,
        })
      ),
      learnings: soul.evolution.learnings.slice(-20),
    });
  } catch (err) {
    return apiError(c, { code: ERROR_CODES.INTERNAL_ERROR, message: getErrorMessage(err) }, 500);
  }
});

// ── GET /:agentId/tools — get all tools with permission status ────────────

soulAgentRoutes.get('/:agentId/tools', async (c) => {
  try {
    const agentId = c.req.param('agentId');
    if (RESERVED_KEYWORDS.includes(agentId)) {
      return apiError(c, { code: ERROR_CODES.NOT_FOUND, message: 'Invalid agent ID' }, 404);
    }

    const repo = getSoulsRepository();
    const soul = await repo.getByAgentId(agentId);
    if (!soul) {
      return apiError(c, { code: ERROR_CODES.NOT_FOUND, message: 'Soul not found' }, 404);
    }

    const toolRegistry = getSharedToolRegistry();

    if (!toolRegistry) {
      return apiError(
        c,
        { code: ERROR_CODES.INTERNAL_ERROR, message: 'Tool registry not available' },
        500
      );
    }

    const allTools = toolRegistry.getAllTools();
    const allowedTools = new Set(soul.autonomy.allowedActions ?? []);
    const blockedTools = new Set(soul.autonomy.blockedActions ?? []);

    const tools = allTools.map(({ definition, providerName }) => {
      const name = definition.name;
      let category = 'core';
      if (name.startsWith('mcp.')) category = 'mcp';
      else if (name.startsWith('custom.')) category = 'custom';
      else if (name.startsWith('ext.')) category = 'custom';
      else if (name.startsWith('skill.')) category = 'custom';
      else if (name.startsWith('plugin.')) category = 'mcp';

      let status: 'allowed' | 'blocked' | 'neutral' = 'neutral';
      if (blockedTools.has(name) || blockedTools.has(name.replace(/^.*?\./, ''))) {
        status = 'blocked';
      } else if (allowedTools.has(name) || allowedTools.has(name.replace(/^.*?\./, ''))) {
        status = 'allowed';
      }

      return {
        name,
        description: definition.description,
        category,
        status,
        provider: providerName,
      };
    });

    return apiResponse(c, {
      tools,
      allowed: Array.from(allowedTools),
      blocked: Array.from(blockedTools),
      summary: {
        total: tools.length,
        allowed: tools.filter((t) => t.status === 'allowed').length,
        blocked: tools.filter((t) => t.status === 'blocked').length,
        neutral: tools.filter((t) => t.status === 'neutral').length,
      },
    });
  } catch (err) {
    return apiError(c, { code: ERROR_CODES.INTERNAL_ERROR, message: getErrorMessage(err) }, 500);
  }
});

// ── PUT /:agentId/tools — update tool permissions ─────────────────────────

soulAgentRoutes.put('/:agentId/tools', async (c) => {
  try {
    const agentId = c.req.param('agentId');
    if (RESERVED_KEYWORDS.includes(agentId)) {
      return apiError(c, { code: ERROR_CODES.NOT_FOUND, message: 'Invalid agent ID' }, 404);
    }

    const body = await readBody(c, soulToolsSchema);
    const repo = getSoulsRepository();
    const soul = await repo.getByAgentId(agentId);
    if (!soul) {
      return apiError(c, { code: ERROR_CODES.NOT_FOUND, message: 'Soul not found' }, 404);
    }

    if (body.allowed !== undefined) {
      soul.autonomy.allowedActions = body.allowed;
    }
    if (body.blocked !== undefined) {
      soul.autonomy.blockedActions = body.blocked;
    }
    soul.updatedAt = new Date();
    await repo.update(soul);

    return apiResponse(c, {
      allowed: soul.autonomy.allowedActions,
      blocked: soul.autonomy.blockedActions,
    });
  } catch (err) {
    if (err instanceof Error && err.message.startsWith('Validation failed:'))
      return apiError(c, { code: ERROR_CODES.VALIDATION_ERROR, message: err.message }, 400);
    return apiError(c, { code: ERROR_CODES.INTERNAL_ERROR, message: getErrorMessage(err) }, 500);
  }
});

// ── GET /:agentId/versions — version history ────────

soulAgentRoutes.get('/:agentId/versions', async (c) => {
  try {
    const agentId = c.req.param('agentId');
    const { limit, offset } = getPaginationParams(c);
    const repo = getSoulsRepository();
    const soul = await repo.getByAgentId(agentId);
    if (!soul) {
      return apiError(c, { code: ERROR_CODES.NOT_FOUND, message: 'Soul not found' }, 404);
    }
    const versions = await repo.getVersions(soul.id, limit, offset);
    return apiResponse(c, versions);
  } catch (err) {
    return apiError(c, { code: ERROR_CODES.INTERNAL_ERROR, message: getErrorMessage(err) }, 500);
  }
});

// ── GET /:agentId/versions/:v — specific version ────

soulAgentRoutes.get('/:agentId/versions/:v', async (c) => {
  try {
    const agentId = c.req.param('agentId');
    const v = parseInt(c.req.param('v'), 10);
    const repo = getSoulsRepository();
    const soul = await repo.getByAgentId(agentId);
    if (!soul) {
      return apiError(c, { code: ERROR_CODES.NOT_FOUND, message: 'Soul not found' }, 404);
    }
    const version = await repo.getVersion(soul.id, v);
    if (!version) {
      return apiError(c, { code: ERROR_CODES.NOT_FOUND, message: 'Version not found' }, 404);
    }
    return apiResponse(c, version);
  } catch (err) {
    return apiError(c, { code: ERROR_CODES.INTERNAL_ERROR, message: getErrorMessage(err) }, 500);
  }
});

// ── POST /:agentId/feedback — apply feedback ────────

soulAgentRoutes.post('/:agentId/feedback', async (c) => {
  try {
    const agentId = c.req.param('agentId');
    const body = await readBody(c, soulFeedbackSchema);

    const repo = getSoulsRepository();
    const soul = await repo.getByAgentId(agentId);
    if (!soul) {
      return apiError(c, { code: ERROR_CODES.NOT_FOUND, message: 'Soul not found' }, 404);
    }

    // Create version snapshot
    await repo.createVersion(soul, body.content, body.source || 'user');

    const feedback: SoulFeedback = {
      id: crypto.randomUUID(),
      timestamp: new Date(),
      type: body.type,
      content: body.content,
      appliedToVersion: soul.evolution.version,
      source: (body.source || 'user') as SoulFeedback['source'],
    };

    switch (feedback.type) {
      case 'praise':
        soul.evolution.learnings.push(`Positive: ${feedback.content}`);
        break;
      case 'correction':
        soul.identity.boundaries.push(feedback.content);
        soul.evolution.learnings.push(`Correction: ${feedback.content}`);
        break;
      case 'directive':
        soul.purpose.goals.push(feedback.content);
        break;
      case 'personality_tweak':
        soul.evolution.mutableTraits.push(feedback.content);
        soul.evolution.learnings.push(`Personality: ${feedback.content}`);
        break;
    }

    if (soul.evolution.learnings.length > 50) {
      soul.evolution.learnings = soul.evolution.learnings.slice(-50);
    }
    soul.evolution.feedbackLog.push(feedback);
    if (soul.evolution.feedbackLog.length > 100) {
      soul.evolution.feedbackLog = soul.evolution.feedbackLog.slice(-100);
    }
    soul.evolution.version++;
    soul.updatedAt = new Date();
    await repo.update(soul);

    return apiResponse(c, soul);
  } catch (err) {
    if (err instanceof Error && err.message.startsWith('Validation failed:'))
      return apiError(c, { code: ERROR_CODES.VALIDATION_ERROR, message: err.message }, 400);
    return apiError(c, { code: ERROR_CODES.INTERNAL_ERROR, message: getErrorMessage(err) }, 500);
  }
});
