import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { WebSocket } from 'ws';
import { SessionManager } from './session.js';

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

vi.mock('@ownpilot/core/services', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    hasServiceRegistry: () => false,
    getServiceRegistry: vi.fn(),
    Services: { Session: 'session' },
  };
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function createMockSocket(readyState = 1): WebSocket {
  return {
    readyState,
    send: vi.fn(),
    close: vi.fn(),
  } as unknown as WebSocket;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('SessionManager', () => {
  let manager: SessionManager;

  beforeEach(() => {
    manager = new SessionManager();
  });

  // =========================================================================
  // 1. Session creation
  // =========================================================================
  describe('create', () => {
    it('should create a session with a unique ID', () => {
      const socket = createMockSocket();
      const session = manager.create(socket);

      expect(session.id).toBeDefined();
      expect(typeof session.id).toBe('string');
      expect(session.id.length).toBeGreaterThan(0);
    });

    it('should return unique IDs for each session', () => {
      const s1 = manager.create(createMockSocket());
      const s2 = manager.create(createMockSocket());

      expect(s1.id).not.toBe(s2.id);
    });

    it('should return a public session without socket reference', () => {
      const socket = createMockSocket();
      const session = manager.create(socket);

      // The public session should not expose the socket
      expect((session as Record<string, unknown>).socket).toBeUndefined();
      expect((session as Record<string, unknown>).rateLimitBucket).toBeUndefined();
    });

    it('should store session retrievable by ID', () => {
      const socket = createMockSocket();
      const created = manager.create(socket);
      const retrieved = manager.get(created.id);

      expect(retrieved).toBeDefined();
      expect(retrieved!.id).toBe(created.id);
    });

    it('should handle optional userId', () => {
      const socket = createMockSocket();
      const sessionWithUser = manager.create(socket, 'user-42');

      expect(sessionWithUser.userId).toBe('user-42');
    });

    it('should leave userId undefined when not provided', () => {
      const socket = createMockSocket();
      const session = manager.create(socket);

      expect(session.userId).toBeUndefined();
    });

    it('should set connectedAt and lastActivityAt timestamps', () => {
      const socket = createMockSocket();
      const session = manager.create(socket);

      expect(session.connectedAt).toBeInstanceOf(Date);
      expect(session.lastActivityAt).toBeInstanceOf(Date);
    });
  });

  // =========================================================================
  // 2. Session retrieval
  // =========================================================================
  describe('get', () => {
    it('should return session by ID', () => {
      const socket = createMockSocket();
      const created = manager.create(socket);
      const retrieved = manager.get(created.id);

      expect(retrieved).toBeDefined();
      expect(retrieved!.id).toBe(created.id);
      expect(retrieved!.connectedAt).toEqual(created.connectedAt);
    });

    it('should return undefined for unknown ID', () => {
      expect(manager.get('nonexistent-id')).toBeUndefined();
    });
  });

  describe('getBySocket', () => {
    it('should return session by WebSocket reference', () => {
      const socket = createMockSocket();
      const created = manager.create(socket);
      const retrieved = manager.getBySocket(socket);

      expect(retrieved).toBeDefined();
      expect(retrieved!.id).toBe(created.id);
    });

    it('should return undefined for unknown socket', () => {
      const unknownSocket = createMockSocket();
      expect(manager.getBySocket(unknownSocket)).toBeUndefined();
    });
  });

  describe('getAll', () => {
    it('should return all sessions', () => {
      manager.create(createMockSocket());
      manager.create(createMockSocket());
      manager.create(createMockSocket());

      const all = manager.getAll();
      expect(all).toHaveLength(3);
    });

    it('should return empty array when no sessions', () => {
      expect(manager.getAll()).toEqual([]);
    });

    it('should return public sessions without socket references', () => {
      manager.create(createMockSocket());
      const all = manager.getAll();

      for (const session of all) {
        expect((session as Record<string, unknown>).socket).toBeUndefined();
        expect((session as Record<string, unknown>).rateLimitBucket).toBeUndefined();
      }
    });
  });

  describe('count', () => {
    it('should return 0 when no sessions exist', () => {
      expect(manager.count).toBe(0);
    });

    it('should reflect the number of active sessions', () => {
      manager.create(createMockSocket());
      expect(manager.count).toBe(1);

      manager.create(createMockSocket());
      expect(manager.count).toBe(2);
    });

    it('should decrease when sessions are removed', () => {
      const session = manager.create(createMockSocket());
      expect(manager.count).toBe(1);

      manager.remove(session.id);
      expect(manager.count).toBe(0);
    });
  });

  // =========================================================================
  // 3. Session removal
  // =========================================================================
  describe('remove', () => {
    it('should delete session by ID', () => {
      const session = manager.create(createMockSocket());
      const result = manager.remove(session.id);

      expect(result).toBe(true);
      expect(manager.get(session.id)).toBeUndefined();
      expect(manager.count).toBe(0);
    });

    it('should return false for unknown ID', () => {
      expect(manager.remove('nonexistent')).toBe(false);
    });

    it('should make getBySocket return undefined after removal', () => {
      const socket = createMockSocket();
      const session = manager.create(socket);
      manager.remove(session.id);

      expect(manager.getBySocket(socket)).toBeUndefined();
    });
  });

  describe('removeBySocket', () => {
    it('should delete session by socket reference', () => {
      const socket = createMockSocket();
      const session = manager.create(socket);
      const result = manager.removeBySocket(socket);

      expect(result).toBe(true);
      expect(manager.get(session.id)).toBeUndefined();
      expect(manager.count).toBe(0);
    });

    it('should return false for unknown socket', () => {
      const unknownSocket = createMockSocket();
      expect(manager.removeBySocket(unknownSocket)).toBe(false);
    });
  });

  // =========================================================================
  // 4. Touch
  // =========================================================================
  describe('touch', () => {
    it('should update lastActivityAt timestamp', () => {
      vi.useFakeTimers();
      try {
        const socket = createMockSocket();
        const session = manager.create(socket);
        const originalTime = session.lastActivityAt.getTime();

        vi.advanceTimersByTime(5000);
        manager.touch(session.id);

        const updated = manager.get(session.id)!;
        expect(updated.lastActivityAt.getTime()).toBeGreaterThan(originalTime);
      } finally {
        vi.useRealTimers();
      }
    });

    it('should not throw for unknown session ID', () => {
      expect(() => manager.touch('nonexistent')).not.toThrow();
    });
  });

  // =========================================================================
  // 5. Rate limiting
  // =========================================================================
  describe('consumeRateLimit', () => {
    // WS_RATE_LIMIT_BURST = 50, WS_RATE_LIMIT_MESSAGES_PER_SEC = 30

    it('should allow messages within burst limit', () => {
      const session = manager.create(createMockSocket());

      for (let i = 0; i < 50; i++) {
        expect(manager.consumeRateLimit(session.id)).toBe(true);
      }
    });

    it('should return false when tokens are exhausted', () => {
      vi.useFakeTimers();
      try {
        const session = manager.create(createMockSocket());

        // Exhaust all 50 tokens
        for (let i = 0; i < 50; i++) {
          manager.consumeRateLimit(session.id);
        }

        // Next message should be rejected
        expect(manager.consumeRateLimit(session.id)).toBe(false);
      } finally {
        vi.useRealTimers();
      }
    });

    it('should refill tokens over time', () => {
      vi.useFakeTimers();
      try {
        const session = manager.create(createMockSocket());

        // Exhaust all tokens
        for (let i = 0; i < 50; i++) {
          manager.consumeRateLimit(session.id);
        }
        expect(manager.consumeRateLimit(session.id)).toBe(false);

        // Advance 1 second: should refill 30 tokens (rate = 30/sec)
        vi.advanceTimersByTime(1000);

        // Should now be allowed
        expect(manager.consumeRateLimit(session.id)).toBe(true);
      } finally {
        vi.useRealTimers();
      }
    });

    it('should return false for unknown session', () => {
      expect(manager.consumeRateLimit('nonexistent')).toBe(false);
    });

    it('should not exceed burst cap after long idle period', () => {
      vi.useFakeTimers();
      try {
        const session = manager.create(createMockSocket());

        // Consume a few tokens
        for (let i = 0; i < 10; i++) {
          manager.consumeRateLimit(session.id);
        }

        // Wait a very long time (10 minutes)
        vi.advanceTimersByTime(600_000);

        // Tokens should be capped at WS_RATE_LIMIT_BURST (50), not higher
        // Consume exactly 50 -- they should all succeed
        for (let i = 0; i < 50; i++) {
          expect(manager.consumeRateLimit(session.id)).toBe(true);
        }

        // The 51st should fail (no time has passed within the loop since timers are fake)
        expect(manager.consumeRateLimit(session.id)).toBe(false);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  // =========================================================================
  // 8. Send
  // =========================================================================
  describe('send', () => {
    it('should send JSON message to open socket', () => {
      const socket = createMockSocket(1);
      const session = manager.create(socket);

      const result = manager.send(session.id, 'connection:ready', {
        sessionId: session.id,
      });

      expect(result).toBe(true);
      expect(socket.send).toHaveBeenCalledTimes(1);

      const sentData = JSON.parse((socket.send as ReturnType<typeof vi.fn>).mock.calls[0][0]);
      expect(sentData.type).toBe('connection:ready');
      expect(sentData.payload).toEqual({ sessionId: session.id });
      expect(sentData.timestamp).toBeDefined();
    });

    it('should return false for closed socket (readyState !== 1)', () => {
      const socket = createMockSocket(3); // CLOSED
      const session = manager.create(socket);

      const result = manager.send(session.id, 'connection:ready', {
        sessionId: session.id,
      });

      expect(result).toBe(false);
      expect(socket.send).not.toHaveBeenCalled();
    });

    it('should return false for unknown session', () => {
      const result = manager.send('nonexistent', 'connection:ready', {
        sessionId: 'nonexistent',
      });

      expect(result).toBe(false);
    });

    it('should remove stale session on send error', () => {
      const socket = createMockSocket(1);
      (socket.send as ReturnType<typeof vi.fn>).mockImplementation(() => {
        throw new Error('Connection reset');
      });

      const session = manager.create(socket);
      const result = manager.send(session.id, 'connection:ready', {
        sessionId: session.id,
      });

      expect(result).toBe(false);
      expect(manager.get(session.id)).toBeUndefined();
      expect(manager.count).toBe(0);
    });
  });

  // =========================================================================
  // 9. Broadcast
  // =========================================================================
  describe('broadcast', () => {
    it('should send to all open sessions', () => {
      const s1 = createMockSocket(1);
      const s2 = createMockSocket(1);
      const s3 = createMockSocket(1);

      manager.create(s1);
      manager.create(s2);
      manager.create(s3);

      const count = manager.broadcast('system:notification', {
        type: 'info',
        message: 'Hello everyone',
      });

      expect(count).toBe(3);
      expect(s1.send).toHaveBeenCalledTimes(1);
      expect(s2.send).toHaveBeenCalledTimes(1);
      expect(s3.send).toHaveBeenCalledTimes(1);
    });

    it('should skip closed sockets', () => {
      const open = createMockSocket(1);
      const closed = createMockSocket(3);

      manager.create(open);
      manager.create(closed);

      const count = manager.broadcast('system:notification', {
        type: 'info',
        message: 'Hello',
      });

      expect(count).toBe(1);
      expect(open.send).toHaveBeenCalledTimes(1);
      expect(closed.send).not.toHaveBeenCalled();
    });

    it('should clean up stale sessions on send error', () => {
      const goodSocket = createMockSocket(1);
      const badSocket = createMockSocket(1);
      (badSocket.send as ReturnType<typeof vi.fn>).mockImplementation(() => {
        throw new Error('Connection reset');
      });

      manager.create(goodSocket);
      const badSession = manager.create(badSocket);

      const count = manager.broadcast('system:notification', {
        type: 'info',
        message: 'Hello',
      });

      expect(count).toBe(1);
      expect(manager.get(badSession.id)).toBeUndefined();
      expect(manager.count).toBe(1);
    });

    it('should return 0 when no sessions exist', () => {
      const count = manager.broadcast('system:notification', {
        type: 'info',
        message: 'Hello empty room',
      });

      expect(count).toBe(0);
    });

    it('should send consistent JSON to each session', () => {
      const s1 = createMockSocket(1);
      const s2 = createMockSocket(1);

      manager.create(s1);
      manager.create(s2);

      manager.broadcast('system:notification', {
        type: 'info',
        message: 'broadcast test',
      });

      // Both sockets receive the same serialized data
      const data1 = (s1.send as ReturnType<typeof vi.fn>).mock.calls[0][0];
      const data2 = (s2.send as ReturnType<typeof vi.fn>).mock.calls[0][0];
      expect(data1).toBe(data2);

      const parsed = JSON.parse(data1);
      expect(parsed.type).toBe('system:notification');
      expect(parsed.payload).toEqual({ type: 'info', message: 'broadcast test' });
    });
  });

  // =========================================================================
  // 10. Cleanup
  // =========================================================================
  // =========================================================================
  // Event Subscriptions
  // =========================================================================
  describe('addEventSubscription', () => {
    it('returns false for unknown session', () => {
      expect(manager.addEventSubscription('nonexistent', 'event.*', vi.fn())).toBe(false);
    });

    it('adds subscription and returns true', () => {
      const session = manager.create(createMockSocket());
      const unsub = vi.fn();
      const result = manager.addEventSubscription(session.id, 'chat.*', unsub);
      expect(result).toBe(true);
    });

    it('returns false when subscription limit reached (50)', () => {
      const session = manager.create(createMockSocket());
      for (let i = 0; i < 50; i++) {
        manager.addEventSubscription(session.id, `pattern-${i}`, vi.fn());
      }
      // 51st new pattern should be rejected
      const result = manager.addEventSubscription(session.id, 'overflow-pattern', vi.fn());
      expect(result).toBe(false);
    });

    it('replaces existing subscription for same pattern (calls old unsub)', () => {
      const session = manager.create(createMockSocket());
      const oldUnsub = vi.fn();
      const newUnsub = vi.fn();
      manager.addEventSubscription(session.id, 'event.*', oldUnsub);
      manager.addEventSubscription(session.id, 'event.*', newUnsub);
      expect(oldUnsub).toHaveBeenCalled();
    });
  });

  describe('removeEventSubscription', () => {
    it('returns false for unknown session', () => {
      expect(manager.removeEventSubscription('nonexistent', 'event.*')).toBe(false);
    });

    it('calls unsubscribe and returns true', () => {
      const session = manager.create(createMockSocket());
      const unsub = vi.fn();
      manager.addEventSubscription(session.id, 'event.*', unsub);
      const result = manager.removeEventSubscription(session.id, 'event.*');
      expect(result).toBe(true);
      expect(unsub).toHaveBeenCalled();
    });

    it('returns false when pattern not found', () => {
      const session = manager.create(createMockSocket());
      const result = manager.removeEventSubscription(session.id, 'nonexistent.*');
      expect(result).toBe(false);
    });
  });

  describe('getEventSubscriptions', () => {
    it('returns empty array for unknown session', () => {
      expect(manager.getEventSubscriptions('nonexistent')).toEqual([]);
    });

    it('returns subscribed patterns', () => {
      const session = manager.create(createMockSocket());
      manager.addEventSubscription(session.id, 'chat.*', vi.fn());
      manager.addEventSubscription(session.id, 'task.*', vi.fn());
      const patterns = manager.getEventSubscriptions(session.id);
      expect(patterns).toContain('chat.*');
      expect(patterns).toContain('task.*');
      expect(patterns).toHaveLength(2);
    });
  });

  describe('remove — cleans up event subscriptions', () => {
    it('calls all unsubscribe functions on remove', () => {
      const session = manager.create(createMockSocket());
      const unsub1 = vi.fn();
      const unsub2 = vi.fn();
      manager.addEventSubscription(session.id, 'a.*', unsub1);
      manager.addEventSubscription(session.id, 'b.*', unsub2);
      manager.remove(session.id);
      expect(unsub1).toHaveBeenCalled();
      expect(unsub2).toHaveBeenCalled();
    });

    it('does not throw when unsub throws during remove', () => {
      const session = manager.create(createMockSocket());
      const throwingUnsub = vi.fn(() => {
        throw new Error('unsub failed');
      });
      manager.addEventSubscription(session.id, 'err.*', throwingUnsub);
      expect(() => manager.remove(session.id)).not.toThrow();
    });
  });

  describe('cleanup', () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it('should remove sessions idle longer than maxIdleMs', () => {
      const socket = createMockSocket(1);
      manager.create(socket);

      expect(manager.count).toBe(1);

      // Advance time beyond idle threshold
      vi.advanceTimersByTime(60_000);

      const removed = manager.cleanup(30_000); // 30s idle max

      expect(removed).toBe(1);
      expect(manager.count).toBe(0);
    });

    it('should close socket with code 4000', () => {
      const socket = createMockSocket(1);
      manager.create(socket);

      vi.advanceTimersByTime(60_000);
      manager.cleanup(30_000);

      expect(socket.close).toHaveBeenCalledWith(4000, 'Session timeout');
    });

    it('should keep active sessions', () => {
      const activeSocket = createMockSocket(1);
      const idleSocket = createMockSocket(1);

      const activeSession = manager.create(activeSocket);
      manager.create(idleSocket);

      // Advance 20 seconds
      vi.advanceTimersByTime(20_000);

      // Touch the active session to refresh its timestamp
      manager.touch(activeSession.id);

      // Advance another 20 seconds (total 40s, but active was touched at 20s)
      vi.advanceTimersByTime(20_000);

      const removed = manager.cleanup(30_000);

      expect(removed).toBe(1); // Only the idle session
      expect(manager.count).toBe(1);
      expect(manager.get(activeSession.id)).toBeDefined();
    });

    it('should return 0 when no sessions are stale', () => {
      manager.create(createMockSocket(1));
      manager.create(createMockSocket(1));

      // No time passes
      const removed = manager.cleanup(30_000);

      expect(removed).toBe(0);
      expect(manager.count).toBe(2);
    });

    it('should handle socket.close throwing gracefully', () => {
      const socket = createMockSocket(1);
      (socket.close as ReturnType<typeof vi.fn>).mockImplementation(() => {
        throw new Error('Socket already closed');
      });

      manager.create(socket);

      vi.advanceTimersByTime(60_000);

      // Should not throw
      const removed = manager.cleanup(30_000);

      expect(removed).toBe(1);
      expect(manager.count).toBe(0);
    });

    it('should remove multiple stale sessions at once', () => {
      manager.create(createMockSocket(1));
      manager.create(createMockSocket(1));
      manager.create(createMockSocket(1));

      vi.advanceTimersByTime(120_000);

      const removed = manager.cleanup(60_000);

      expect(removed).toBe(3);
      expect(manager.count).toBe(0);
    });

    it('unsubscribes EventBus subscriptions when reaping an idle session', () => {
      // Regression: cleanup() used a bare sessions.delete() that skipped the
      // remove() unsubscribe loop, leaking every onPattern() listener for
      // ungracefully-dropped clients (unbounded EventBus growth).
      const socket = createMockSocket(1);
      const session = manager.create(socket);

      const unsubA = vi.fn();
      const unsubB = vi.fn();
      manager.addEventSubscription(session.id, 'chat.*', unsubA);
      manager.addEventSubscription(session.id, 'claw.*', unsubB);

      vi.advanceTimersByTime(60_000);
      const removed = manager.cleanup(30_000);

      expect(removed).toBe(1);
      expect(unsubA).toHaveBeenCalledTimes(1);
      expect(unsubB).toHaveBeenCalledTimes(1);
      expect(manager.getEventSubscriptions(session.id)).toEqual([]);
    });
  });
});
