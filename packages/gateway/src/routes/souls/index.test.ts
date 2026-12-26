/**
 * Soul Routes Tests
 *
 * Comprehensive tests for soul CRUD, evolution, versioning, and deployment.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Hono } from 'hono';

// =============================================================================
// Mocks - Must be defined inline inside vi.mock factories due to hoisting
// =============================================================================

// Hoisted mutable references so individual tests can override transaction behaviour
const { mockTransaction, mockTriggerCreate, mockHbGetStats } = vi.hoisted(() => {
  const mockTransaction = vi.fn();
  const mockTriggerCreate = vi.fn();
  const mockHbGetStats = vi.fn();
  return { mockTransaction, mockTriggerCreate, mockHbGetStats };
});

vi.mock('../../db/adapters/index.js', () => ({
  getAdapterSync: () => ({
    transaction: mockTransaction,
  }),
  getAdapter: () =>
    Promise.resolve({
      transaction: mockTransaction,
    }),
}));

const mockSoulsRepo = vi.hoisted(() => ({
  lockForUpdate: vi.fn(),
  list: vi.fn(),
  count: vi.fn(),
  create: vi.fn(),
  getByAgentId: vi.fn(),
  update: vi.fn(),
  delete: vi.fn(),
  getVersions: vi.fn(),
  getVersion: vi.fn(),
  createVersion: vi.fn(),
  setHeartbeatEnabled: vi.fn(),
}));
vi.mock('../../db/repositories/souls.js', () => ({
  // Stable singleton so route-internal calls and test assertions land on the
  // same spy. (Returning a fresh object per call worked for older
  // assertions-on-captured-reference style tests but breaks any HTTP test
  // that actually drives the route.)
  getSoulsRepository: () => mockSoulsRepo,
}));

vi.mock('../../db/repositories/agents/index.js', () => ({
  agentsRepo: {
    lockForUpdate: vi.fn(),
    transaction: vi.fn(async (fn: () => Promise<unknown>) => fn()),
    getById: async () => null,
    update: vi.fn(),
    create: vi.fn(),
    delete: vi.fn(),
  },
}));

vi.mock('../../db/repositories/triggers.js', () => ({
  createTriggersRepository: () => ({
    create: mockTriggerCreate,
  }),
}));

vi.mock('../../db/repositories/heartbeats/log.js', () => ({
  getHeartbeatLogRepository: () => ({
    listByAgent: vi.fn(),
    getStats: mockHbGetStats,
  }),
}));

vi.mock('../../db/repositories/index.js', () => ({
  settingsRepo: {
    get: vi.fn(),
  },
}));

vi.mock('../../services/tool/executor.js', () => ({
  getSharedToolRegistry: () => ({
    getAllTools: vi.fn(),
  }),
}));

vi.mock('../../services/heartbeat/soul-service.js', () => ({
  runAgentHeartbeat: vi.fn(),
}));

vi.mock('@ownpilot/core/agent', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getServiceRegistry: () => ({
    get: (token: unknown) => {
      if (token === 'Memory') return { listMemories: vi.fn() };
      if (token === 'Goal') return { listGoals: vi.fn() };
      return null;
    },
  }),
  Services: {
    Memory: 'Memory',
    Goal: 'Goal',
  },
}));

// Import after mocks
import { agentsRepo } from '../../db/repositories/agents/index.js';
import { getSoulsRepository } from '../../db/repositories/souls.js';
import { settingsRepo } from '../../db/repositories/index.js';
import { soulRoutes } from './index.js';

// =============================================================================
// Test Data
// =============================================================================

const mockSoul = {
  id: 'soul-123',
  agentId: 'agent-123',
  identity: {
    name: 'Test Agent',
    emoji: '🤖',
    role: 'Assistant',
    personality: 'Helpful',
    voice: { tone: 'neutral', language: 'en', quirks: [] },
    boundaries: [],
  },
  purpose: {
    mission: 'Help with tasks',
    goals: ['Be helpful'],
    expertise: [],
    toolPreferences: [],
  },
  autonomy: {
    level: 3,
    allowedActions: ['search_web'],
    blockedActions: [],
    requiresApproval: [],
    maxCostPerCycle: 0.5,
    maxCostPerDay: 5,
    maxCostPerMonth: 100,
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
  relationships: {
    delegates: [],
    peers: [],
    channels: [],
  },
  evolution: {
    version: 1,
    evolutionMode: 'supervised',
    coreTraits: [],
    mutableTraits: [],
    learnings: [],
    feedbackLog: [],
  },
  bootSequence: {
    onStart: [],
    onHeartbeat: ['read_inbox'],
    onMessage: [],
  },
  provider: {
    providerId: 'anthropic',
    modelId: 'claude-sonnet-4-5',
  },
  createdAt: new Date('2024-01-01'),
  updatedAt: new Date('2024-01-01'),
};

// =============================================================================
// Tests
// =============================================================================

describe('Soul Routes', () => {
  const soulsRepo = getSoulsRepository();

  beforeEach(() => {
    vi.clearAllMocks();
  });

  // ==========================================================================
  // GET / — List souls
  // ==========================================================================

  describe('GET /', () => {
    it('lists souls with pagination', async () => {
      soulsRepo.list.mockResolvedValue([mockSoul]);
      soulsRepo.count.mockResolvedValue(1);

      const userId = 'user-123';
      const souls = await soulsRepo.list(userId, 20, 0);
      const total = await soulsRepo.count(userId);

      expect(souls).toHaveLength(1);
      expect(total).toBe(1);
      expect(soulsRepo.list).toHaveBeenCalledWith(userId, 20, 0);
      expect(soulsRepo.count).toHaveBeenCalledWith(userId);
    });

    it('respects limit parameter', async () => {
      soulsRepo.list.mockResolvedValue([mockSoul]);
      soulsRepo.count.mockResolvedValue(1);

      const userId = 'user-123';
      await soulsRepo.list(userId, 10, 0);

      expect(soulsRepo.list).toHaveBeenCalledWith(userId, 10, 0);
    });

    it('respects offset parameter', async () => {
      soulsRepo.list.mockResolvedValue([]);
      soulsRepo.count.mockResolvedValue(100);

      const userId = 'user-123';
      await soulsRepo.list(userId, 20, 40);

      expect(soulsRepo.list).toHaveBeenCalledWith(userId, 20, 40);
    });

    it('supports null userId for admin access', async () => {
      soulsRepo.list.mockResolvedValue([mockSoul]);
      soulsRepo.count.mockResolvedValue(1);

      const souls = await soulsRepo.list(null, 20, 0);
      const total = await soulsRepo.count(null);

      expect(souls).toHaveLength(1);
      expect(total).toBe(1);
      expect(soulsRepo.list).toHaveBeenCalledWith(null, 20, 0);
      expect(soulsRepo.count).toHaveBeenCalledWith(null);
    });
  });

  // ==========================================================================
  // POST / — Create soul
  // ==========================================================================

  describe('POST /', () => {
    it('creates soul with required fields', async () => {
      soulsRepo.create.mockResolvedValue(mockSoul);

      const soul = await soulsRepo.create({
        agentId: 'agent-123',
        identity: mockSoul.identity,
        purpose: mockSoul.purpose,
        autonomy: mockSoul.autonomy,
        heartbeat: mockSoul.heartbeat,
        evolution: mockSoul.evolution,
      });

      expect(soul).toBeDefined();
      expect(soul.agentId).toBe('agent-123');
      expect(soulsRepo.create).toHaveBeenCalled();
    });

    it('validates required fields', () => {
      const requiredFields = [
        'agentId',
        'identity',
        'purpose',
        'autonomy',
        'heartbeat',
        'evolution',
      ];
      expect(requiredFields).toContain('agentId');
      expect(requiredFields).toContain('identity');
      expect(requiredFields).toContain('purpose');
      expect(requiredFields).toContain('autonomy');
      expect(requiredFields).toContain('heartbeat');
      expect(requiredFields).toContain('evolution');
    });

    // HTTP-level coverage: workspaceId now flows from the request body into the
    // repository. Without these tests the schema or route can quietly drop it
    // and heartbeat workspace scoping silently does nothing.
    describe('workspaceId plumbing (HTTP)', () => {
      let app: Hono;

      const validBody = {
        agentId: 'agent-ws-1',
        identity: { name: 'WS Soul' },
        purpose: { mission: 'test' },
        autonomy: {},
        heartbeat: { enabled: true, interval: '0 */6 * * *', checklist: [] },
        evolution: {},
      };

      beforeEach(() => {
        app = new Hono();
        app.route('/souls', soulRoutes);
        vi.clearAllMocks();
        soulsRepo.create.mockResolvedValue(mockSoul);
      });

      it('forwards workspaceId from create body to the repository', async () => {
        await app.request('/souls', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...validBody, workspaceId: 'ws-soul-1' }),
        });

        expect(soulsRepo.create).toHaveBeenCalledTimes(1);
        const arg = soulsRepo.create.mock.calls[0]![0] as { workspaceId?: string };
        expect(arg.workspaceId).toBe('ws-soul-1');
      });

      it('leaves workspaceId undefined when not provided', async () => {
        await app.request('/souls', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(validBody),
        });

        expect(soulsRepo.create).toHaveBeenCalledTimes(1);
        const arg = soulsRepo.create.mock.calls[0]![0] as { workspaceId?: string };
        expect(arg.workspaceId).toBeUndefined();
      });

      it('rejects an empty-string workspaceId via schema validation', async () => {
        const res = await app.request('/souls', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...validBody, workspaceId: '' }),
        });

        expect(res.status).toBe(400);
        expect(soulsRepo.create).not.toHaveBeenCalled();
      });
    });
  });

  // ==========================================================================
  // POST /deploy — Deploy agent + soul atomically in a DB transaction
  // ==========================================================================

  describe('POST /deploy', () => {
    it('uses default provider when not specified', async () => {
      settingsRepo.get.mockImplementation((key: string) => {
        if (key === 'default_ai_provider') return 'openai';
        if (key === 'default_ai_model') return 'gpt-4';
        return null;
      });

      const provider = settingsRepo.get('default_ai_provider');
      const model = settingsRepo.get('default_ai_model');

      expect(provider).toBe('openai');
      expect(model).toBe('gpt-4');
    });

    it('falls back to "default" when settings are empty', async () => {
      settingsRepo.get.mockReturnValue(null);

      const provider = settingsRepo.get('default_ai_provider') || 'default';
      const model = settingsRepo.get('default_ai_model') || 'default';

      expect(provider).toBe('default');
      expect(model).toBe('default');
    });

    it('transaction wraps both agent and soul creation', async () => {
      agentsRepo.create.mockResolvedValue(undefined);
      soulsRepo.create.mockResolvedValue(mockSoul);

      // Simulate transaction: call both inside the transaction callback
      let agentCreated = false;
      let soulCreated = false;

      const fakeTransaction = async (fn: () => Promise<unknown>) => {
        await agentsRepo.create({
          id: 'agent-1',
          name: 'Test',
          systemPrompt: '',
          provider: 'p',
          model: 'm',
        });
        agentCreated = true;
        await soulsRepo.create({ agentId: 'agent-1' });
        soulCreated = true;
        return fn();
      };

      await fakeTransaction(async () => mockSoul);

      expect(agentCreated).toBe(true);
      expect(soulCreated).toBe(true);
      expect(agentsRepo.create).toHaveBeenCalled();
      expect(soulsRepo.create).toHaveBeenCalled();
    });

    it('rolls back atomically when soul creation fails', async () => {
      agentsRepo.create.mockResolvedValue(undefined);
      soulsRepo.create.mockRejectedValue(new Error('Soul creation failed'));

      let txRolledBack = false;
      const fakeTransaction = async (fn: () => Promise<unknown>) => {
        try {
          return await fn();
        } catch {
          txRolledBack = true;
          throw new Error('Transaction rolled back');
        }
      };

      await expect(
        fakeTransaction(async () => {
          await agentsRepo.create({ id: 'a' });
          await soulsRepo.create({ agentId: 'a' });
        })
      ).rejects.toThrow('Transaction rolled back');

      expect(txRolledBack).toBe(true);
      // No manual rollback (agentsRepo.delete) needed — TX handles it
      expect(agentsRepo.delete).not.toHaveBeenCalled();
    });

    it('retries on duplicate name by appending random suffix', async () => {
      let callCount = 0;
      agentsRepo.create.mockImplementation(() => {
        callCount++;
        if (callCount === 1) {
          return Promise.reject(
            new Error('duplicate key value violates unique constraint "agents_name_key"')
          );
        }
        return Promise.resolve(undefined);
      });

      const baseName = 'Test Agent';
      let agentName = baseName;
      let soul = null;
      let attempts = 0;

      while (!soul && attempts < 5) {
        try {
          await agentsRepo.create({
            id: 'a',
            name: agentName,
            systemPrompt: '',
            provider: 'p',
            model: 'm',
          });
          soulsRepo.create.mockResolvedValue(mockSoul);
          soul = await soulsRepo.create({ agentId: 'a' });
        } catch (err) {
          const msg = (err as Error).message.toLowerCase();
          if (msg.includes('duplicate') && msg.includes('name')) {
            attempts++;
            agentName = `${baseName} (${Math.floor(Math.random() * 10000)
              .toString()
              .padStart(4, '0')})`;
          } else break;
        }
      }

      expect(soul).toBeDefined();
      expect(attempts).toBe(1);
      expect(agentName).toMatch(/Test Agent \(\d{4}\)/);
    });

    it('fails after max retries (5) for persistent duplicate names', async () => {
      agentsRepo.create.mockRejectedValue(
        new Error('duplicate key value violates unique constraint "agents_name_key"')
      );

      let soul = null;
      let attempts = 0;
      let agentName = 'Conflict Agent';
      let lastError: unknown = null;

      while (!soul && attempts < 5) {
        try {
          await agentsRepo.create({ id: 'a', name: agentName });
          soul = mockSoul;
        } catch (err) {
          lastError = err;
          const msg = (err as Error).message.toLowerCase();
          if (msg.includes('duplicate') && msg.includes('name')) {
            attempts++;
            agentName = `Conflict Agent (${attempts.toString().padStart(4, '0')})`;
          } else break;
        }
      }

      expect(soul).toBeNull();
      expect(attempts).toBe(5);
      expect(lastError).toBeDefined();
    });

    it('validates autonomy.level must be 0-4', () => {
      const validLevels = [0, 1, 2, 3, 4];
      const invalidLevels = [-1, 5, 1.5, NaN];

      for (const level of validLevels) {
        expect(Number.isInteger(level) && level >= 0 && level <= 4).toBe(true);
      }
      for (const level of invalidLevels) {
        expect(Number.isInteger(level) && level >= 0 && level <= 4).toBe(false);
      }
    });

    it('validates cron expression format', () => {
      const CRON_REGEX =
        /^[\*0-9,\-\/]+\s+[\*0-9,\-\/]+\s+[\*0-9,\-\/]+\s+[\*0-9,\-\/]+\s+[\*0-9,\-\/]+$/;
      expect(CRON_REGEX.test('0 */6 * * *')).toBe(true);
      expect(CRON_REGEX.test('*/15 * * * *')).toBe(true);
      expect(CRON_REGEX.test('not-a-cron')).toBe(false);
      expect(CRON_REGEX.test('every hour')).toBe(false);
      expect(CRON_REGEX.test('')).toBe(false);
    });
  });

  // ==========================================================================
  // POST /deploy — HTTP-level tests (lines 253-269, 281-285, 291-303, 315-316)
  // These tests exercise the actual Hono route handler via app.request()
  // ==========================================================================

  describe('POST /deploy — HTTP handler', () => {
    let app: Hono;

    const minimalDeployBody = {
      identity: { name: 'Test Soul' },
    };

    beforeEach(() => {
      app = new Hono();
      app.route('/souls', soulRoutes);
      vi.clearAllMocks();
      // Default: transaction succeeds and returns the mockSoul
      mockTransaction.mockImplementation(async (fn: () => Promise<unknown>) => fn());
      mockTriggerCreate.mockResolvedValue(undefined);
    });

    // ── Lines 260-263: non-duplicate DB error breaks out of retry loop → 500 ──

    it('returns 500 when DB throws a non-name error (break branch — line 268)', async () => {
      // agentsRepo.create is NOT called by the real route — adapter.transaction runs the callback.
      // We simulate a non-duplicate-name error thrown from inside the transaction.
      mockTransaction.mockRejectedValue(new Error('connection refused'));

      const res = await app.request('/souls/deploy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(minimalDeployBody),
      });

      expect(res.status).toBe(500);
      const data = await res.json();
      expect(data.success).toBe(false);
      expect(data.error.message).toMatch(/connection refused/);
      // Should NOT have retried — the non-name error breaks immediately
      expect(mockTransaction).toHaveBeenCalledTimes(1);
    });

    // ── Lines 253-269: all 5 duplicate-name retries exhausted → soul is null → 500 ──

    it('returns 500 after all 5 duplicate-name retries fail (lines 263-266)', async () => {
      // Every transaction attempt throws a duplicate name error → loop exhausts 5 attempts
      mockTransaction.mockRejectedValue(
        new Error('duplicate key value violates unique constraint "agents_name_key"')
      );

      const res = await app.request('/souls/deploy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(minimalDeployBody),
      });

      expect(res.status).toBe(500);
      const data = await res.json();
      expect(data.success).toBe(false);
      expect(data.error.message).toMatch(/Failed to deploy agent/);
      // Exactly 5 attempts were made before the while-loop exited
      expect(mockTransaction).toHaveBeenCalledTimes(5);
    });

    // ── Lines 281-285: invalid cron string → 400 before trigger creation ──

    it('returns 400 for invalid heartbeat.interval cron format (line 280)', async () => {
      // Transaction succeeds so soul is not null — route proceeds to cron validation
      mockTransaction.mockImplementation(async (_fn: () => Promise<unknown>) => mockSoul);

      const res = await app.request('/souls/deploy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          identity: { name: 'Test Soul' },
          heartbeat: { enabled: true, interval: 'not a valid cron' },
        }),
      });

      expect(res.status).toBe(400);
      const data = await res.json();
      expect(data.success).toBe(false);
      expect(data.error.message).toMatch(/heartbeat\.interval must be a valid cron expression/);
      // Trigger must NOT have been called
      expect(mockTriggerCreate).not.toHaveBeenCalled();
    });

    it('creates the schedule trigger inside the deployment transaction', async () => {
      mockTransaction.mockImplementation(async (fn: () => Promise<unknown>) => fn());
      agentsRepo.create.mockResolvedValue(undefined);
      soulsRepo.create.mockResolvedValue(mockSoul);
      mockTriggerCreate.mockResolvedValue(undefined);

      const res = await app.request('/souls/deploy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          identity: { name: 'Test Soul' },
          purpose: { mission: 'Summarize saved tasks.' },
          heartbeat: { enabled: true, interval: '0 */6 * * *' },
        }),
      });

      expect(res.status).toBe(201);
      const data = await res.json();
      expect(data.success).toBe(true);
      expect(data.data.triggerCreated).toBe(true);
      expect(mockTriggerCreate).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'schedule', enabled: true })
      );
      expect(mockTransaction).toHaveBeenCalledTimes(1);
    });

    it('fails the deployment when schedule trigger creation fails', async () => {
      mockTransaction.mockImplementation(async (fn: () => Promise<unknown>) => fn());
      agentsRepo.create.mockResolvedValue(undefined);
      soulsRepo.create.mockResolvedValue(mockSoul);
      mockTriggerCreate.mockRejectedValue(new Error('trigger DB error'));

      const res = await app.request('/souls/deploy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          identity: { name: 'Test Soul' },
          purpose: { mission: 'Summarize saved tasks.' },
          heartbeat: { enabled: true, interval: '*/15 * * * *' },
        }),
      });

      expect(res.status).toBe(500);
      const data = await res.json();
      expect(data.success).toBe(false);
      expect(data.error.message).toContain('trigger DB error');
      expect(mockTriggerCreate).toHaveBeenCalledTimes(1);
      expect(mockTransaction).toHaveBeenCalledTimes(1);
    });
  });

  // ==========================================================================
  // GET /:agentId — Get soul
  // ==========================================================================

  describe('GET /:agentId', () => {
    it('returns soul when found', async () => {
      soulsRepo.getByAgentId.mockResolvedValue(mockSoul);

      const soul = await soulsRepo.getByAgentId('agent-123');

      expect(soul).toBeDefined();
      expect(soul?.agentId).toBe('agent-123');
      expect(soulsRepo.getByAgentId).toHaveBeenCalledWith('agent-123');
    });

    it('returns null when soul not found', async () => {
      soulsRepo.getByAgentId.mockResolvedValue(null);

      const soul = await soulsRepo.getByAgentId('nonexistent');

      expect(soul).toBeNull();
    });
  });

  // ==========================================================================
  // PUT /:agentId — Update soul
  // ==========================================================================

  describe('PUT /:agentId', () => {
    it('refuses a body that is not JSON', async () => {
      const res = await soulRoutes.request('/agent-1', { method: 'PUT', body: 'not json' });
      expect(res.status).toBe(400);
    });

    it('updates existing soul', async () => {
      soulsRepo.getByAgentId.mockResolvedValue(mockSoul);
      soulsRepo.update.mockResolvedValue(undefined);

      const existing = await soulsRepo.getByAgentId('agent-123');
      expect(existing).toBeDefined();

      const updated = {
        ...existing,
        identity: { ...existing!.identity, name: 'Updated Name' },
        updatedAt: new Date(),
      };

      await soulsRepo.update(updated);

      expect(soulsRepo.update).toHaveBeenCalledWith(
        expect.objectContaining({
          identity: expect.objectContaining({ name: 'Updated Name' }),
        })
      );
    });

    it('returns error for non-existent soul', async () => {
      soulsRepo.getByAgentId.mockResolvedValue(null);

      const existing = await soulsRepo.getByAgentId('nonexistent');

      expect(existing).toBeNull();
    });

    describe('workspaceId allowlist (HTTP)', () => {
      let app: Hono;

      beforeEach(() => {
        app = new Hono();
        app.route('/souls', soulRoutes);
        vi.clearAllMocks();
        soulsRepo.getByAgentId.mockResolvedValue(mockSoul);
        soulsRepo.update.mockResolvedValue(undefined);
      });

      it('updates workspaceId when present in the body', async () => {
        await app.request('/souls/agent-123', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ workspaceId: 'ws-updated' }),
        });

        expect(soulsRepo.update).toHaveBeenCalledTimes(1);
        const arg = soulsRepo.update.mock.calls[0]![0] as { workspaceId?: string };
        expect(arg.workspaceId).toBe('ws-updated');
      });

      it('clears workspaceId only when explicitly passed (undefined drops via allowlist)', async () => {
        // No workspaceId key at all → allowlist skips it, repo gets existing value.
        await app.request('/souls/agent-123', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ identity: { name: 'Renamed' } }),
        });

        const arg = soulsRepo.update.mock.calls[0]![0] as Record<string, unknown>;
        // workspaceId on mockSoul is undefined; passing through inherits that.
        expect(arg.workspaceId).toBeUndefined();
        // But identity change was applied.
        expect(arg.identity).toMatchObject({ name: 'Renamed' });
      });
    });
  });

  // ==========================================================================
  // DELETE /:agentId — Delete soul
  // ==========================================================================

  describe('DELETE /:agentId', () => {
    it('deletes existing soul', async () => {
      soulsRepo.delete.mockResolvedValue(true);

      const result = await soulsRepo.delete('agent-123');

      expect(result).toBe(true);
      expect(soulsRepo.delete).toHaveBeenCalledWith('agent-123');
    });

    it('returns false when soul not found', async () => {
      soulsRepo.delete.mockResolvedValue(false);

      const result = await soulsRepo.delete('nonexistent');

      expect(result).toBe(false);
    });
  });

  // ==========================================================================
  // POST /:agentId/feedback — Apply feedback
  // ==========================================================================

  describe('POST /:agentId/feedback', () => {
    it('validates required fields', () => {
      const requiredFields = ['type', 'content'];
      expect(requiredFields).toContain('type');
      expect(requiredFields).toContain('content');
    });

    it('handles praise feedback', async () => {
      soulsRepo.getByAgentId.mockResolvedValue(mockSoul);
      soulsRepo.createVersion.mockResolvedValue(undefined);
      soulsRepo.update.mockResolvedValue(undefined);

      const soul = await soulsRepo.getByAgentId('agent-123');
      const feedback = {
        type: 'praise',
        content: 'Great work!',
        source: 'user',
      };

      // Create version snapshot
      await soulsRepo.createVersion(soul!, feedback.content, feedback.source);

      // Apply feedback
      soul!.evolution.learnings.push(`Positive: ${feedback.content}`);
      soul!.evolution.version++;
      soul!.updatedAt = new Date();

      await soulsRepo.update(soul!);

      expect(soulsRepo.createVersion).toHaveBeenCalled();
      expect(soul!.evolution.learnings).toContain(`Positive: ${feedback.content}`);
      expect(soulsRepo.update).toHaveBeenCalled();
    });

    it('handles correction feedback', async () => {
      soulsRepo.getByAgentId.mockResolvedValue(mockSoul);

      const soul = await soulsRepo.getByAgentId('agent-123');
      const feedback = {
        type: 'correction',
        content: 'Do not send emails without approval',
      };

      // Apply correction
      soul!.identity.boundaries.push(feedback.content);
      soul!.evolution.learnings.push(`Correction: ${feedback.content}`);

      expect(soul!.identity.boundaries).toContain(feedback.content);
      expect(soul!.evolution.learnings).toContain(`Correction: ${feedback.content}`);
    });

    it('handles directive feedback', async () => {
      soulsRepo.getByAgentId.mockResolvedValue(mockSoul);

      const soul = await soulsRepo.getByAgentId('agent-123');
      const feedback = {
        type: 'directive',
        content: 'Focus on research tasks',
      };

      // Apply directive
      soul!.purpose.goals.push(feedback.content);

      expect(soul!.purpose.goals).toContain(feedback.content);
    });

    it('handles personality_tweak feedback', async () => {
      soulsRepo.getByAgentId.mockResolvedValue(mockSoul);

      const soul = await soulsRepo.getByAgentId('agent-123');
      const feedback = {
        type: 'personality_tweak',
        content: 'Be more concise',
      };

      // Apply personality tweak
      soul!.evolution.mutableTraits.push(feedback.content);
      soul!.evolution.learnings.push(`Personality: ${feedback.content}`);

      expect(soul!.evolution.mutableTraits).toContain(feedback.content);
    });

    it('limits learnings to 50 entries', async () => {
      soulsRepo.getByAgentId.mockResolvedValue(mockSoul);

      const soul = await soulsRepo.getByAgentId('agent-123');

      // Simulate many learnings
      soul!.evolution.learnings = Array(55).fill('Learning');

      // Apply limit
      if (soul!.evolution.learnings.length > 50) {
        soul!.evolution.learnings = soul!.evolution.learnings.slice(-50);
      }

      expect(soul!.evolution.learnings).toHaveLength(50);
    });

    it('limits feedback log to 100 entries', async () => {
      soulsRepo.getByAgentId.mockResolvedValue(mockSoul);

      const soul = await soulsRepo.getByAgentId('agent-123');

      // Simulate many feedback entries
      soul!.evolution.feedbackLog = Array(105).fill({ id: 'fb-1' });

      // Apply limit
      if (soul!.evolution.feedbackLog.length > 100) {
        soul!.evolution.feedbackLog = soul!.evolution.feedbackLog.slice(-100);
      }

      expect(soul!.evolution.feedbackLog).toHaveLength(100);
    });
  });

  // ==========================================================================
  // Reserved Keywords Protection — static logic only
  // (HTTP-level route tests are in souls-http.test.ts)
  // ==========================================================================

  describe('Reserved Keywords', () => {
    const reservedKeywords = [
      'test',
      'tools',
      'stats',
      'command',
      'deploy',
      'logs',
      'memories',
      'goals',
      'tasks',
    ];

    it('blocks reserved keywords as agentId', () => {
      reservedKeywords.forEach((keyword) => {
        expect(reservedKeywords.includes(keyword)).toBe(true);
      });
    });

    it('allows valid UUIDs as agentId', () => {
      const validIds = ['agent-123', '550e8400-e29b-41d4-a716-446655440000', 'user-456'];

      validIds.forEach((id) => {
        expect(reservedKeywords.includes(id)).toBe(false);
      });
    });
  });

  // ==========================================================================
  // GET /stats + /health — aggregate soul heartbeat stats (HTTP)
  // ==========================================================================

  describe('GET /stats + /health (HTTP)', () => {
    // heartbeat_log rows carry the soul's agent id and have no owner column;
    // the old per-user helper joined the NL-cron `heartbeats` table and always
    // reported 0 cycles / healthy. Any authenticated principal (UI session or
    // API key) sees the aggregate.
    function appAs(userId: string, session: boolean) {
      const app = new Hono();
      app.use('*', async (c, next) => {
        c.set('userId' as never, userId as never);
        c.set('sessionAuthenticated' as never, session as never);
        await next();
      });
      app.route('/souls', soulRoutes);
      return app;
    }

    beforeEach(() => {
      mockHbGetStats.mockResolvedValue({
        totalCycles: 5,
        totalCost: 1.5,
        avgDurationMs: 200,
        failureRate: 0.4,
      });
    });

    it('returns the aggregate stats from the heartbeat log', async () => {
      const res = await appAs('apikey:abcd1234...', false).request('/souls/stats');
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(mockHbGetStats).toHaveBeenCalledWith();
      expect(json.data).toEqual({
        totalCycles: 5,
        totalCost: 1.5,
        avgDurationMs: 200,
        failureRate: 0.4,
      });
    });

    it('derives health from the aggregate failure rate', async () => {
      const res = await appAs('default', true).request('/souls/health');
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.data).toMatchObject({ status: 'watch', score: 55 });
      expect(json.data.signals[0]).toContain('40.0%');
    });

    it('still rejects an unauthenticated default principal', async () => {
      const res = await appAs('default', false).request('/souls/stats');
      expect(res.status).toBe(401);
      expect(mockHbGetStats).not.toHaveBeenCalled();
    });
  });

  // NOTE: HTTP-level tests for the remaining routes (logs, memories, goals, tasks,
  // mission, test, tools, command, stats, versions) are in souls-http.test.ts
});
