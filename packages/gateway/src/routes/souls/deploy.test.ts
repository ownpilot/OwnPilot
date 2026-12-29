import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { errorHandler } from '../../middleware/error-handler.js';

const h = vi.hoisted(() => ({
  agent: vi.fn(),
  soul: vi.fn(),
  claw: vi.fn(),
  trigger: vi.fn(),
  transaction: vi.fn(),
}));

vi.mock('../../db/repositories/souls.js', () => ({
  getSoulsRepository: () => ({ create: h.soul }),
}));
vi.mock('../../db/repositories/agents/index.js', () => ({ agentsRepo: { create: h.agent } }));
vi.mock('../../db/repositories/triggers.js', () => ({
  createTriggersRepository: () => ({ create: h.trigger }),
}));
vi.mock('../../db/repositories/settings/index.js', () => ({ settingsRepo: { get: () => null } }));
vi.mock('../../db/adapters/index.js', () => ({
  getAdapter: async () => ({ transaction: h.transaction }),
}));
vi.mock('@ownpilot/core/services/claw', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getClawService: () => ({ createClaw: h.claw }),
}));

const { soulDeployRoutes } = await import('./deploy.js');

const app = new Hono().route('/souls', soulDeployRoutes);
app.onError(errorHandler);
const deploy = async (body: object) => {
  const response = await app.request('/souls/deploy', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: response.status, ...(await response.json()) };
};
const briefing = {
  identity: { name: 'Briefing' },
  purpose: { mission: 'Write a daily briefing.', toolPreferences: ['list_tasks'] },
};

beforeEach(() => {
  vi.resetAllMocks();
  h.transaction.mockImplementation((run: () => Promise<unknown>) => run());
  h.soul.mockImplementation(async (soul: object) => ({ id: 'soul-1', ...soul }));
  h.claw.mockResolvedValue({ id: 'claw-1' });
});

describe('POST /souls/deploy', () => {
  it('makes a profile with an identity, and no claw without a schedule', async () => {
    const { status, data } = await deploy(briefing);
    expect(status).toBe(201);
    expect(data).toMatchObject({ clawId: null, provider: 'default', model: 'default' });
    expect(h.agent).toHaveBeenCalledWith(
      expect.objectContaining({ id: data.agentId, name: 'Briefing' })
    );
    expect(data.soul).toMatchObject({
      agentId: data.agentId,
      identity: { name: 'Briefing', emoji: '🤖', voice: { tone: 'neutral', language: 'en' } },
      autonomy: { level: 3, blockedActions: ['delete_data', 'execute_code'] },
      evolution: { version: 1, learnings: [] },
    });
    expect(h.claw).not.toHaveBeenCalled();
    expect(h.trigger).not.toHaveBeenCalled();
  });

  it('runs the mission of a schedule with a claw that has this identity', async () => {
    const { data } = await deploy({
      ...briefing,
      schedule: { cron: '0 9 * * *', dailyBudgetUsd: 5, monthlyBudgetUsd: 100 },
    });
    expect(data.clawId).toBe('claw-1');
    expect(h.claw).toHaveBeenCalledWith({
      userId: 'default',
      name: 'Briefing',
      mission: 'Write a daily briefing.',
      mode: 'single-shot',
      soulId: 'soul-1',
      allowedTools: [],
      limits: { dailyBudgetUsd: 5, monthlyBudgetUsd: 100 },
    });
    expect(h.trigger).toHaveBeenCalledWith({
      name: 'Briefing: 0 9 * * *',
      type: 'schedule',
      config: { cron: '0 9 * * *' },
      action: { type: 'tool', payload: { tool: 'start_claw', claw_id: 'claw-1' } },
      enabled: true,
    });
  });

  it.each([
    ['an expression that nobody can read', { ...briefing, schedule: { cron: 'not a cron' } }],
    ['no mission', { identity: { name: 'Empty' }, schedule: { cron: '0 9 * * *' } }],
    ['an unknown level', { ...briefing, autonomy: { level: 5 } }],
    ['no name', { identity: {} }],
  ])('refuses %s before it writes anything', async (_, body) => {
    expect((await deploy(body)).status).toBe(400);
    expect(h.transaction).not.toHaveBeenCalled();
  });

  it('takes another name when one is in use', async () => {
    h.agent.mockRejectedValueOnce(new Error('duplicate key value violates "agents_name_key"'));
    const { status, data } = await deploy(briefing);
    expect(status).toBe(201);
    expect(data.soul.identity.name).toMatch(/^Briefing \([0-9a-f]{6}\)$/);
  });

  it('fails as a whole when the claw or its trigger cannot be stored', async () => {
    let inside = false;
    h.transaction.mockImplementation(async (run: () => Promise<unknown>) => {
      inside = true;
      return run().finally(() => (inside = false));
    });
    h.trigger.mockImplementation(async () => {
      expect(inside).toBe(true);
      throw new Error('Trigger storage unavailable');
    });
    const { status, error } = await deploy({ ...briefing, schedule: { cron: '0 9 * * *' } });
    expect(status).toBe(500);
    expect(error.message).toContain('Trigger storage unavailable');
    expect(h.transaction).toHaveBeenCalledTimes(1);
  });
});
