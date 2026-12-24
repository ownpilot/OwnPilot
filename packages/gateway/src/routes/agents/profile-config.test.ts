import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';

const state = vi.hoisted(() => ({
  agent: null as Record<string, unknown> | null,
  soul: null as Record<string, unknown> | null,
}));
const mocks = vi.hoisted(() => ({
  agent: { getById: vi.fn(), update: vi.fn(), lockForUpdate: vi.fn(), transaction: vi.fn() },
  soul: { getByAgentId: vi.fn(), update: vi.fn(), lockForUpdate: vi.fn() },
  apiKey: vi.fn(),
  evict: vi.fn(),
  sync: vi.fn(),
}));
vi.mock('../../db/repositories/agents/index.js', () => ({ agentsRepo: mocks.agent }));
vi.mock('../../db/repositories/index.js', () => ({
  agentsRepo: mocks.agent,
  settingsRepo: { get: vi.fn() },
}));
vi.mock('../../db/repositories/souls.js', () => ({ getSoulsRepository: () => mocks.soul }));
vi.mock('../../db/repositories/heartbeats/log.js', () => ({ getHeartbeatLogRepository: vi.fn() }));
vi.mock('../../db/repositories/triggers.js', () => ({ createTriggersRepository: vi.fn() }));
vi.mock('../souls/heartbeat-triggers.js', () => ({
  isValidHeartbeatCron: (cron: string) => cron === '0 9 * * *',
  syncHeartbeatTriggers: mocks.sync,
}));
vi.mock('../../services/tool/executor.js', () => ({ getSharedToolRegistry: vi.fn() }));
vi.mock('../../services/heartbeat/soul-service.js', () => ({ runAgentHeartbeat: vi.fn() }));
vi.mock('../../services/agent/cache.js', () => ({
  safeStringArray: (value: unknown) => (Array.isArray(value) ? value : []),
  resolveToolGroups: () => [],
  resolveRecordTools: () => ({ tools: [] }),
  buildAgentConfigResponse: (config: unknown) => config,
  evictAgentFromCache: mocks.evict,
  invalidateAgentCache: vi.fn(),
  generateAgentId: vi.fn(),
  agentCache: new Map(),
  getProviderApiKey: mocks.apiKey,
}));
vi.mock('../../services/agent/service.js', () => ({
  getOrCreateAgentInstance: vi.fn(),
  getAgent: vi.fn(),
  getOrCreateDefaultAgent: vi.fn(),
  getOrCreateChatAgent: vi.fn(),
  isDemoMode: vi.fn(),
  getWorkspaceContext: vi.fn(),
  getSessionInfo: vi.fn(),
  resetChatAgentContext: vi.fn(),
  clearAllChatAgentCaches: vi.fn(),
  getContextBreakdown: vi.fn(),
  compactContext: vi.fn(),
  getCliCorrelationId: vi.fn(),
}));
vi.mock('../../ws/server.js', () => ({ wsGateway: { broadcast: vi.fn() } }));
import { agentRoutes } from './index.js';
import { soulRoutes } from '../souls/index.js';

const initialSoul = {
  id: 'soul-1',
  agentId: 'profile-1',
  identity: {
    name: 'Original',
    emoji: 'P',
    role: 'Reviewer',
    personality: 'Precise',
    voice: { tone: 'neutral', language: 'en' },
    boundaries: [],
  },
  purpose: { mission: 'Review tasks', goals: [], expertise: [], toolPreferences: [] },
  autonomy: { level: 2 },
  heartbeat: {
    enabled: true,
    interval: '0 9 * * *',
    checklist: [{ id: 'task-1', name: 'Review', description: 'Review tasks' }],
  },
  provider: {
    providerId: 'old-provider',
    modelId: 'old-model',
    fallbackProviderId: 'backup',
    fallbackModelId: 'backup-model',
  },
  relationships: {},
  evolution: { coreTraits: ['precise'], evolutionMode: 'supervised' },
  bootSequence: {},
  createdAt: new Date('2026-10-26T12:00:00Z'),
  updatedAt: new Date('2026-10-26T12:00:00Z'),
};
beforeEach(() => {
  vi.resetAllMocks();
  mocks.apiKey.mockResolvedValue('test-key');
  state.agent = {
    id: 'profile-1',
    name: 'Original',
    provider: 'old-provider',
    model: 'old-model',
    config: { temperature: 0 },
    createdAt: new Date('2026-10-26T12:00:00Z'),
    updatedAt: new Date('2026-10-26T12:00:00Z'),
  };
  state.soul = structuredClone(initialSoul);
  mocks.agent.getById.mockImplementation(async () => state.agent);
  mocks.soul.getByAgentId.mockImplementation(async () => state.soul);
  mocks.agent.update.mockImplementation(async (_id, patch) => {
    state.agent = {
      ...state.agent,
      ...Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined)),
    };
    return state.agent;
  });
  mocks.soul.update.mockImplementation(async (soul) => {
    state.soul = soul;
  });
  mocks.agent.transaction.mockImplementation(async (fn) => {
    const snapshot = structuredClone(state);
    try {
      return await fn();
    } catch (error) {
      Object.assign(state, snapshot);
      throw error;
    }
  });
  mocks.sync.mockResolvedValue(0);
});
function request(path: string, method: string, body: unknown) {
  return new Hono()
    .route('/agents', agentRoutes)
    .route('/souls', soulRoutes)
    .request(path, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
}

describe('Shared profile configuration', () => {
  it('applies a chat-side rename to the scheduled identity without replacing its mission or task list', async () => {
    expect((await request('/agents/profile-1', 'PATCH', { name: 'Renamed' })).status).toBe(200);
    expect(state.soul).toMatchObject({
      identity: { name: 'Renamed', personality: 'Precise' },
      purpose: { mission: 'Review tasks' },
      heartbeat: { checklist: [{ id: 'task-1' }] },
    });
  });
  it('applies an explicit chat model change to the scheduled runtime and preserves fallbacks', async () => {
    expect(
      (
        await request('/agents/profile-1', 'PATCH', {
          provider: 'new-provider',
          model: 'new-model',
        })
      ).status
    ).toBe(200);
    expect(state.soul).toMatchObject({
      provider: {
        providerId: 'new-provider',
        modelId: 'new-model',
        fallbackProviderId: 'backup',
        fallbackModelId: 'backup-model',
      },
    });
  });
  it('applies a scheduled-side rename to the shared chat identity', async () => {
    expect(
      (await request('/souls/profile-1', 'PUT', { identity: { name: 'Renamed' } })).status
    ).toBe(200);
    expect(state.agent?.name).toBe('Renamed');
    expect(state.soul).toMatchObject({ identity: { name: 'Renamed', personality: 'Precise' } });
    expect(mocks.evict).toHaveBeenCalledWith('profile-1');
  });
  it('preserves the existing task checklist and interval on a partial pause', async () => {
    expect(
      (await request('/souls/profile-1', 'PUT', { heartbeat: { enabled: false } })).status
    ).toBe(200);
    expect(state.soul).toMatchObject({
      heartbeat: { enabled: false, interval: '0 9 * * *', checklist: [{ id: 'task-1' }] },
    });
  });
  it('rolls back both records and leaves the cache intact when schedule synchronization fails', async () => {
    mocks.sync.mockRejectedValue(new Error('Trigger storage unavailable'));
    expect(
      (
        await request('/souls/profile-1', 'PUT', {
          identity: { name: 'Renamed' },
          heartbeat: { enabled: false },
        })
      ).status
    ).toBe(500);
    expect(state.agent?.name).toBe('Original');
    expect(state.soul).toMatchObject({
      identity: { name: 'Original' },
      heartbeat: { enabled: true },
    });
    expect(mocks.evict).not.toHaveBeenCalled();
  });
  it('uses the new provider default instead of keeping another provider model', async () => {
    expect((await request('/agents/profile-1', 'PATCH', { provider: 'new-provider' })).status).toBe(
      200
    );
    expect(state.agent).toMatchObject({ provider: 'new-provider', model: 'default' });
    expect(state.soul).toMatchObject({
      provider: { providerId: 'new-provider', modelId: 'default' },
    });
  });
  it('applies a scheduled-side model choice to the shared chat configuration', async () => {
    expect(
      (
        await request('/souls/profile-1', 'PUT', {
          provider: { providerId: 'new-provider', modelId: 'new-model' },
        })
      ).status
    ).toBe(200);
    expect(state.agent).toMatchObject({ provider: 'new-provider', model: 'new-model' });
    expect(state.soul).toMatchObject({ provider: { fallbackProviderId: 'backup' } });
  });
  it('leaves legacy model differences alone when only response parameters are edited', async () => {
    state.soul = {
      ...state.soul,
      provider: { providerId: 'scheduled-provider', modelId: 'scheduled-model' },
    };
    expect((await request('/agents/profile-1', 'PATCH', { temperature: 0 })).status).toBe(200);
    expect(state.soul).toMatchObject({
      provider: { providerId: 'scheduled-provider', modelId: 'scheduled-model' },
    });
    expect(mocks.soul.update).not.toHaveBeenCalled();
  });
  it('does not create a chat record while updating a legacy scheduled profile', async () => {
    state.agent = null;
    expect(
      (await request('/souls/profile-1', 'PUT', { identity: { name: 'Legacy renamed' } })).status
    ).toBe(200);
    expect(state.agent).toBeNull();
    expect(mocks.agent.update).not.toHaveBeenCalled();
  });
  it('rejects an invalid partial interval while the existing schedule is enabled', async () => {
    expect(
      (await request('/souls/profile-1', 'PUT', { heartbeat: { interval: 'invalid' } })).status
    ).toBe(400);
    expect(mocks.soul.update).not.toHaveBeenCalled();
    expect(mocks.sync).not.toHaveBeenCalled();
  });
  it('rejects a blank shared name without changing either record', async () => {
    expect((await request('/souls/profile-1', 'PUT', { identity: { name: '   ' } })).status).toBe(
      400
    );
    expect(mocks.soul.update).not.toHaveBeenCalled();
    expect(mocks.agent.update).not.toHaveBeenCalled();
  });
  it('rolls back a chat edit when its scheduled mirror cannot be written', async () => {
    mocks.soul.update.mockRejectedValue(new Error('Profile storage unavailable'));
    expect((await request('/agents/profile-1', 'PATCH', { name: 'Renamed' })).status).toBe(500);
    expect(state.agent?.name).toBe('Original');
    expect(mocks.evict).not.toHaveBeenCalled();
  });

  it('clears explicitly removed fallback choices without resetting the primary selection', async () => {
    expect(
      (
        await request('/souls/profile-1', 'PUT', {
          provider: {
            providerId: 'old-provider',
            modelId: 'old-model',
            fallbackProviderId: null,
            fallbackModelId: null,
          },
        })
      ).status
    ).toBe(200);
    expect(state.soul?.provider).toEqual({ providerId: 'old-provider', modelId: 'old-model' });
    expect(state.agent).toMatchObject({ provider: 'old-provider', model: 'old-model' });
  });
  it('does not treat unchanged form model fields as a new selection', async () => {
    state.soul = {
      ...state.soul,
      provider: { providerId: 'scheduled-provider', modelId: 'scheduled-model' },
    };
    expect(
      (
        await request('/agents/profile-1', 'PATCH', {
          name: 'Original',
          provider: 'old-provider',
          model: 'old-model',
          temperature: 0,
        })
      ).status
    ).toBe(200);
    expect(state.soul).toMatchObject({
      provider: { providerId: 'scheduled-provider', modelId: 'scheduled-model' },
    });
    expect(mocks.soul.update).not.toHaveBeenCalled();
  });
  it('does not overwrite a legacy chat model when a full scheduled form only changes identity', async () => {
    state.agent = { ...state.agent, provider: 'chat-provider', model: 'chat-model' };
    expect(
      (
        await request('/souls/profile-1', 'PUT', {
          ...initialSoul,
          identity: { ...initialSoul.identity, name: 'Renamed' },
        })
      ).status
    ).toBe(200);
    expect(state.agent).toMatchObject({
      name: 'Renamed',
      provider: 'chat-provider',
      model: 'chat-model',
    });
  });
  it('rejects an unconfigured provider from the single scheduled update before either record changes', async () => {
    mocks.apiKey.mockResolvedValue(undefined);
    const response = await request('/souls/profile-1', 'PUT', {
      provider: { providerId: 'unconfigured', modelId: 'model' },
    });
    expect(response.status).toBe(400);
    expect((await response.json()).error.message).toContain('API key not configured');
    expect(mocks.agent.update).not.toHaveBeenCalled();
    expect(mocks.soul.update).not.toHaveBeenCalled();
    expect(mocks.evict).not.toHaveBeenCalled();
  });
});
