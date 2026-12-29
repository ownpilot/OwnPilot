import { beforeEach, describe, expect, it, vi } from 'vitest';
import { buildProfileDeployment, deployProfile } from './profile-deployment';

const { deploy } = vi.hoisted(() => ({ deploy: vi.fn() }));
vi.mock('../../../api/endpoints/souls', () => ({ soulsApi: { deploy } }));
beforeEach(() => deploy.mockReset().mockResolvedValue({ agentId: 'profile-1' }));
const draft = { name: 'Review', mission: 'Review my saved notes.', schedule: '0 9 * * *' };

describe('Shared profile deployment', () => {
  it('preserves explicit model, tool, and installed-skill choices from an AI proposal', async () => {
    await deployProfile({ ...draft, provider: 'chosen-provider', model: 'chosen-model', tools: [], skills: ['installed-id'] });
    const input = deploy.mock.calls[0]![0];
    expect(input.provider).toBe('chosen-provider');
    expect(input.model).toBe('chosen-model');
    expect(input.autonomy.allowedActions).toEqual([]);
    expect(input.skillAccess.allowed).toEqual(['installed-id']);
    expect(input.schedule).toEqual({ cron: '0 9 * * *', dailyBudgetUsd: 5, monthlyBudgetUsd: 100 });
  });
  it('leaves model resolution to the gateway when there is no explicit override', () => {
    const input = buildProfileDeployment(draft);
    expect(input).not.toHaveProperty('provider');
    expect(input).not.toHaveProperty('model');
  });
  it('never silently enables an empty schedule', () => {
    expect(buildProfileDeployment({ ...draft, schedule: '' })).not.toHaveProperty('schedule');
    expect(() => buildProfileDeployment({ ...draft, schedule: '', scheduled: true })).toThrow(/cron expression/);
  });
  it('rejects incomplete work before calling the API', () => {
    expect(() => deployProfile({ ...draft, mission: '   ' })).toThrow(/mission/);
    expect(deploy).not.toHaveBeenCalled();
  });
});
