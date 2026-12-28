/**
 * Claw Management Tools Tests
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mockGetClawService, mockGetClawManager } = vi.hoisted(() => ({
  mockGetClawService: vi.fn(),
  mockGetClawManager: vi.fn(),
}));

vi.mock('../../services/claw/service.js', () => ({
  getClawService: mockGetClawService,
}));

vi.mock('@ownpilot/core/services/claw', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@ownpilot/core/services/claw')>()),
  getClawService: mockGetClawService,
}));

vi.mock('../../services/claw/manager.js', () => ({
  getClawManager: mockGetClawManager,
}));

const { executeClawManagementTool } = await import('./management-tools.js');

const weakClaw = {
  id: 'claw-1',
  userId: 'default',
  name: 'Weak',
  mission: 'm',
  mode: 'event',
  eventFilters: [],
  missionContract: {
    successCriteria: [],
    deliverables: [],
    constraints: [],
    escalationRules: [],
    evidenceRequired: false,
    minConfidence: 0.4,
  },
  autonomyPolicy: {
    allowSelfModify: true,
    allowSubclaws: true,
    requireEvidence: false,
    destructiveActionPolicy: 'allow',
    filesystemScopes: [],
  },
  allowedTools: [],
  limits: {},
  autoStart: false,
  depth: 0,
  sandbox: 'auto',
  createdBy: 'user',
};

describe('claw management tools', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetClawManager.mockReturnValue({ updateClawConfig: vi.fn() });
  });

  it('hands the limits over under the names that the claw uses', async () => {
    const updateClaw = vi.fn().mockResolvedValue(weakClaw);
    const createClaw = vi.fn().mockResolvedValue(weakClaw);
    mockGetClawService.mockReturnValue({ updateClaw, createClaw });
    const limits = { daily_budget_usd: 2, max_turns_per_cycle: 5, made_up: 1 };

    await executeClawManagementTool('update_claw', { claw_id: 'claw-1', limits });
    await executeClawManagementTool('create_claw', { name: 'a', mission: 'b', limits });

    const expected = { dailyBudgetUsd: 2, maxTurnsPerCycle: 5 };
    expect(updateClaw.mock.calls[0]![2]).toEqual({ limits: expected });
    expect(createClaw.mock.calls[0]![0].limits).toEqual(expected);
  });

  describe('start_claw', () => {
    const start = (service: object) => {
      mockGetClawService.mockReturnValue({ getSession: () => null, ...service });
      return executeClawManagementTool('start_claw', { claw_id: 'claw-1' });
    };

    it('is no failure while the claw still runs, as when a schedule comes early', async () => {
      const startClaw = vi.fn();
      const result = await start({ startClaw, getSession: () => ({ state: 'running' }) });
      expect(result).toMatchObject({ success: true, result: { state: 'running' } });
      expect(startClaw).not.toHaveBeenCalled();
    });

    it('reports a single run that failed', async () => {
      const session = { config: { mode: 'single-shot' }, state: 'completed', lastCycleError: 'no' };
      expect(await start({ startClaw: async () => session })).toEqual({
        success: false,
        error: 'no',
      });
      expect(
        await start({ startClaw: async () => ({ ...session, lastCycleError: null }) })
      ).toMatchObject({ success: true });
    });
  });

  describe('get_claw_doctor / apply_claw_fixes', () => {
    // Regression: both tools called fetch('/api/v1/claws/...') — a relative URL
    // Node's fetch rejects ("Failed to parse URL"), so they failed on every
    // call. They now run the claw route handlers in-process.
    beforeEach(() => {
      mockGetClawService.mockReturnValue({
        getClaw: vi.fn(async (id: string) => (id === 'claw-1' ? weakClaw : null)),
        getSession: vi.fn().mockReturnValue(null),
        updateClaw: vi.fn(async (_id: string, _u: string, patch: object) => ({
          ...weakClaw,
          ...patch,
        })),
      });
    });

    it('returns the doctor report', async () => {
      const result = await executeClawManagementTool('get_claw_doctor', { claw_id: 'claw-1' });

      expect(result.success).toBe(true);
      expect(result.result).toEqual(
        expect.objectContaining({ health: expect.anything(), patch: expect.anything() })
      );
    });

    it('applies the safe fixes', async () => {
      const result = await executeClawManagementTool('apply_claw_fixes', { claw_id: 'claw-1' });

      expect(result.success).toBe(true);
      expect((result.result as { applied: string[] }).applied).toContain('autonomy_policy');
    });

    it('surfaces the route error for an unknown claw', async () => {
      const result = await executeClawManagementTool('get_claw_doctor', { claw_id: 'missing' });

      expect(result.success).toBe(false);
      expect(result.error).toContain('Claw not found');
    });
  });

  describe('create_claw', () => {
    it('reports an auto-start failure instead of claiming the claw started', async () => {
      // Regression: the startClaw() error was swallowed and the message still
      // said "created and started".
      mockGetClawService.mockReturnValue({
        createClaw: vi.fn(async (d: { name: string }) => ({
          id: 'claw-9',
          name: d.name,
          mode: 'continuous',
          sandbox: 'auto',
          workspaceId: null,
        })),
        startClaw: vi.fn().mockRejectedValue(new Error('Maximum concurrent claws (50) reached.')),
      });

      const result = await executeClawManagementTool('create_claw', {
        name: 'n',
        mission: 'm',
        mode: 'continuous',
        auto_start: true,
      });

      expect(result.success).toBe(true);
      expect((result.result as { message: string }).message).toBe(
        'Claw "n" created (claw-9) but failed to start: Maximum concurrent claws (50) reached.'
      );
    });
  });
});
