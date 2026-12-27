/**
 * Agent Command Center Routes — Comprehensive Tests
 *
 * Tests for all endpoints:
 *  POST /command         — broadcast command to multiple agents
 *  GET  /status          — get status of all agents
 *  POST /mission         — assign mission to agents / crews
 *  GET  /activity        — recent activity from all agents
 *  POST /execute         — execute agents immediately
 *  GET  /analytics       — aggregate agent analytics
 *  POST /tools/batch-update — update tools for multiple agents
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Hono } from 'hono';

// =============================================================================
// Hoisted mock objects — referenced inside vi.mock() factories to avoid TDZ
// =============================================================================

const {
  mockSoulsRepo,
  mockCrewsRepo,
  mockHbLogRepo,
  mockAgentsRepo,
  mockAgentMsgsRepo,
  mockSettingsRepo,
  mockRunAgentHeartbeat,
  mockClawService,
  mockCodingService,
} = vi.hoisted(() => {
  const mockSoulsRepo = {
    list: vi.fn(),
    getByAgentId: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    setHeartbeatEnabled: vi.fn(),
  };

  const mockCrewsRepo = {
    list: vi.fn(),
    getById: vi.fn(),
    create: vi.fn(),
    updateStatus: vi.fn(),
    getMembers: vi.fn(),
    addMember: vi.fn(),
  };

  const mockHbLogRepo = {
    getLatest: vi.fn(),
    getLatestByAgentIds: vi.fn().mockResolvedValue(new Map()),
    getRecent: vi.fn(),
    getStats: vi.fn(),
    getStatsByAgentIds: vi.fn().mockResolvedValue(new Map()),
  };

  const mockAgentsRepo = {
    create: vi.fn(),
  };

  const mockAgentMsgsRepo = {
    listByAgent: vi.fn(),
  };

  const mockSettingsRepo = {
    get: vi.fn(),
  };

  const mockRunAgentHeartbeat = vi.fn();

  return {
    mockSoulsRepo,
    mockCrewsRepo,
    mockHbLogRepo,
    mockAgentsRepo,
    mockAgentMsgsRepo,
    mockSettingsRepo,
    mockRunAgentHeartbeat,
    mockClawService: { listClaws: vi.fn(), listSessions: vi.fn() },
    mockCodingService: { listSessions: vi.fn() },
  };
});

// =============================================================================
// Module mocks
// =============================================================================

vi.mock('../../db/repositories/souls.js', () => ({
  getSoulsRepository: vi.fn(() => mockSoulsRepo),
}));

vi.mock('../../db/repositories/crew/index.js', () => ({
  getCrewsRepository: vi.fn(() => mockCrewsRepo),
}));

vi.mock('../../db/repositories/heartbeats/log.js', () => ({
  getHeartbeatLogRepository: vi.fn(() => mockHbLogRepo),
}));

vi.mock('../../db/repositories/agents/index.js', () => ({
  agentsRepo: mockAgentsRepo,
}));

vi.mock('../../db/repositories/agents/messages.js', () => ({
  getAgentMessagesRepository: vi.fn(() => mockAgentMsgsRepo),
}));

vi.mock('../../db/repositories/index.js', () => ({
  settingsRepo: mockSettingsRepo,
}));

vi.mock('../../services/heartbeat/soul-service.js', () => ({
  runAgentHeartbeat: mockRunAgentHeartbeat,
}));
vi.mock('../../services/claw/service.js', () => ({ getClawService: () => mockClawService }));
vi.mock('../../services/coding-agent/service.js', () => ({
  getCodingAgentService: () => mockCodingService,
}));

// =============================================================================
// Imports after mocks
// =============================================================================

import { agentCommandCenterRoutes } from './command-center.js';
import { errorHandler } from '../../middleware/error-handler.js';

// =============================================================================
// App factory
// =============================================================================

function createApp() {
  const app = new Hono();
  app.use('*', async (c, next) => {
    c.set('userId', 'default');
    c.set('sessionAuthenticated', true);
    await next();
  });
  app.route('/acc', agentCommandCenterRoutes);
  app.onError(errorHandler);
  return app;
}

// =============================================================================
// Test data helpers
// =============================================================================

function makeSoul(agentId = 'agent-1', overrides: Record<string, unknown> = {}) {
  return {
    id: `soul-${agentId}`,
    agentId,
    identity: {
      name: 'Test Soul',
      emoji: '🤖',
      role: 'Worker',
      personality: 'helpful',
      voice: { tone: 'neutral', language: 'en' },
      boundaries: [],
    },
    purpose: { mission: 'Be helpful', goals: ['help users'], expertise: [], toolPreferences: [] },
    autonomy: {
      level: 3,
      allowedActions: ['search_web', 'create_note'],
      blockedActions: ['delete_data'],
      requiresApproval: [],
      maxCostPerCycle: 0.5,
      maxCostPerDay: 5.0,
      maxCostPerMonth: 100.0,
      pauseOnConsecutiveErrors: 5,
      pauseOnBudgetExceeded: true,
      notifyUserOnPause: true,
    },
    heartbeat: {
      enabled: true,
      interval: '0 */6 * * *',
      checklist: [],
      selfHealingEnabled: false,
      maxDurationMs: 120000,
    },
    relationships: { peers: [], delegates: [], channels: [], crewId: undefined },
    evolution: {
      version: 1,
      evolutionMode: 'manual',
      coreTraits: [],
      mutableTraits: [],
      learnings: [],
      feedbackLog: [],
    },
    bootSequence: { onStart: [], onHeartbeat: [], onMessage: [] },
    createdAt: new Date('2024-01-01'),
    updatedAt: new Date('2024-01-02'),
    ...overrides,
  };
}

function makeCrew(id = 'crew-1', overrides: Record<string, unknown> = {}) {
  return {
    id,
    name: 'Test Crew',
    description: 'A test crew',
    templateId: 'default',
    coordinationPattern: 'hub_spoke',
    status: 'active',
    workspaceId: 'default',
    createdAt: new Date('2024-01-01'),
    updatedAt: new Date('2024-01-02'),
    ...overrides,
  };
}

// =============================================================================
// Tests
// =============================================================================

describe('Agent Command Center Routes', () => {
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    vi.clearAllMocks();
    app = createApp();

    // Sensible defaults for frequently-used mocks
    mockSoulsRepo.list.mockResolvedValue([]);
    mockSoulsRepo.getByAgentId.mockResolvedValue(null);
    mockCrewsRepo.list.mockResolvedValue([]);
    mockCrewsRepo.getMembers.mockResolvedValue([]);
    mockHbLogRepo.getLatest.mockResolvedValue(null);
    mockHbLogRepo.getRecent.mockResolvedValue([]);
    mockHbLogRepo.getStats.mockResolvedValue({
      totalCycles: 0,
      totalCost: 0,
      avgDurationMs: 0,
      failureRate: 0,
    });
    mockAgentMsgsRepo.listByAgent.mockResolvedValue([]);
    mockSettingsRepo.get.mockResolvedValue(null);
    mockHbLogRepo.getStatsByAgentIds.mockReset().mockResolvedValue(new Map());
    mockClawService.listClaws.mockResolvedValue([]);
    mockClawService.listSessions.mockReturnValue([]);
    mockCodingService.listSessions.mockReturnValue([]);
  });

  // ===========================================================================
  // POST /acc/command
  // ===========================================================================

  describe('GET /acc/overview', () => {
    it('keeps other sources available when the coding runtime cannot be observed', async () => {
      mockCodingService.listSessions.mockImplementationOnce(() => {
        throw new Error('runtime unavailable');
      });
      const json = await (await app.request('/acc/overview')).json();
      expect(json.data.coding.stats).toBeNull();
      expect(json.data.coding.health.status).toBe('unknown');
      expect(json.data.claw.stats).toMatchObject({ total: 0, running: 0 });
      expect(json.data.summary.runningRuntimes).toBeNull();
    });
    // Soul stats come from every heartbeat_log row (rows carry the soul's
    // agent id; there is no per-user column). The old per-user helper joined
    // the NL-cron `heartbeats` table and always reported 0 cycles / score 90.
    it('reports soul heartbeat stats and health from the log', async () => {
      mockSoulsRepo.list.mockResolvedValue([makeSoul('agent-1')]);
      mockHbLogRepo.getStatsByAgentIds.mockResolvedValue(
        new Map([
          [
            'agent-1',
            {
              totalCycles: 4,
              totalCost: 2,
              avgDurationMs: 100,
              failureRate: 0.75,
            },
          ],
        ])
      );

      const res = await app.request('/acc/overview');

      expect(res.status).toBe(200);
      const json = await res.json();
      expect(mockHbLogRepo.getStatsByAgentIds).toHaveBeenCalledWith(['agent-1']);
      expect(mockHbLogRepo.getStatsByAgentIds).toHaveBeenCalledTimes(1);
      expect(json.data.soul.stats).toMatchObject({ totalCycles: 4, totalCost: 2 });
      expect(json.data.soul.health).toMatchObject({
        status: 'failed',
        score: 30,
        totalCycles: 4,
        failureRate: 0.75,
      });
    });

    it('does not fabricate zero metrics and healthy status when the log query fails', async () => {
      mockHbLogRepo.getStats.mockRejectedValue(new Error('db down'));
      mockSoulsRepo.list.mockResolvedValue([makeSoul('agent-1')]);
      mockHbLogRepo.getStatsByAgentIds.mockRejectedValueOnce(new Error('db down'));

      const res = await app.request('/acc/overview');

      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.data.soul.stats).toBeNull();
      expect(json.data.soul.health).toMatchObject({ status: 'unknown', score: null });
      expect(json.data.errors).toContain('Profile history unavailable');
    });

    it('includes real coding session states without counting configured teams as running', async () => {
      mockCrewsRepo.list.mockResolvedValue([makeCrew('team-1')]);
      mockCodingService.listSessions.mockReturnValue([
        { id: 'code-1', state: 'running', provider: 'codex' },
        { id: 'code-2', state: 'completed', provider: 'claude-code' },
      ]);
      const response = await app.request('/acc/overview');
      const json = await response.json();
      expect(json.data.coding.stats).toMatchObject({
        total: 2,
        running: 1,
        byState: { running: 1, completed: 1 },
      });
      expect(json.data.summary.runningRuntimes).toBe(1);
      expect(mockCrewsRepo.list).toHaveBeenCalledTimes(1);
      expect(mockClawService.listClaws).toHaveBeenCalledTimes(1);
      expect(mockSoulsRepo.list).toHaveBeenCalledTimes(1);
      expect(mockCodingService.listSessions).toHaveBeenCalledTimes(1);
    });
  });

  // ===========================================================================
  // GET /acc/status
  // ===========================================================================
});
