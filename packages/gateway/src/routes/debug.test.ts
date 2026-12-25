/**
 * Debug Routes Tests
 *
 * Integration tests for the debug API endpoints.
 * Mocks getDebugInfo and debugLog from core, plus admin key middleware.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Hono } from 'hono';
import { requestId } from '../middleware/request-id.js';

// Enable LOCAL_DEV bypass BEFORE importing debug routes so the
// requireDebugAccess middleware sees it at module evaluation time
process.env.LOCAL_DEV = 'true';
import { errorHandler } from '../middleware/error-handler.js';

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

const { sampleEntries, mockDebugLog } = vi.hoisted(() => {
  const entries = [
    { id: '1', type: 'request', timestamp: '2026-01-31T10:00:00Z', data: { url: '/chat' } },
    { id: '2', type: 'response', timestamp: '2026-01-31T10:00:01Z', data: { status: 200 } },
    { id: '3', type: 'error', timestamp: '2026-01-31T10:00:02Z', data: { message: 'timeout' } },
    { id: '4', type: 'retry', timestamp: '2026-01-31T10:00:03Z', data: { attempt: 2 } },
    { id: '5', type: 'tool_call', timestamp: '2026-01-31T10:00:04Z', data: { tool: 'search' } },
    { id: '6', type: 'tool_result', timestamp: '2026-01-31T10:00:05Z', data: { success: true } },
    {
      id: '7',
      type: 'sandbox_execution',
      timestamp: '2026-01-31T10:00:06Z',
      data: { language: 'javascript', sandboxed: true, success: true, timedOut: false },
    },
    {
      id: '8',
      type: 'sandbox_execution',
      timestamp: '2026-01-31T10:00:07Z',
      data: { language: 'python', sandboxed: false, success: false, timedOut: true },
    },
  ];

  return {
    sampleEntries: entries,
    mockDebugLog: {
      getRecent: vi.fn((count: number) => entries.slice(-count)),
      clear: vi.fn(),
      isEnabled: vi.fn(() => true),
      setEnabled: vi.fn(),
      getAll: vi.fn(() => [...entries]),
    },
  };
});

vi.mock('@ownpilot/core/agent', async (importOriginal) => {
  const original = await importOriginal<Record<string, unknown>>();
  return {
    ...original,
    getDebugInfo: vi.fn(() => ({
      enabled: true,
      summary: { total: 8, errors: 2 },
      entries: [...sampleEntries],
    })),
    debugLog: mockDebugLog,
  };
});

// Import after mocks
const { debugRoutes } = await import('./debug.js');

// ---------------------------------------------------------------------------
// App setup (non-production, no admin key needed)
// ---------------------------------------------------------------------------

function createApp() {
  // Pass LOCAL_DEV through app.env so c.env?.LOCAL_DEV works in middleware
  const app = new Hono({ get: () => ({ LOCAL_DEV: process.env.LOCAL_DEV }) });
  app.use('*', requestId);
  app.route('/debug', debugRoutes);
  app.onError(errorHandler);
  return app;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('Debug Routes', () => {
  let app: Hono;

  beforeEach(() => {
    vi.clearAllMocks();
    // Set ADMIN_API_KEY so the requireDebugAccess middleware allows requests.
    // Tests that expect 403/503 delete/unset this before running.
    process.env.ADMIN_API_KEY = 'secret-admin';
    mockDebugLog.getAll.mockReturnValue([...sampleEntries]);
    mockDebugLog.isEnabled.mockReturnValue(true);
    app = createApp();
  });

  afterEach(() => {
    delete process.env.ADMIN_API_KEY;
  });

  // Helper: make a request with the correct admin key header
  const req = (path: string, init?: RequestInit) =>
    app.request(path, { ...init, headers: { ...init?.headers, 'X-Admin-Key': 'secret-admin' } });

  // ========================================================================
  // GET /debug
  // ========================================================================

  describe('GET /debug', () => {
    it('returns debug log entries', async () => {
      const res = await req('/debug');

      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.success).toBe(true);
      expect(json.data.enabled).toBe(true);
      expect(json.data.summary.total).toBe(8);
    });

    it('respects count parameter', async () => {
      const res = await req('/debug?count=3');

      expect(res.status).toBe(200);
      const json = await res.json();
      // entries are sliced to last `count`
      expect(json.data.entries.length).toBeLessThanOrEqual(3);
    });
  });

  // ========================================================================
  // GET /debug/recent
  // ========================================================================

  describe('GET /debug/recent', () => {
    it('returns recent entries', async () => {
      const res = await req('/debug/recent');

      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.data.entries).toBeDefined();
      expect(mockDebugLog.getRecent).toHaveBeenCalledWith(10); // default count
    });

    it('accepts custom count', async () => {
      const res = await req('/debug/recent?count=5');

      expect(res.status).toBe(200);
      expect(mockDebugLog.getRecent).toHaveBeenCalledWith(5);
    });
  });

  // ========================================================================
  // DELETE /debug
  // ========================================================================

  describe('DELETE /debug', () => {
    it('clears debug log', async () => {
      const res = await req('/debug', { method: 'DELETE' });

      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.data.message).toContain('cleared');
      expect(mockDebugLog.clear).toHaveBeenCalled();
    });
  });

  // ========================================================================
  // POST /debug/toggle
  // ========================================================================

  describe('POST /debug/toggle', () => {
    it('toggles debug logging on', async () => {
      mockDebugLog.isEnabled.mockReturnValue(false);

      const res = await req('/debug/toggle', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: true }),
      });

      expect(res.status).toBe(200);
      expect(mockDebugLog.setEnabled).toHaveBeenCalledWith(true);
    });

    it('toggles debug logging off', async () => {
      mockDebugLog.isEnabled.mockReturnValue(false);

      const res = await req('/debug/toggle', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: false }),
      });

      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.data.message).toContain('disabled');
    });

    it.each(['{"enabled":"false"}', '{"enabled":1}', 'null', '[]'])(
      'rejects a non-boolean enabled / non-object body (%s) without toggling',
      async (raw) => {
        const res = await req('/debug/toggle', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: raw,
        });

        expect(res.status).toBe(400);
        expect(mockDebugLog.setEnabled).not.toHaveBeenCalled();
      }
    );
  });

  // ========================================================================
  // GET /debug/errors
  // ========================================================================

  describe('GET /debug/errors', () => {
    it('returns only error and retry entries', async () => {
      const res = await req('/debug/errors');

      expect(res.status).toBe(200);
      const json = await res.json();
      // sampleEntries has 1 error + 1 retry = 2
      expect(json.data.count).toBe(2);
      expect(
        json.data.entries.every((e: { type: string }) => e.type === 'error' || e.type === 'retry')
      ).toBe(true);
    });
  });

  // ========================================================================
  // GET /debug/requests
  // ========================================================================

  describe('GET /debug/requests', () => {
    it('returns only request and response entries', async () => {
      const res = await req('/debug/requests');

      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.data.count).toBe(2);
      expect(
        json.data.entries.every(
          (e: { type: string }) => e.type === 'request' || e.type === 'response'
        )
      ).toBe(true);
    });
  });

  // ========================================================================
  // GET /debug/tools
  // ========================================================================

  describe('GET /debug/tools', () => {
    it('returns only tool_call and tool_result entries', async () => {
      const res = await req('/debug/tools');

      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.data.count).toBe(2);
      expect(
        json.data.entries.every(
          (e: { type: string }) => e.type === 'tool_call' || e.type === 'tool_result'
        )
      ).toBe(true);
    });
  });

  // ========================================================================
  // GET /debug/sandbox
  // ========================================================================

  describe('GET /debug/sandbox', () => {
    it('returns sandbox executions with stats', async () => {
      const res = await req('/debug/sandbox');

      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.data.count).toBe(2);
      expect(json.data.stats).toBeDefined();
      expect(json.data.stats.byLanguage.javascript).toBe(1);
      expect(json.data.stats.byLanguage.python).toBe(1);
      expect(json.data.stats.sandboxed).toBe(1);
      expect(json.data.stats.unsandboxed).toBe(1);
      expect(json.data.stats.successful).toBe(1);
      expect(json.data.stats.failed).toBe(1);
      expect(json.data.stats.timedOut).toBe(1);
    });
  });

  // ========================================================================
  // Production access control (requireDebugAccess middleware)
  // ========================================================================

  describe('production access control', () => {
    const originalNodeEnv = process.env.NODE_ENV;
    const originalAdminKey = process.env.ADMIN_API_KEY;

    afterEach(() => {
      process.env.NODE_ENV = originalNodeEnv;
      if (originalAdminKey === undefined) {
        delete process.env.ADMIN_API_KEY;
      } else {
        process.env.ADMIN_API_KEY = originalAdminKey;
      }
    });

    it('returns 503 in production when ADMIN_API_KEY is not set', async () => {
      process.env.NODE_ENV = 'production';
      delete process.env.ADMIN_API_KEY;

      const res = await app.request('/debug', {
        headers: { origin: 'http://localhost:8199' },
      });

      expect(res.status).toBe(503);
      const json = await res.json();
      expect(json.error.code).toBe('SERVICE_UNAVAILABLE');
    });

    it('returns 403 in production when wrong X-Admin-Key is provided', async () => {
      process.env.NODE_ENV = 'production';
      process.env.ADMIN_API_KEY = 'secret-admin-key';

      const res = await app.request('/debug', {
        headers: { 'X-Admin-Key': 'wrong-key' },
      });

      expect(res.status).toBe(403);
      const json = await res.json();
      expect(json.error.code).toBe('ACCESS_DENIED');
    });

    it('returns 200 in production when correct X-Admin-Key is provided', async () => {
      process.env.NODE_ENV = 'production';
      process.env.ADMIN_API_KEY = 'secret-admin-key';

      const res = await app.request('/debug', {
        headers: { 'X-Admin-Key': 'secret-admin-key' },
      });

      expect(res.status).toBe(200);
    });
  });
});
