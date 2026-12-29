import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';

const h = vi.hoisted(() => ({
  profiles: vi.fn(),
  claws: vi.fn(),
  clawSessions: vi.fn(),
  codeSessions: vi.fn(),
}));
vi.mock('../../db/repositories/souls.js', () => ({
  getSoulsRepository: () => ({ count: h.profiles }),
}));
vi.mock('../../services/claw/service.js', () => ({
  getClawService: () => ({ listClaws: h.claws, listSessions: h.clawSessions }),
}));
vi.mock('../../services/coding-agent/service.js', () => ({
  getCodingAgentService: () => ({ listSessions: h.codeSessions }),
}));

const { agentCommandCenterRoutes } = await import('./command-center.js');
const app = new Hono().route('/acc', agentCommandCenterRoutes);
const overview = async () => (await (await app.request('/acc/overview')).json()).data;

beforeEach(() => {
  vi.resetAllMocks();
  h.profiles.mockResolvedValue(2);
  h.claws.mockResolvedValue([]);
  h.clawSessions.mockReturnValue([]);
  h.codeSessions.mockReturnValue([]);
});

describe('GET /overview', () => {
  it('counts what runs in both runtimes, and the profiles apart from it', async () => {
    h.claws.mockResolvedValue([{ id: 'claw-1', mode: 'single-shot' }]);
    h.clawSessions.mockReturnValue([
      { config: { id: 'claw-1' }, state: 'running', totalCostUsd: 0.5, cyclesCompleted: 3 },
    ]);
    h.codeSessions.mockReturnValue([
      { id: 'code-1', state: 'running', provider: 'codex' },
      { id: 'code-2', state: 'completed', provider: 'claude-code' },
    ]);
    const data = await overview();
    expect(data.errors).toEqual([]);
    expect(data.claw.stats).toMatchObject({ total: 1, running: 1, totalCost: 0.5 });
    expect(data.coding.stats).toMatchObject({ byState: { running: 1, completed: 1 } });
    expect(data.totalCost).toBe(0.5);
    expect(data.summary).toEqual({ totalProfiles: 2, runningRuntimes: 2 });
  });

  it('shows the other sources when one cannot be read', async () => {
    h.codeSessions.mockImplementation(() => {
      throw new Error('runtime unavailable');
    });
    h.profiles.mockRejectedValue(new Error('db down'));
    const data = await overview();
    expect(data.coding).toMatchObject({ stats: null, health: { status: 'unknown' } });
    expect(data.claw.stats).toMatchObject({ total: 0, running: 0 });
    expect(data.summary).toEqual({ totalProfiles: null, runningRuntimes: null });
    expect(data.errors).toEqual(
      expect.arrayContaining(['Profiles unavailable', 'Code runtime unavailable'])
    );
  });
});
