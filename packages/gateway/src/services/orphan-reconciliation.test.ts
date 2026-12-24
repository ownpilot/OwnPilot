import { describe, it, expect, vi, beforeEach } from 'vitest';

// Mock log before importing the module
vi.mock('./log.js', () => ({
  getLog: vi.fn(() => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  })),
}));

// Dynamic repo mocks — set per-test via module caching
const mockClawsRepo = { getOrphanedSessions: vi.fn(), updateSessionStatus: vi.fn() };
const mockWorkflowsRepo = { getOrphanedRuns: vi.fn(), markRunFailed: vi.fn() };
const mockPlansRepo = {
  getOrphanedPlans: vi.fn(),
  markPlanFailed: vi.fn(),
  resetInterruptedSteps: vi.fn(),
};

vi.mock('../db/repositories/claws.js', () => ({
  getClawsRepository: vi.fn(() => mockClawsRepo),
}));

vi.mock('../db/repositories/workflows/index.js', () => ({
  createWorkflowsRepository: vi.fn(() => mockWorkflowsRepo),
}));

vi.mock('../db/repositories/plans.js', () => ({
  createPlansRepository: vi.fn(() => mockPlansRepo),
}));

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeOrphan(id: string, name = 'test-session'): { id: string; name: string } {
  return { id, name };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('reconcileOrphanedSessions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockClawsRepo.getOrphanedSessions.mockResolvedValue([]);
    mockClawsRepo.updateSessionStatus.mockResolvedValue(undefined);
    mockWorkflowsRepo.getOrphanedRuns.mockResolvedValue([]);
    mockWorkflowsRepo.markRunFailed.mockResolvedValue(undefined);
    mockPlansRepo.getOrphanedPlans.mockResolvedValue([]);
    mockPlansRepo.markPlanFailed.mockResolvedValue(undefined);
    mockPlansRepo.resetInterruptedSteps.mockResolvedValue(0);
  });

  it('returns empty results when no orphaned sessions exist', async () => {
    const { reconcileOrphanedSessions } = await import('./orphan-reconciliation.js');
    const results = await reconcileOrphanedSessions();

    expect(results).toHaveLength(2);
    for (const r of results) {
      expect(r.orphaned).toBe(0);
      expect(r.recovered).toBe(0);
      expect(r.errors).toHaveLength(0);
    }
  });

  it('does not stop claw sessions — ClawManager.start() resumes them', async () => {
    // A persisted 'running'/'waiting' claw session is the resume marker
    // (ClawManager.stop() keeps it on shutdown; getInterruptedSessions()
    // resumes it at boot). This sweep runs before ClawManager.start(), so
    // stopping idle sessions here killed interval/event claws on every restart.
    mockClawsRepo.getOrphanedSessions.mockResolvedValue([
      makeOrphan('claw-1', 'alpha'),
      makeOrphan('claw-2', 'beta'),
    ]);

    const { reconcileOrphanedSessions } = await import('./orphan-reconciliation.js');
    const results = await reconcileOrphanedSessions();

    expect(results.find((r) => r.system === 'claw')).toBeUndefined();
    expect(mockClawsRepo.getOrphanedSessions).not.toHaveBeenCalled();
    expect(mockClawsRepo.updateSessionStatus).not.toHaveBeenCalled();
  });

  it('recovers orphaned workflow runs', async () => {
    mockWorkflowsRepo.getOrphanedRuns.mockResolvedValue([makeOrphan('wf-1', 'nightly-report')]);
    mockWorkflowsRepo.markRunFailed.mockResolvedValue(undefined);

    const { reconcileOrphanedSessions } = await import('./orphan-reconciliation.js');
    const results = await reconcileOrphanedSessions();

    const wfResult = results.find((r) => r.system === 'workflow')!;
    expect(wfResult.orphaned).toBe(1);
    expect(wfResult.recovered).toBe(1);
    expect(mockWorkflowsRepo.markRunFailed).toHaveBeenCalledWith('wf-1', 'orphan_recovery');
  });

  it('recovers orphaned plan executions', async () => {
    mockPlansRepo.getOrphanedPlans.mockResolvedValue([makeOrphan('plan-1', 'weekly-scan')]);
    mockPlansRepo.markPlanFailed.mockResolvedValue(undefined);

    const { reconcileOrphanedSessions } = await import('./orphan-reconciliation.js');
    const results = await reconcileOrphanedSessions();

    const planResult = results.find((r) => r.system === 'plan')!;
    expect(planResult.orphaned).toBe(1);
    expect(planResult.recovered).toBe(1);
    expect(mockPlansRepo.markPlanFailed).toHaveBeenCalledWith('plan-1', 'orphan_recovery');
  });

  it('fails every running plan regardless of age — no plan run survives a restart (F1180)', async () => {
    // Plan runs live only in the PlanExecutor of the process that started them
    // and plans have no boot resume; an age threshold left a plan started
    // < 5 min before the restart 'running' with no run (pause/abort no-ops).
    mockPlansRepo.getOrphanedPlans.mockResolvedValue([makeOrphan('plan-young', 'fresh')]);

    const { reconcileOrphanedSessions } = await import('./orphan-reconciliation.js');
    const results = await reconcileOrphanedSessions();

    expect(mockPlansRepo.getOrphanedPlans).toHaveBeenCalledWith(0);
    expect(mockPlansRepo.markPlanFailed).toHaveBeenCalledWith('plan-young', 'orphan_recovery');
    expect(results.find((r) => r.system === 'plan')!.recovered).toBe(1);
    // Workflows keep the age threshold: younger runs are resumed by boot recovery.
    expect(mockWorkflowsRepo.getOrphanedRuns).toHaveBeenCalledWith(5 * 60 * 1000);
  });

  it('returns interrupted plan steps to pending so they are re-run (F1181)', async () => {
    mockPlansRepo.resetInterruptedSteps.mockResolvedValue(2);

    const { reconcileOrphanedSessions } = await import('./orphan-reconciliation.js');
    const results = await reconcileOrphanedSessions();

    expect(mockPlansRepo.resetInterruptedSteps).toHaveBeenCalledWith(
      'interrupted by gateway restart'
    );
    expect(results.find((r) => r.system === 'plan')!.errors).toHaveLength(0);
  });

  it('records a step-reset failure without losing the plan recovery', async () => {
    mockPlansRepo.getOrphanedPlans.mockResolvedValue([makeOrphan('plan-1')]);
    mockPlansRepo.resetInterruptedSteps.mockRejectedValue(new Error('steps locked'));

    const { reconcileOrphanedSessions } = await import('./orphan-reconciliation.js');
    const results = await reconcileOrphanedSessions();

    const planResult = results.find((r) => r.system === 'plan')!;
    expect(planResult.recovered).toBe(1);
    expect(planResult.errors).toHaveLength(1);
    expect(planResult.errors[0]).toContain('steps locked');
  });

  it('continues recovering other sessions when one fails', async () => {
    mockWorkflowsRepo.getOrphanedRuns.mockResolvedValue([makeOrphan('wf-1'), makeOrphan('wf-2')]);
    mockWorkflowsRepo.markRunFailed
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('DB write failed'));

    const { reconcileOrphanedSessions } = await import('./orphan-reconciliation.js');
    const results = await reconcileOrphanedSessions();

    const wfResult = results.find((r) => r.system === 'workflow')!;
    expect(wfResult.orphaned).toBe(2);
    expect(wfResult.recovered).toBe(1);
    expect(wfResult.errors).toHaveLength(1);
    expect(wfResult.errors[0]).toContain('wf-2');
    expect(wfResult.errors[0]).toContain('DB write failed');
  });

  it('handles repo.getOrphanedRuns throwing', async () => {
    mockWorkflowsRepo.getOrphanedRuns.mockRejectedValue(new Error('DB timeout'));

    const { reconcileOrphanedSessions } = await import('./orphan-reconciliation.js');
    const results = await reconcileOrphanedSessions();

    const wfResult = results.find((r) => r.system === 'workflow')!;
    expect(wfResult.errors).toHaveLength(1);
    expect(wfResult.errors[0]).toContain('DB timeout');
  });

  it('handles repo.getOrphanedPlans throwing', async () => {
    mockPlansRepo.getOrphanedPlans.mockRejectedValue(new Error('Table missing'));

    const { reconcileOrphanedSessions } = await import('./orphan-reconciliation.js');
    const results = await reconcileOrphanedSessions();

    const planResult = results.find((r) => r.system === 'plan')!;
    expect(planResult.errors).toHaveLength(1);
    expect(planResult.errors[0]).toContain('Table missing');
  });

  it('runs both reconciliations in parallel via Promise.allSettled', async () => {
    mockWorkflowsRepo.getOrphanedRuns.mockResolvedValue([makeOrphan('wf-1')]);
    mockPlansRepo.getOrphanedPlans.mockResolvedValue([makeOrphan('plan-1')]);

    const { reconcileOrphanedSessions } = await import('./orphan-reconciliation.js');
    const start = Date.now();
    const results = await reconcileOrphanedSessions();
    const elapsed = Date.now() - start;

    // Both ran
    expect(results.map((r) => r.system).sort()).toEqual(['plan', 'workflow']);
    // Each returned 1 recovered
    for (const r of results) {
      expect(r.orphaned).toBe(1);
      expect(r.recovered).toBe(1);
    }
    // Parallel execution should complete quickly (within 100ms with resolved mocks)
    expect(elapsed).toBeLessThan(500);
  });
});
