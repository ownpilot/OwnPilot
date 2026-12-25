/**
 * Channel Auth Routes Tests
 *
 * Tests for channel user verification, blocking, and listing.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { Hono } from 'hono';

// ─── Mock Dependencies ──────────────────────────────────────────
// Use vi.hoisted() so mock objects are available before vi.mock() hoisting

const { mockChannelUsersRepo, mockWsGateway } = vi.hoisted(() => ({
  mockChannelUsersRepo: {
    findByPlatform: vi.fn(),
    list: vi.fn(),
    getById: vi.fn(),
    block: vi.fn(),
    unblock: vi.fn(),
    delete: vi.fn(),
  },
  mockWsGateway: {
    broadcast: vi.fn(),
  },
}));

vi.mock('../../db/repositories/channels/users.js', () => ({
  channelUsersRepo: mockChannelUsersRepo,
}));

vi.mock('../../ws/server.js', () => ({
  wsGateway: mockWsGateway,
}));

// ─── Import route ───────────────────────────────────────────────

import { channelAuthRoutes } from './auth.js';
import { errorHandler } from '../../middleware/error-handler.js';

// ─── Helpers ────────────────────────────────────────────────────

function mockUser(overrides: Record<string, unknown> = {}) {
  return {
    id: 'user-1',
    ownpilotUserId: 'default',
    platform: 'telegram',
    platformUserId: 'tg-12345',
    platformUsername: 'testuser',
    displayName: 'Test User',
    isVerified: true,
    verificationMethod: 'pin',
    verifiedAt: new Date('2024-06-01'),
    isBlocked: false,
    firstSeenAt: new Date('2024-01-01'),
    lastSeenAt: new Date('2024-06-15'),
    ...overrides,
  };
}

// ─── Tests ──────────────────────────────────────────────────────

describe('Channel Auth Routes', () => {
  let app: Hono;

  beforeEach(() => {
    app = new Hono();
    app.onError(errorHandler);
    app.route('/auth', channelAuthRoutes);
    vi.clearAllMocks();
  });

  // ─── POST /generate-token ────────────────────────────────────

  // ─── GET /status/:platform/:platformUserId ───────────────────

  // ─── POST /block/:platform/:platformUserId ───────────────────

  // ─── POST /unblock/:platform/:platformUserId ─────────────────

  // ─── GET /users ───────────────────────────────────────────────

  describe('GET /auth/users', () => {
    it('should return empty user list', async () => {
      mockChannelUsersRepo.list.mockResolvedValue([]);

      const res = await app.request('/auth/users');

      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.data.users).toEqual([]);
      expect(data.data.count).toBe(0);
      expect(data.data.limit).toBe(100);
      expect(data.data.offset).toBe(0);
    });

    it('should return users with details', async () => {
      mockChannelUsersRepo.list.mockResolvedValue([
        mockUser(),
        mockUser({
          id: 'user-2',
          platformUserId: 'tg-67890',
          displayName: 'User Two',
          isBlocked: true,
        }),
      ]);

      const res = await app.request('/auth/users');

      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.data.users).toHaveLength(2);
      expect(data.data.users[0].id).toBe('user-1');
      expect(data.data.users[0].displayName).toBe('Test User');
      expect(data.data.users[0].isBlocked).toBe(false);
      expect(data.data.users[1].isBlocked).toBe(true);
      expect(data.data.count).toBe(2);
    });

    it('should pass filter params', async () => {
      mockChannelUsersRepo.list.mockResolvedValue([]);

      await app.request('/auth/users?platform=telegram&verified=true&limit=10&offset=5');

      expect(mockChannelUsersRepo.list).toHaveBeenCalledWith({
        ownpilotUserId: 'default',
        platform: 'telegram',
        isVerified: true,
        limit: 10,
        offset: 5,
      });
    });

    it('scopes the listing to the authenticated owner (no cross-owner leak)', async () => {
      mockChannelUsersRepo.list.mockResolvedValue([]);

      await app.request('/auth/users');

      expect(mockChannelUsersRepo.list).toHaveBeenCalledWith(
        expect.objectContaining({ ownpilotUserId: 'default' })
      );
    });

    it('should pass verified=false filter', async () => {
      mockChannelUsersRepo.list.mockResolvedValue([]);

      await app.request('/auth/users?verified=false');

      expect(mockChannelUsersRepo.list).toHaveBeenCalledWith(
        expect.objectContaining({ isVerified: false })
      );
    });
  });

  // ─── POST /users/:id/approve ───────────────────────────────

  // ─── POST /users/:id/block ────────────────────────────────

  describe('POST /auth/users/:id/block', () => {
    it('should block a user by ID', async () => {
      mockChannelUsersRepo.getById.mockResolvedValue(mockUser({ id: 'u-1' }));
      mockChannelUsersRepo.block.mockResolvedValue(undefined);

      const res = await app.request('/auth/users/u-1/block', { method: 'POST' });

      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.data.blocked).toBe(true);
      expect(mockChannelUsersRepo.block).toHaveBeenCalledWith('u-1');
      expect(mockWsGateway.broadcast).toHaveBeenCalledWith('data:changed', expect.any(Object));
    });

    it('should return 404 when user not found', async () => {
      mockChannelUsersRepo.getById.mockResolvedValue(null);

      const res = await app.request('/auth/users/missing/block', { method: 'POST' });

      expect(res.status).toBe(404);
    });
  });

  // ─── POST /users/:id/unblock ──────────────────────────────

  describe('POST /auth/users/:id/unblock', () => {
    it('should unblock a user by ID', async () => {
      mockChannelUsersRepo.getById.mockResolvedValue(mockUser({ id: 'u-1' }));
      mockChannelUsersRepo.unblock.mockResolvedValue(undefined);

      const res = await app.request('/auth/users/u-1/unblock', { method: 'POST' });

      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.data.unblocked).toBe(true);
      expect(mockChannelUsersRepo.unblock).toHaveBeenCalledWith('u-1');
    });

    it('should return 404 when user not found', async () => {
      mockChannelUsersRepo.getById.mockResolvedValue(null);

      const res = await app.request('/auth/users/missing/unblock', { method: 'POST' });

      expect(res.status).toBe(404);
    });
  });

  // ─── POST /users/:id/unverify ─────────────────────────────

  // ─── DELETE /users/:id ────────────────────────────────────

  describe('DELETE /auth/users/:id', () => {
    it('should delete a user by ID', async () => {
      mockChannelUsersRepo.getById.mockResolvedValue(mockUser({ id: 'u-1' }));
      mockChannelUsersRepo.delete.mockResolvedValue(true);

      const res = await app.request('/auth/users/u-1', { method: 'DELETE' });

      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.data.deleted).toBe(true);
      expect(mockChannelUsersRepo.delete).toHaveBeenCalledWith('u-1');
      expect(mockWsGateway.broadcast).toHaveBeenCalledWith(
        'data:changed',
        expect.objectContaining({ action: 'deleted' })
      );
    });

    it('should return 404 when user not found', async () => {
      mockChannelUsersRepo.getById.mockResolvedValue(null);

      const res = await app.request('/auth/users/missing', { method: 'DELETE' });

      expect(res.status).toBe(404);
    });

    it('should 404 (no delete) for a user owned by another OwnPilot user', async () => {
      mockChannelUsersRepo.getById.mockResolvedValue(
        mockUser({ id: 'u-1', ownpilotUserId: 'someone-else' })
      );

      const res = await app.request('/auth/users/u-1', { method: 'DELETE' });

      expect(res.status).toBe(404);
      expect(mockChannelUsersRepo.delete).not.toHaveBeenCalled();
    });
  });
});
