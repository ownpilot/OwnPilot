/**
 * Channel User Routes
 *
 * List, block, unblock and delete the people seen on a channel. Only the owner
 * can chat; the others are senders of stored group messages.
 */

import { LOCAL_OWNER_ID } from '../../config/defaults.js';
import { Hono } from 'hono';
import { channelUsersRepo } from '../../db/repositories/channels/users.js';
import { getPaginationParams, apiResponse, apiError, ERROR_CODES } from '../helpers.js';
import { wsGateway } from '../../ws/server.js';

export const channelAuthRoutes = new Hono();

/**
 * Load a channel user by id and enforce that it belongs to the authenticated
 * owner. Returns null when the user does not exist OR is owned by someone else
 * — callers map both to a 404 so cross-owner ids are indistinguishable from
 * missing ones (no existence leak). Mirrors the ownership guard already on
 * GET /status.
 */
async function getOwnedChannelUserById(id: string, ownerUserId: string) {
  const user = await channelUsersRepo.getById(id);
  if (!user || user.ownpilotUserId !== ownerUserId) return null;
  return user;
}

/**
 * GET /channels/auth/users
 * List all channel users with optional filters.
 */
channelAuthRoutes.get('/users', async (c) => {
  const userId = LOCAL_OWNER_ID;
  const platform = c.req.query('platform');
  const verified = c.req.query('verified');
  const { limit, offset } = getPaginationParams(c, 100);

  const users = await channelUsersRepo.list({
    // Scope to the authenticated owner — never expose other users' linked accounts.
    ownpilotUserId: userId,
    platform: platform ?? undefined,
    isVerified: verified !== undefined ? verified === 'true' : undefined,
    limit,
    offset,
  });

  return apiResponse(c, {
    users: users.map((u) => ({
      id: u.id,
      ownpilotUserId: u.ownpilotUserId,
      platform: u.platform,
      platformUserId: u.platformUserId,
      platformUsername: u.platformUsername,
      displayName: u.displayName,
      isVerified: u.isVerified,
      verificationMethod: u.verificationMethod,
      isBlocked: u.isBlocked,
      firstSeenAt: u.firstSeenAt.toISOString(),
      lastSeenAt: u.lastSeenAt.toISOString(),
    })),
    count: users.length,
    limit,
    offset,
  });
});

// ==========================================================================
// ID-based user management endpoints
// ==========================================================================

/**
 * POST /channels/auth/users/:id/block
 * Block a channel user by ID.
 */
channelAuthRoutes.post('/users/:id/block', async (c) => {
  const userId = LOCAL_OWNER_ID;
  const id = c.req.param('id');
  const user = await getOwnedChannelUserById(id, userId);
  if (!user) {
    return apiError(c, { code: ERROR_CODES.NOT_FOUND, message: 'User not found' }, 404);
  }

  await channelUsersRepo.block(id);
  wsGateway.broadcast('data:changed', { entity: 'channel', action: 'updated' });

  return apiResponse(c, { blocked: true });
});

/**
 * POST /channels/auth/users/:id/unblock
 * Unblock a channel user by ID.
 */
channelAuthRoutes.post('/users/:id/unblock', async (c) => {
  const userId = LOCAL_OWNER_ID;
  const id = c.req.param('id');
  const user = await getOwnedChannelUserById(id, userId);
  if (!user) {
    return apiError(c, { code: ERROR_CODES.NOT_FOUND, message: 'User not found' }, 404);
  }

  await channelUsersRepo.unblock(id);
  wsGateway.broadcast('data:changed', { entity: 'channel', action: 'updated' });

  return apiResponse(c, { unblocked: true });
});

/**
 * DELETE /channels/auth/users/:id
 * Delete a channel user by ID.
 */
channelAuthRoutes.delete('/users/:id', async (c) => {
  const userId = LOCAL_OWNER_ID;
  const id = c.req.param('id');
  const owned = await getOwnedChannelUserById(id, userId);
  if (!owned) {
    return apiError(c, { code: ERROR_CODES.NOT_FOUND, message: 'User not found' }, 404);
  }

  const deleted = await channelUsersRepo.delete(id);

  if (!deleted) {
    return apiError(c, { code: ERROR_CODES.NOT_FOUND, message: 'User not found' }, 404);
  }

  wsGateway.broadcast('data:changed', { entity: 'channel', action: 'deleted' });

  return apiResponse(c, { deleted: true });
});
