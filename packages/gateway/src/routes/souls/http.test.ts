/**
 * Soul Routes — HTTP-level tests
 *
 * Uses hoisted singletons for all mocks so that route handlers
 * and tests access the SAME vi.fn() objects.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Hono } from 'hono';

// ---------------------------------------------------------------------------
// Hoisted singletons — shared between vi.mock factories and test code
// ---------------------------------------------------------------------------

const { mockSoulsRepo, mockToolRegistry, mockGetSharedToolRegistry, mockMemorySvc, mockListClaws } =
  vi.hoisted(() => ({
    mockSoulsRepo: {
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
    },
    mockToolRegistry: {
      getAllTools: vi.fn(),
    },
    mockGetSharedToolRegistry: vi.fn(),
    mockMemorySvc: { listMemories: vi.fn() },
    mockListClaws: vi.fn(),
  }));

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

vi.mock('../../db/repositories/souls.js', () => ({
  getSoulsRepository: () => mockSoulsRepo,
}));

vi.mock('../../services/tool/executor.js', () => ({
  getSharedToolRegistry: mockGetSharedToolRegistry,
}));

vi.mock('@ownpilot/core/services/claw', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getClawService: () => ({ listClaws: mockListClaws }),
}));

vi.mock('../../db/repositories/agents/index.js', () => ({
  agentsRepo: {
    create: vi.fn(),
    delete: vi.fn(),
    lockForUpdate: vi.fn(),
    transaction: vi.fn(async (fn: () => Promise<unknown>) => fn()),
    getById: async () => null,
    update: vi.fn(),
  },
}));

vi.mock('@ownpilot/core/services', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getServiceRegistry: () => ({
    get: (token: unknown) => {
      if (token === 'Memory') return mockMemorySvc;
      return null;
    },
  }),
  getMemoryService: () => mockMemorySvc,
  Services: { Memory: 'Memory' },
}));

import { soulRoutes } from './index.js';

// ---------------------------------------------------------------------------
// Test helpers
// ---------------------------------------------------------------------------

const AGENT_ID = 'agent-abc';

const mockSoul = {
  id: 'soul-1',
  agentId: AGENT_ID,
  identity: {
    name: 'Test Agent',
    emoji: '🤖',
    role: 'Assistant',
    personality: 'Helpful',
    voice: { tone: 'neutral', language: 'en', quirks: [] },
    boundaries: [],
  },
  purpose: {
    mission: 'Help users',
    goals: ['Be helpful'],
    expertise: [],
    toolPreferences: [],
  },
  autonomy: {
    level: 3,
    allowedActions: ['search_web'],
    blockedActions: [],
    requiresApproval: [],
  },
  evolution: {
    version: 1,
    coreTraits: [],
    mutableTraits: [],
    learnings: [],
    feedbackLog: [],
  },
  provider: { providerId: 'anthropic', modelId: 'claude-sonnet-4-5' },
  createdAt: new Date('2024-01-01'),
  updatedAt: new Date('2024-01-01'),
};

function createApp() {
  const app = new Hono();
  app.route('/souls', soulRoutes);
  return app;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('Soul Routes — HTTP-level', () => {
  let app: Hono;

  beforeEach(() => {
    vi.clearAllMocks();
    app = createApp();
    // Default soul present
    mockSoulsRepo.getByAgentId.mockResolvedValue({ ...mockSoul });
    mockSoulsRepo.update.mockResolvedValue(undefined);
    mockSoulsRepo.getVersions.mockResolvedValue([]);
    mockSoulsRepo.getVersion.mockResolvedValue(null);
    mockSoulsRepo.createVersion.mockResolvedValue(undefined);
    mockListClaws.mockResolvedValue([]);
    mockToolRegistry.getAllTools.mockReturnValue([]);
    mockGetSharedToolRegistry.mockReturnValue(mockToolRegistry);
    mockMemorySvc.listMemories.mockResolvedValue([]);
  });

  // ── GET / ──

  describe('GET /', () => {
    it('returns souls list', async () => {
      mockSoulsRepo.list.mockResolvedValue([mockSoul]);
      mockSoulsRepo.count.mockResolvedValue(1);
      const res = await app.request('/souls');
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.data.items).toHaveLength(1);
      expect(data.data.total).toBe(1);
    });
  });

  // ── GET /:agentId/memories ──

  describe('GET /:agentId/memories', () => {
    it('returns memories and learnings when soul exists', async () => {
      mockMemorySvc.listMemories.mockResolvedValue([
        { id: 'm1', content: 'Test memory', source: 'chat', createdAt: new Date() },
      ]);

      const res = await app.request(`/souls/${AGENT_ID}/memories`);
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.data.memories).toHaveLength(1);
      expect(data.data).toHaveProperty('learnings');
    });

    it('returns 404 when soul not found', async () => {
      mockSoulsRepo.getByAgentId.mockResolvedValue(null);
      const res = await app.request(`/souls/${AGENT_ID}/memories`);
      expect(res.status).toBe(404);
    });

    it('returns 404 for reserved keyword agentId', async () => {
      const res = await app.request('/souls/memories/memories');
      expect(res.status).toBe(404);
    });
  });

  // ── GET /:agentId/tools ──

  describe('GET /:agentId/tools', () => {
    it('returns tool list with status categorization', async () => {
      mockToolRegistry.getAllTools.mockReturnValue([
        { definition: { name: 'search_web', description: 'Search the web' } },
        { definition: { name: 'mcp.browser', description: 'Browser tool' } },
        { definition: { name: 'custom.my_tool', description: 'My tool' } },
        { definition: { name: 'skill.translator', description: 'Translator' } },
        { definition: { name: 'plugin.slack', description: 'Slack' } },
        { definition: { name: 'execute_shell', description: 'Shell', providerName: 'core' } },
      ]);
      const soul = {
        ...mockSoul,
        autonomy: {
          ...mockSoul.autonomy,
          allowedActions: ['search_web'],
          blockedActions: ['execute_shell'],
        },
      };
      mockSoulsRepo.getByAgentId.mockResolvedValue(soul);

      const res = await app.request(`/souls/${AGENT_ID}/tools`);
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.data.tools).toHaveLength(6);

      const webTool = data.data.tools.find((t: any) => t.name === 'search_web');
      expect(webTool.status).toBe('allowed');

      const shellTool = data.data.tools.find((t: any) => t.name === 'execute_shell');
      expect(shellTool.status).toBe('blocked');

      const mcpTool = data.data.tools.find((t: any) => t.name === 'mcp.browser');
      expect(mcpTool.category).toBe('mcp');

      const pluginTool = data.data.tools.find((t: any) => t.name === 'plugin.slack');
      expect(pluginTool.category).toBe('mcp');

      const customTool = data.data.tools.find((t: any) => t.name === 'custom.my_tool');
      expect(customTool.category).toBe('custom');
    });

    it('assigns ext. prefix tools to custom category', async () => {
      mockToolRegistry.getAllTools.mockReturnValue([
        { definition: { name: 'ext.my_extension', description: 'Extension tool' } },
      ]);

      const res = await app.request(`/souls/${AGENT_ID}/tools`);
      expect(res.status).toBe(200);
      const data = await res.json();
      const extTool = data.data.tools.find((t: any) => t.name === 'ext.my_extension');
      expect(extTool.category).toBe('custom');
    });

    it('returns 404 when soul not found', async () => {
      mockSoulsRepo.getByAgentId.mockResolvedValue(null);
      const res = await app.request(`/souls/${AGENT_ID}/tools`);
      expect(res.status).toBe(404);
    });

    it('returns 500 when tool registry unavailable', async () => {
      mockGetSharedToolRegistry.mockReturnValueOnce(null);

      const res = await app.request(`/souls/${AGENT_ID}/tools`);
      expect(res.status).toBe(500);
    });

    it('returns 404 for reserved keyword', async () => {
      const res = await app.request('/souls/tools/tools');
      expect(res.status).toBe(404);
    });
  });

  // ── PUT /:agentId/tools ──

  describe('PUT /:agentId/tools', () => {
    it('updates allowed and blocked tool lists', async () => {
      const soul = {
        ...mockSoul,
        autonomy: { ...mockSoul.autonomy, allowedActions: [], blockedActions: [] },
      };
      mockSoulsRepo.getByAgentId.mockResolvedValue(soul);

      const res = await app.request(`/souls/${AGENT_ID}/tools`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ allowed: ['search_web'], blocked: ['execute_shell'] }),
      });
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.data.allowed).toContain('search_web');
      expect(data.data.blocked).toContain('execute_shell');
    });

    it('only updates allowed when blocked not provided', async () => {
      const soul = {
        ...mockSoul,
        autonomy: { ...mockSoul.autonomy, allowedActions: [], blockedActions: ['old'] },
      };
      mockSoulsRepo.getByAgentId.mockResolvedValue(soul);

      const res = await app.request(`/souls/${AGENT_ID}/tools`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ allowed: ['new_tool'] }),
      });
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.data.blocked).toContain('old');
      expect(data.data.allowed).toContain('new_tool');
    });

    it('returns 404 when soul not found', async () => {
      mockSoulsRepo.getByAgentId.mockResolvedValue(null);
      const res = await app.request(`/souls/${AGENT_ID}/tools`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ allowed: [] }),
      });
      expect(res.status).toBe(404);
    });

    it('returns 404 for reserved keyword', async () => {
      const res = await app.request('/souls/tools/tools', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ allowed: [] }),
      });
      expect(res.status).toBe(404);
    });
  });

  // ── GET /:agentId/versions ──

  describe('GET /:agentId/versions', () => {
    it('returns version list', async () => {
      mockSoulsRepo.getVersions.mockResolvedValue([{ v: 1 }, { v: 2 }]);

      const res = await app.request(`/souls/${AGENT_ID}/versions`);
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.data).toHaveLength(2);
    });

    it('returns 404 when soul not found', async () => {
      mockSoulsRepo.getByAgentId.mockResolvedValue(null);
      const res = await app.request(`/souls/${AGENT_ID}/versions`);
      expect(res.status).toBe(404);
    });
  });

  // ── GET /:agentId/versions/:v ──

  describe('GET /:agentId/versions/:v', () => {
    it('returns specific version when found', async () => {
      mockSoulsRepo.getVersion.mockResolvedValue({ v: 1, snapshot: { id: 'soul-1' } });

      const res = await app.request(`/souls/${AGENT_ID}/versions/1`);
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.data.v).toBe(1);
    });

    it('returns 404 when version not found', async () => {
      mockSoulsRepo.getVersion.mockResolvedValue(null);

      const res = await app.request(`/souls/${AGENT_ID}/versions/99`);
      expect(res.status).toBe(404);
    });

    it('returns 404 when soul not found', async () => {
      mockSoulsRepo.getByAgentId.mockResolvedValue(null);
      const res = await app.request(`/souls/${AGENT_ID}/versions/1`);
      expect(res.status).toBe(404);
    });
  });

  // ── POST / (create soul) ──

  describe('POST /', () => {
    const validBody = {
      agentId: 'new-agent-id',
      identity: mockSoul.identity,
      purpose: mockSoul.purpose,
      autonomy: mockSoul.autonomy,
      evolution: mockSoul.evolution,
    };

    it('creates soul and returns 201', async () => {
      mockSoulsRepo.create.mockResolvedValue({ ...mockSoul, agentId: 'new-agent-id' });

      const res = await app.request('/souls', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(validBody),
      });

      expect(res.status).toBe(201);
      const data = await res.json();
      expect(data.success).toBe(true);
      expect(data.data.agentId).toBeDefined();
    });

    it('returns 400 when required fields are missing', async () => {
      const res = await app.request('/souls', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ agentId: 'x' }), // missing identity, purpose, etc.
      });

      expect(res.status).toBe(400);
      const data = await res.json();
      expect(data.error.code).toBe('VALIDATION_ERROR');
    });

    it('returns 400 for invalid autonomy.level (out-of-range)', async () => {
      const res = await app.request('/souls', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...validBody,
          autonomy: { ...mockSoul.autonomy, level: 5 },
        }),
      });

      expect(res.status).toBe(400);
      const data = await res.json();
      expect(data.error.message).toContain('autonomy.level');
    });

    it('returns 400 for fractional autonomy.level', async () => {
      const res = await app.request('/souls', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...validBody,
          autonomy: { ...mockSoul.autonomy, level: 1.5 },
        }),
      });

      expect(res.status).toBe(400);
    });

    it('returns 500 on DB error', async () => {
      mockSoulsRepo.create.mockRejectedValue(new Error('DB write failed'));

      const res = await app.request('/souls', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(validBody),
      });

      expect(res.status).toBe(500);
    });
  });

  // ── GET /:agentId ──

  describe('GET /:agentId', () => {
    it('returns soul when found', async () => {
      const res = await app.request(`/souls/${AGENT_ID}`);
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.data.agentId).toBe(AGENT_ID);
    });

    it('returns 404 when soul not found', async () => {
      mockSoulsRepo.getByAgentId.mockResolvedValue(null);
      const res = await app.request(`/souls/${AGENT_ID}`);
      expect(res.status).toBe(404);
    });

    it('returns 500 on DB error', async () => {
      mockSoulsRepo.getByAgentId.mockRejectedValue(new Error('DB error'));
      const res = await app.request(`/souls/${AGENT_ID}`);
      expect(res.status).toBe(500);
    });
  });

  // ── PUT /:agentId — update soul + validateEvolutionChanges ──

  describe('PUT /:agentId', () => {
    it('refuses a body that is not JSON', async () => {
      const res = await app.request(`/souls/${AGENT_ID}`, { method: 'PUT', body: '{' });
      expect(res.status).toBe(400);
      expect(mockSoulsRepo.update).not.toHaveBeenCalled();
    });

    it('updates soul identity and returns updated soul', async () => {
      const updatedSoul = { ...mockSoul, identity: { ...mockSoul.identity, name: 'Updated Name' } };
      mockSoulsRepo.getByAgentId
        .mockResolvedValueOnce({ ...mockSoul })
        .mockResolvedValueOnce(updatedSoul);

      const res = await app.request(`/souls/${AGENT_ID}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identity: { ...mockSoul.identity, name: 'Updated Name' } }),
      });

      expect(res.status).toBe(200);
      expect(mockSoulsRepo.update).toHaveBeenCalled();
    });

    // F570: an interval edit must reschedule the existing trigger (same id).

    it('allows update when no evolution changes (validateEvolutionChanges early return)', async () => {
      mockSoulsRepo.getByAgentId
        .mockResolvedValueOnce({ ...mockSoul })
        .mockResolvedValueOnce({ ...mockSoul });

      const res = await app.request(`/souls/${AGENT_ID}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ purpose: { ...mockSoul.purpose, mission: 'New mission' } }),
      });

      expect(res.status).toBe(200);
    });

    it('allows coreTraits update when existing coreTraits are empty (can be set initially)', async () => {
      const soulNoTraits = {
        ...mockSoul,
        evolution: { ...mockSoul.evolution, coreTraits: [] },
      };
      mockSoulsRepo.getByAgentId
        .mockResolvedValueOnce(soulNoTraits)
        .mockResolvedValueOnce(soulNoTraits);

      const res = await app.request(`/souls/${AGENT_ID}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          evolution: { ...mockSoul.evolution, coreTraits: ['honesty'] },
        }),
      });

      expect(res.status).toBe(200);
    });

    it('returns 400 when coreTraits are modified after initial set (core trait protection — length diff)', async () => {
      const soulWithTraits = {
        ...mockSoul,
        evolution: {
          ...mockSoul.evolution,
          coreTraits: ['honesty', 'helpfulness'],
        },
      };
      mockSoulsRepo.getByAgentId.mockResolvedValue(soulWithTraits);

      const res = await app.request(`/souls/${AGENT_ID}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          evolution: { ...mockSoul.evolution, coreTraits: ['honesty'] }, // different length
        }),
      });

      expect(res.status).toBe(400);
      const data = await res.json();
      expect(data.error.message).toContain('Core traits');
    });

    it('returns 400 when coreTraits changed with same length (every() check)', async () => {
      const soulWithTraits = {
        ...mockSoul,
        evolution: {
          ...mockSoul.evolution,
          coreTraits: ['honesty', 'helpfulness'],
        },
      };
      mockSoulsRepo.getByAgentId.mockResolvedValue(soulWithTraits);

      const res = await app.request(`/souls/${AGENT_ID}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          // Same length (2) but different content → isSame=false → error
          evolution: { coreTraits: ['honesty', 'courage'] },
        }),
      });

      expect(res.status).toBe(400);
      const data = await res.json();
      expect(data.error.message).toContain('Core traits');
    });

    it('returns 404 when soul not found', async () => {
      mockSoulsRepo.getByAgentId.mockResolvedValue(null);

      const res = await app.request(`/souls/${AGENT_ID}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identity: mockSoul.identity }),
      });

      expect(res.status).toBe(404);
    });

    it('returns 500 on DB error', async () => {
      mockSoulsRepo.getByAgentId.mockRejectedValue(new Error('DB error'));

      const res = await app.request(`/souls/${AGENT_ID}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identity: mockSoul.identity }),
      });

      expect(res.status).toBe(500);
    });
  });

  // ── DELETE /:agentId ──

  describe('DELETE /:agentId', () => {
    it('deletes soul and returns deleted: true', async () => {
      mockSoulsRepo.delete.mockResolvedValue(true);

      const res = await app.request(`/souls/${AGENT_ID}`, { method: 'DELETE' });
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.data.deleted).toBe(true);
    });

    it('returns 404 when soul not found', async () => {
      mockSoulsRepo.getByAgentId.mockResolvedValue(null);
      mockSoulsRepo.delete.mockResolvedValue(false);

      const res = await app.request(`/souls/${AGENT_ID}`, { method: 'DELETE' });
      expect(res.status).toBe(404);
    });

    it('returns 500 on DB error', async () => {
      mockSoulsRepo.delete.mockRejectedValue(new Error('DB error'));

      const res = await app.request(`/souls/${AGENT_ID}`, { method: 'DELETE' });
      expect(res.status).toBe(500);
    });

    it('keeps an identity that claws still have, because they would not run without it', async () => {
      mockListClaws.mockResolvedValue([
        { name: 'Report', soulId: 'soul-1' },
        { name: 'Other', soulId: 'soul-2' },
      ]);
      const res = await app.request(`/souls/${AGENT_ID}`, { method: 'DELETE' });
      expect(res.status).toBe(409);
      expect((await res.json()).error.message).toMatch(/"Report"\. Delete/);
      expect(mockSoulsRepo.delete).not.toHaveBeenCalled();
    });
  });

  // ── POST /:agentId/feedback ──

  describe('POST /:agentId/feedback', () => {
    it('applies praise feedback and increments version', async () => {
      const res = await app.request(`/souls/${AGENT_ID}/feedback`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'praise', content: 'Great work!', source: 'user' }),
      });

      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.data.evolution.learnings).toContain('Positive: Great work!');
      expect(data.data.evolution.version).toBe(2); // incremented from 1
      expect(mockSoulsRepo.createVersion).toHaveBeenCalled();
      expect(mockSoulsRepo.update).toHaveBeenCalled();
    });

    it('applies correction feedback and updates boundaries', async () => {
      const res = await app.request(`/souls/${AGENT_ID}/feedback`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'correction', content: 'No spam emails' }),
      });

      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.data.identity.boundaries).toContain('No spam emails');
      expect(data.data.evolution.learnings).toContain('Correction: No spam emails');
    });

    it('applies directive feedback and adds to goals', async () => {
      const res = await app.request(`/souls/${AGENT_ID}/feedback`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'directive', content: 'Focus on research tasks' }),
      });

      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.data.purpose.goals).toContain('Focus on research tasks');
    });

    it('applies personality_tweak feedback and adds to mutableTraits', async () => {
      const res = await app.request(`/souls/${AGENT_ID}/feedback`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'personality_tweak', content: 'Be more concise' }),
      });

      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.data.evolution.mutableTraits).toContain('Be more concise');
      expect(data.data.evolution.learnings).toContain('Personality: Be more concise');
    });

    it('trims learnings to 50 when over 50 entries', async () => {
      const soulWithManyLearnings = {
        ...mockSoul,
        evolution: {
          ...mockSoul.evolution,
          learnings: Array(51).fill('Old learning'),
          feedbackLog: [],
        },
      };
      mockSoulsRepo.getByAgentId.mockResolvedValue(soulWithManyLearnings);

      const res = await app.request(`/souls/${AGENT_ID}/feedback`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'praise', content: 'New praise' }),
      });

      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.data.evolution.learnings.length).toBeLessThanOrEqual(50);
    });

    it('trims feedbackLog to 100 when over 100 entries', async () => {
      const soulWithFullLog = {
        ...mockSoul,
        evolution: {
          ...mockSoul.evolution,
          learnings: [],
          feedbackLog: Array(101).fill({
            id: 'fb-x',
            type: 'praise',
            content: 'old',
            source: 'user',
            timestamp: new Date(),
            appliedToVersion: 1,
          }),
        },
      };
      mockSoulsRepo.getByAgentId.mockResolvedValue(soulWithFullLog);

      const res = await app.request(`/souls/${AGENT_ID}/feedback`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'praise', content: 'Another' }),
      });

      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.data.evolution.feedbackLog.length).toBeLessThanOrEqual(100);
    });

    it('returns 400 when type or content is missing', async () => {
      const res = await app.request(`/souls/${AGENT_ID}/feedback`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'praise' }), // missing content
      });

      expect(res.status).toBe(400);
    });

    it('returns 404 when soul not found', async () => {
      mockSoulsRepo.getByAgentId.mockResolvedValue(null);

      const res = await app.request(`/souls/${AGENT_ID}/feedback`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'praise', content: 'Good' }),
      });

      expect(res.status).toBe(404);
    });

    it('returns 500 on DB error', async () => {
      mockSoulsRepo.getByAgentId.mockRejectedValue(new Error('DB error'));

      const res = await app.request(`/souls/${AGENT_ID}/feedback`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'praise', content: 'Good' }),
      });

      expect(res.status).toBe(500);
    });
  });

  // ── Error handler (catch block) coverage for existing routes ──

  describe('Error handler coverage (500 on thrown DB errors)', () => {
    it('GET /:agentId/memories returns 500 on DB throw', async () => {
      mockSoulsRepo.getByAgentId.mockRejectedValue(new Error('DB down'));
      const res = await app.request(`/souls/${AGENT_ID}/memories`);
      expect(res.status).toBe(500);
    });

    it('GET /:agentId/tools returns 500 on DB throw', async () => {
      mockSoulsRepo.getByAgentId.mockRejectedValue(new Error('DB down'));
      const res = await app.request(`/souls/${AGENT_ID}/tools`);
      expect(res.status).toBe(500);
    });

    it('PUT /:agentId/tools returns 500 on DB throw', async () => {
      mockSoulsRepo.getByAgentId.mockRejectedValue(new Error('DB down'));
      const res = await app.request(`/souls/${AGENT_ID}/tools`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ allowed: [] }),
      });
      expect(res.status).toBe(500);
    });

    it('GET /:agentId/versions/:v returns 500 on DB throw', async () => {
      mockSoulsRepo.getByAgentId.mockRejectedValue(new Error('DB down'));
      const res = await app.request(`/souls/${AGENT_ID}/versions/1`);
      expect(res.status).toBe(500);
    });

    it('GET /:agentId/versions returns 500 on DB throw', async () => {
      mockSoulsRepo.getByAgentId.mockRejectedValue(new Error('DB down'));
      const res = await app.request(`/souls/${AGENT_ID}/versions`);
      expect(res.status).toBe(500);
    });

    it('GET / returns 500 on DB throw', async () => {
      mockSoulsRepo.list.mockRejectedValue(new Error('DB down'));
      const res = await app.request('/souls');
      expect(res.status).toBe(500);
    });
  });
});
