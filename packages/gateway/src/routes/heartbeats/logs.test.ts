/**
 * Heartbeat Log Routes Tests
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Hono } from 'hono';
import { errorHandler } from '../../middleware/error-handler.js';

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

const { mockRepo } = vi.hoisted(() => ({
  mockRepo: {
    list: vi.fn(async () => []),
    listByUser: vi.fn(async () => []),
    count: vi.fn(async () => 0),
    countByUser: vi.fn(async () => 0),
    listByAgent: vi.fn(async () => []),
    getStats: vi.fn(async () => ({})),
    getStatsByUser: vi.fn(async () => ({})),
    isAgentOwnedByUser: vi.fn(async () => true),
  },
}));

vi.mock('../../db/repositories/heartbeats/log.js', () => ({
  getHeartbeatLogRepository: vi.fn(() => mockRepo),
}));

const { mockSoulsRepo } = vi.hoisted(() => ({
  mockSoulsRepo: {
    getByAgentId: vi.fn(async (_agentId: string): Promise<unknown> => ({ agentId: 'agent-1' })),
  },
}));

vi.mock('../../db/repositories/souls.js', () => ({
  getSoulsRepository: vi.fn(() => mockSoulsRepo),
}));

const { heartbeatLogRoutes } = await import('./logs.js');

// ---------------------------------------------------------------------------
// App setup
// ---------------------------------------------------------------------------

function createApp() {
  const app = new Hono();
  app.use('*', async (c, next) => {
    c.set('userId', 'default');
    await next();
  });
  app.route('/heartbeat-logs', heartbeatLogRoutes);
  app.onError(errorHandler);
  return app;
}

const sampleLog = {
  id: 'log-1',
  agentId: 'agent-1',
  status: 'ok',
  createdAt: '2026-01-01T00:00:00Z',
};

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('Heartbeat Log Routes', () => {
  let app: Hono;

  beforeEach(() => {
    vi.clearAllMocks();
    mockRepo.list.mockResolvedValue([sampleLog]);
    mockRepo.count.mockResolvedValue(1);
    mockRepo.listByAgent.mockResolvedValue([sampleLog]);
    mockRepo.getStats.mockResolvedValue({ total: 10, ok: 8, error: 2 });
    mockSoulsRepo.getByAgentId.mockResolvedValue({ agentId: 'agent-1' });
    app = createApp();
  });

  // heartbeat_log.agent_id is a SOUL agent id. The repo's *ByUser /
  // isAgentOwnedByUser helpers join the NL-cron `heartbeats` table (a different
  // entity), so routing through them made every list empty, every per-agent
  // request 404 and every stat zero (F930).
  it('never scopes through the heartbeats-table join helpers', async () => {
    await app.request('/heartbeat-logs');
    await app.request('/heartbeat-logs/agent/agent-1');
    await app.request('/heartbeat-logs/stats');
    await app.request('/heartbeat-logs/stats?agentId=agent-1');
    expect(mockRepo.listByUser).not.toHaveBeenCalled();
    expect(mockRepo.countByUser).not.toHaveBeenCalled();
    expect(mockRepo.getStatsByUser).not.toHaveBeenCalled();
    expect(mockRepo.isAgentOwnedByUser).not.toHaveBeenCalled();
  });

  // ========================================================================
  // GET /
  // ========================================================================

  describe('GET /heartbeat-logs', () => {
    it('returns the paginated list of logged cycles', async () => {
      const res = await app.request('/heartbeat-logs');
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.data.items).toHaveLength(1);
      expect(json.data.total).toBe(1);
      expect(mockRepo.list).toHaveBeenCalledWith(expect.any(Number), expect.any(Number));
      expect(mockRepo.count).toHaveBeenCalled();
    });

    it('passes limit and offset to repo', async () => {
      await app.request('/heartbeat-logs?limit=5&offset=10');
      expect(mockRepo.list).toHaveBeenCalledWith(5, 10);
    });

    it('clamps an oversized limit', async () => {
      await app.request('/heartbeat-logs?limit=100000&offset=-3');
      expect(mockRepo.list).toHaveBeenCalledWith(100, 0);
    });

    it('returns 500 when repo throws', async () => {
      mockRepo.list.mockRejectedValueOnce(new Error('DB error'));
      const res = await app.request('/heartbeat-logs');
      expect(res.status).toBe(500);
    });
  });

  // ========================================================================
  // GET /agent/:id
  // ========================================================================

  describe('GET /heartbeat-logs/agent/:id', () => {
    it('returns logs for an agent that has a soul', async () => {
      const res = await app.request('/heartbeat-logs/agent/agent-1');
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.data).toHaveLength(1);
      expect(mockSoulsRepo.getByAgentId).toHaveBeenCalledWith('agent-1');
      expect(mockRepo.listByAgent).toHaveBeenCalledWith(
        'agent-1',
        expect.any(Number),
        expect.any(Number)
      );
    });

    it('returns 404 when the agent has no soul', async () => {
      mockSoulsRepo.getByAgentId.mockResolvedValueOnce(null);
      const res = await app.request('/heartbeat-logs/agent/agent-other');
      expect(res.status).toBe(404);
      expect(mockRepo.listByAgent).not.toHaveBeenCalled();
    });

    it('passes pagination params to listByAgent', async () => {
      await app.request('/heartbeat-logs/agent/agent-1?limit=20&offset=0');
      expect(mockRepo.listByAgent).toHaveBeenCalledWith('agent-1', 20, 0);
    });

    it('returns 500 when repo throws', async () => {
      mockRepo.listByAgent.mockRejectedValueOnce(new Error('DB error'));
      const res = await app.request('/heartbeat-logs/agent/agent-1');
      expect(res.status).toBe(500);
    });
  });

  // ========================================================================
  // GET /stats
  // ========================================================================

  describe('GET /heartbeat-logs/stats', () => {
    it('returns overall stats without agentId filter', async () => {
      const res = await app.request('/heartbeat-logs/stats');
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.data.total).toBe(10);
      expect(mockRepo.getStats).toHaveBeenCalledWith(undefined);
      expect(mockSoulsRepo.getByAgentId).not.toHaveBeenCalled();
    });

    it('passes agentId to getStats when the agent has a soul', async () => {
      await app.request('/heartbeat-logs/stats?agentId=agent-42');
      expect(mockSoulsRepo.getByAgentId).toHaveBeenCalledWith('agent-42');
      expect(mockRepo.getStats).toHaveBeenCalledWith('agent-42');
    });

    it('returns 404 when agentId has no soul', async () => {
      mockSoulsRepo.getByAgentId.mockResolvedValueOnce(null);
      const res = await app.request('/heartbeat-logs/stats?agentId=agent-other');
      expect(res.status).toBe(404);
      expect(mockRepo.getStats).not.toHaveBeenCalled();
    });

    it('returns 500 when repo throws', async () => {
      mockRepo.getStats.mockRejectedValueOnce(new Error('DB error'));
      const res = await app.request('/heartbeat-logs/stats');
      expect(res.status).toBe(500);
    });
  });
});
