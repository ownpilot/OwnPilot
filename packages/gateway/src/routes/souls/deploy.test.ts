import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Hono } from 'hono';
import { HeartbeatRunner } from '@ownpilot/core';

// ── Mocks ──

const mockSoulRepo = {
  create: vi.fn(async (data: Record<string, unknown>) => ({ id: 'soul-1', ...data })),
};
const mockAgentsRepo = { create: vi.fn(async () => ({ id: 'agent-1' })) };
const mockTriggerRepo = { create: vi.fn(async () => ({ id: 'trigger-1' })) };
const mockAdapter = { transaction: vi.fn(async (fn: () => Promise<unknown>) => fn()) };

vi.mock('../../db/repositories/souls.js', () => ({
  getSoulsRepository: vi.fn(() => mockSoulRepo),
}));
vi.mock('../../db/repositories/agents/index.js', () => ({
  agentsRepo: mockAgentsRepo,
}));
vi.mock('../../db/repositories/triggers.js', () => ({
  createTriggersRepository: vi.fn(() => mockTriggerRepo),
}));
vi.mock('../../db/adapters/index.js', () => ({
  getAdapterSync: vi.fn(() => mockAdapter),
  getAdapter: vi.fn(() => Promise.resolve(mockAdapter)),
}));
vi.mock('../../db/repositories/index.js', () => ({
  settingsRepo: { get: vi.fn(() => null) },
}));
vi.mock('../../services/log.js', () => ({
  getLog: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

const { soulDeployRoutes } = await import('./deploy.js');

function createApp() {
  const app = new Hono();
  app.route('/souls', soulDeployRoutes);
  return app;
}

// ── Tests ──

beforeEach(() => {
  vi.clearAllMocks();
  mockAdapter.transaction.mockImplementation(async (fn: () => Promise<unknown>) => fn());
});

describe('POST /souls/deploy', () => {
  it('fails the transaction when its heartbeat trigger cannot be created', async () => {
    let inTransaction = false;
    mockAdapter.transaction.mockImplementationOnce(async (fn: () => Promise<unknown>) => {
      inTransaction = true;
      try {
        return await fn();
      } finally {
        inTransaction = false;
      }
    });
    mockTriggerRepo.create.mockImplementationOnce(async () => {
      expect(inTransaction).toBe(true);
      throw new Error('Trigger storage unavailable');
    });
    const response = await createApp().request('/souls/deploy', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        identity: { name: 'Atomic profile' },
        purpose: { mission: 'Write a briefing.' },
        heartbeat: { enabled: true },
      }),
    });
    expect(response.status).toBe(500);
  });
  it('turns a new scheduled profile mission into a task the heartbeat engine can execute', async () => {
    const response = await createApp().request('/souls/deploy', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        identity: { name: 'Briefing' },
        purpose: {
          mission: 'Review pending tasks and write a daily briefing.',
          toolPreferences: ['list_tasks', 'create_note'],
        },
        heartbeat: { enabled: true, interval: '0 9 * * *', checklist: [] },
      }),
    });
    const { data } = await response.json();
    expect(response.status).toBe(201);
    expect(data.soul.heartbeat.checklist).toHaveLength(1);
    expect(data.soul.heartbeat.checklist[0]).toMatchObject({
      description: 'Review pending tasks and write a daily briefing.',
      schedule: 'every',
      tools: ['list_tasks', 'create_note'],
      priority: 'medium',
      stalenessHours: 0,
    });
    const engine = {
      processMessage: vi.fn().mockResolvedValue({
        content: 'Actual briefing output',
        tokenUsage: { input: 1, output: 1 },
        cost: 0,
      }),
    };
    type Dependencies = ConstructorParameters<typeof HeartbeatRunner>;
    const runner = new HeartbeatRunner(
      engine,
      {
        getByAgentId: async () => data.soul,
        updateHeartbeatChecklist: vi.fn().mockResolvedValue(undefined),
      } as unknown as Dependencies[1],
      {} as Dependencies[2],
      { create: vi.fn().mockResolvedValue(undefined) } as unknown as Dependencies[3],
      {
        checkBudget: async () => true,
        recordSpend: async () => {},
        getDailySpend: async () => 0,
      } as unknown as Dependencies[4]
    );
    const result = await runner.runHeartbeat(data.agentId, true);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.tasks).toHaveLength(1);
    expect(engine.processMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        agentId: data.agentId,
        message: expect.stringContaining('Review pending tasks and write a daily briefing.'),
      })
    );
  });

  it('rejects an enabled schedule without a mission or executable checklist before writing', async () => {
    const response = await createApp().request('/souls/deploy', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        identity: { name: 'Empty worker' },
        heartbeat: { enabled: true, interval: '0 9 * * *' },
      }),
    });
    expect(response.status).toBe(400);
    expect(mockAgentsRepo.create).not.toHaveBeenCalled();
    expect(mockSoulRepo.create).not.toHaveBeenCalled();
    expect(mockTriggerRepo.create).not.toHaveBeenCalled();
  });
  it('preserves an explicit executable checklist instead of replacing it with the mission', async () => {
    const task = {
      id: 'existing-task-id',
      name: 'Briefing',
      description: 'Review saved tasks.',
      schedule: 'daily',
      dailyAt: '09:30',
      tools: ['list_tasks'],
      prompt: 'Cite task identifiers.',
      outputTo: { type: 'note', category: 'Briefings' },
      priority: 2,
      stalenessHours: 24,
    };
    const response = await createApp().request('/souls/deploy', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        identity: { name: 'Explicit tasks' },
        purpose: { mission: 'Different mission label' },
        heartbeat: { enabled: true, checklist: [task] },
      }),
    });
    expect(response.status).toBe(201);
    expect((await response.json()).data.soul.heartbeat.checklist).toEqual([task]);
  });

  it.each([
    null,
    'task',
    [{}],
    [{ name: 'Conditional', description: 'Review tasks', schedule: 'condition' }],
  ])('rejects malformed checklist %j before writing', async (checklist) => {
    const response = await createApp().request('/souls/deploy', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        identity: { name: 'Invalid tasks' },
        heartbeat: { enabled: true, checklist },
      }),
    });
    expect(response.status).toBe(400);
    expect(mockAdapter.transaction).not.toHaveBeenCalled();
    expect(mockAgentsRepo.create).not.toHaveBeenCalled();
  });

  it('deploys a soul agent with minimal input', async () => {
    const app = createApp();
    const res = await app.request('/souls/deploy', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        identity: { name: 'TestBot' },
      }),
    });

    expect(res.status).toBe(201);
    const json = await res.json();
    expect(json.data.agentId).toBeTruthy();
    expect(json.data.soul).toBeTruthy();
    expect(mockAgentsRepo.create).toHaveBeenCalled();
    expect(mockSoulRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        identity: expect.objectContaining({ name: 'TestBot' }),
      })
    );
  });

  it('returns 400 for invalid autonomy.level', async () => {
    const app = createApp();
    const res = await app.request('/souls/deploy', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        identity: { name: 'Bot' },
        autonomy: { level: 10 },
      }),
    });

    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.error.message).toContain('autonomy.level');
  });

  it('returns 400 for non-integer autonomy.level', async () => {
    const app = createApp();
    const res = await app.request('/souls/deploy', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        identity: { name: 'Bot' },
        autonomy: { level: 2.5 },
      }),
    });

    expect(res.status).toBe(400);
  });

  it('creates heartbeat trigger when enabled', async () => {
    const app = createApp();
    const res = await app.request('/souls/deploy', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        identity: { name: 'HBBot' },
        purpose: { mission: 'Produce the configured briefing.' },
        heartbeat: { enabled: true, interval: '0 */6 * * *' },
      }),
    });

    expect(res.status).toBe(201);
    const json = await res.json();
    expect(json.data.triggerCreated).toBe(true);
    expect(mockTriggerRepo.create).toHaveBeenCalled();
  });

  it('returns 400 for invalid cron in heartbeat.interval', async () => {
    const app = createApp();
    const res = await app.request('/souls/deploy', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        identity: { name: 'Bot' },
        heartbeat: { enabled: true, interval: 'not a cron' },
      }),
    });

    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.error.message).toContain('cron');
  });

  // F490: `config: { expression }` was rejected by TriggersRepository (it keys
  // schedules on `cron`) and the engine only hands the handler `action.payload`.
  it('creates a cron-keyed run_heartbeat trigger whose payload carries the agentId', async () => {
    const app = createApp();
    const res = await app.request('/souls/deploy', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        identity: { name: 'HBBot' },
        purpose: { mission: 'Produce the configured briefing.' },
        heartbeat: { enabled: true, interval: '*/15 * * * *' },
      }),
    });

    expect(res.status).toBe(201);
    const { data } = await res.json();
    expect(mockTriggerRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'schedule',
        config: { cron: '*/15 * * * *' },
        // Top-level agentId is what deleteHeartbeatTriggersForAgent matches on.
        action: {
          type: 'run_heartbeat',
          agentId: data.agentId,
          payload: { agentId: data.agentId },
        },
        enabled: true,
      })
    );
  });

  // F491: the interval used to be validated after the agent + soul committed.
  it.each(['not a cron', '99 99 99 99 99'])(
    'rejects heartbeat.interval %j before creating the agent or soul',
    async (interval) => {
      const app = createApp();
      const res = await app.request('/souls/deploy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identity: { name: 'Bot' }, heartbeat: { enabled: true, interval } }),
      });

      expect(res.status).toBe(400);
      expect(mockAdapter.transaction).not.toHaveBeenCalled();
      expect(mockAgentsRepo.create).not.toHaveBeenCalled();
      expect(mockSoulRepo.create).not.toHaveBeenCalled();
      expect(mockTriggerRepo.create).not.toHaveBeenCalled();
    }
  );

  // F492: the soul stored "enabled every 6h" but no trigger was created.
  it('schedules the default interval when heartbeat is enabled without one', async () => {
    const app = createApp();
    const res = await app.request('/souls/deploy', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        identity: { name: 'Bot' },
        purpose: { mission: 'Produce the configured briefing.' },
        heartbeat: { enabled: true },
      }),
    });

    expect(res.status).toBe(201);
    expect((await res.json()).data.triggerCreated).toBe(true);
    expect(mockSoulRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        heartbeat: expect.objectContaining({ enabled: true, interval: '0 */6 * * *' }),
      })
    );
    expect(mockTriggerRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({ config: { cron: '0 */6 * * *' } })
    );
  });

  it('retries on duplicate name conflict', async () => {
    mockAdapter.transaction
      .mockRejectedValueOnce(
        new Error('duplicate key value violates unique constraint "agents_name_unique"')
      )
      .mockImplementationOnce(async (fn: () => Promise<unknown>) => fn());

    const app = createApp();
    const res = await app.request('/souls/deploy', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identity: { name: 'DupeBot' } }),
    });

    expect(res.status).toBe(201);
    expect(mockAdapter.transaction).toHaveBeenCalledTimes(2);
  });

  it('uses 6-char hex suffix on name collision retry', async () => {
    mockAdapter.transaction
      .mockRejectedValueOnce(
        new Error('duplicate key value violates unique constraint "agents_name_unique"')
      )
      .mockImplementationOnce(async (fn: () => Promise<unknown>) => fn());

    const app = createApp();
    const res = await app.request('/souls/deploy', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identity: { name: 'DupeBot' } }),
    });

    expect(res.status).toBe(201);
    const call = mockAgentsRepo.create.mock.calls[0] as [{ name: string }];
    const name = call[0].name;
    expect(name).toMatch(/^DupeBot \([0-9a-f]{6}\)$/);
  });

  it('returns 500 when transaction fails with non-name error', async () => {
    mockAdapter.transaction.mockRejectedValue(new Error('connection refused'));

    const app = createApp();
    const res = await app.request('/souls/deploy', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identity: { name: 'Bot' } }),
    });

    expect(res.status).toBe(500);
  });

  it('uses default provider/model when not specified', async () => {
    const app = createApp();
    await app.request('/souls/deploy', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identity: { name: 'Bot' } }),
    });

    expect(mockAgentsRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({ provider: 'default', model: 'default' })
    );
  });

  it('uses specified provider/model', async () => {
    const app = createApp();
    await app.request('/souls/deploy', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        identity: { name: 'Bot' },
        provider: 'anthropic',
        model: 'claude-3-5-sonnet',
      }),
    });

    expect(mockAgentsRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({ provider: 'anthropic', model: 'claude-3-5-sonnet' })
    );
  });
});
