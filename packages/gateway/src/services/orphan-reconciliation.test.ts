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
vi.mock('../db/repositories/claws.js', () => ({
  getClawsRepository: vi.fn(() => mockClawsRepo),
}));

vi.mock('../db/repositories/workflows/index.js', () => ({
  createWorkflowsRepository: vi.fn(() => mockWorkflowsRepo),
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
  });

  it('returns empty results when no orphaned sessions exist', async () => {
    const { reconcileOrphanedSessions } = await import('./orphan-reconciliation.js');
    const results = await reconcileOrphanedSessions();

    expect(results).toHaveLength(1);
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

  it('names the system it looked at', async () => {
    mockWorkflowsRepo.getOrphanedRuns.mockResolvedValue([makeOrphan('wf-1')]);

    const { reconcileOrphanedSessions } = await import('./orphan-reconciliation.js');
    const results = await reconcileOrphanedSessions();

    expect(results.map((r) => r.system).sort()).toEqual(['workflow']);
    // Each returned 1 recovered
    for (const r of results) {
      expect(r.orphaned).toBe(1);
      expect(r.recovered).toBe(1);
    }
  });
});
