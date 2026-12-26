/**
 * Channel Bridge Routes
 *
 * REST API for managing cross-channel message bridges (UCP).
 */

import { LOCAL_OWNER_ID } from '../config/defaults.js';
import { Hono } from 'hono';
import { ChannelBridgesRepository } from '../db/repositories/channels/bridges.js';
import { apiResponse, apiError, ERROR_CODES, getErrorMessage } from './helpers.js';
import { validateBody, createBridgeSchema, updateBridgeSchema } from '../middleware/validation.js';
import { reloadChannelBridges } from '../channels/bridge-runtime.js';

export const bridgeRoutes = new Hono();

function getRepo(): ChannelBridgesRepository {
  return new ChannelBridgesRepository();
}

// =============================================================================
// GET / - List all bridges
// =============================================================================

bridgeRoutes.get('/', async (c) => {
  try {
    const repo = getRepo();
    const userId = LOCAL_OWNER_ID;
    const channelId = c.req.query('channelId');

    // Scope to the requesting user — getAll() would leak every user's bridges.
    let bridges = channelId ? await repo.getByChannel(channelId) : await repo.listForUser(userId);

    // If filtering by channel, intersect with the user's owned set.
    if (channelId) {
      const owned = new Set((await repo.listForUser(userId)).map((b) => b.id));
      bridges = bridges.filter((b) => owned.has(b.id));
    }

    return apiResponse(c, bridges);
  } catch (e) {
    return apiError(c, { code: ERROR_CODES.INTERNAL_ERROR, message: getErrorMessage(e) }, 500);
  }
});

// =============================================================================
// GET /:id - Get a specific bridge
// =============================================================================

bridgeRoutes.get('/:id', async (c) => {
  try {
    const repo = getRepo();
    const userId = LOCAL_OWNER_ID;
    const id = c.req.param('id');

    const bridge = await repo.getById(id);
    if (!bridge) {
      return apiError(c, { code: ERROR_CODES.NOT_FOUND, message: 'Bridge not found' }, 404);
    }

    if (!(await repo.isOwnedByUser(id, userId))) {
      return apiError(c, { code: ERROR_CODES.FORBIDDEN, message: 'Access denied' }, 403);
    }

    return apiResponse(c, bridge);
  } catch (e) {
    return apiError(c, { code: ERROR_CODES.INTERNAL_ERROR, message: getErrorMessage(e) }, 500);
  }
});

// =============================================================================
// POST / - Create a new bridge
// =============================================================================

bridgeRoutes.post('/', async (c) => {
  try {
    const userId = LOCAL_OWNER_ID;
    // IDOR-017: Reject unauthenticated requests
    if (userId === 'default' && !c.get('sessionAuthenticated')) {
      return apiError(
        c,
        { code: ERROR_CODES.UNAUTHORIZED, message: 'Authentication required' },
        401
      );
    }

    const rawBody = await c.req.json().catch(() => null);
    if (rawBody === null) {
      return apiError(c, { code: ERROR_CODES.VALIDATION_ERROR, message: 'Invalid JSON body' }, 400);
    }
    const body = validateBody(createBridgeSchema, rawBody);

    const repo = getRepo();
    const bridge = await repo.save({
      sourceChannelId: body.sourceChannelId,
      targetChannelId: body.targetChannelId,
      direction: body.direction ?? 'both',
      filterPattern: body.filterPattern ?? undefined,
      enabled: body.enabled ?? true,
    });

    // Refresh the live bridge manager so the new bridge takes effect immediately.
    await reloadChannelBridges();

    return apiResponse(c, bridge, 201);
  } catch (e) {
    const msg = getErrorMessage(e);
    const isValidation = msg.startsWith('Validation failed');
    return apiError(
      c,
      {
        code: isValidation ? ERROR_CODES.VALIDATION_ERROR : ERROR_CODES.INTERNAL_ERROR,
        message: msg,
      },
      isValidation ? 400 : 500
    );
  }
});

// =============================================================================
// PATCH /:id - Update a bridge
// =============================================================================

bridgeRoutes.patch('/:id', async (c) => {
  try {
    const repo = getRepo();
    const userId = LOCAL_OWNER_ID;
    const id = c.req.param('id');

    const existing = await repo.getById(id);
    if (!existing) {
      return apiError(c, { code: ERROR_CODES.NOT_FOUND, message: 'Bridge not found' }, 404);
    }

    if (!(await repo.isOwnedByUser(id, userId))) {
      return apiError(c, { code: ERROR_CODES.FORBIDDEN, message: 'Access denied' }, 403);
    }

    const rawBody = await c.req.json().catch(() => null);
    if (rawBody === null) {
      return apiError(c, { code: ERROR_CODES.VALIDATION_ERROR, message: 'Invalid JSON body' }, 400);
    }
    const body = validateBody(updateBridgeSchema, rawBody);

    await repo.update(id, body);
    await reloadChannelBridges();

    const updated = await repo.getById(id);
    return apiResponse(c, updated);
  } catch (e) {
    const msg = getErrorMessage(e);
    const isValidation = msg.startsWith('Validation failed');
    return apiError(
      c,
      {
        code: isValidation ? ERROR_CODES.VALIDATION_ERROR : ERROR_CODES.INTERNAL_ERROR,
        message: msg,
      },
      isValidation ? 400 : 500
    );
  }
});

// =============================================================================
// DELETE /:id - Delete a bridge
// =============================================================================

bridgeRoutes.delete('/:id', async (c) => {
  try {
    const repo = getRepo();
    const userId = LOCAL_OWNER_ID;
    const id = c.req.param('id');

    const existing = await repo.getById(id);
    if (!existing) {
      return apiError(c, { code: ERROR_CODES.NOT_FOUND, message: 'Bridge not found' }, 404);
    }

    if (!(await repo.isOwnedByUser(id, userId))) {
      return apiError(c, { code: ERROR_CODES.FORBIDDEN, message: 'Access denied' }, 403);
    }

    await repo.remove(id);
    await reloadChannelBridges();
    return apiResponse(c, { deleted: true });
  } catch (e) {
    return apiError(c, { code: ERROR_CODES.INTERNAL_ERROR, message: getErrorMessage(e) }, 500);
  }
});
