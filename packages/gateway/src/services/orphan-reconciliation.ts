/**
 * Orphan Session Reconciliation
 *
 * At boot, autonomous systems (Plan, Workflow) may have
 * sessions that were running when the parent process was killed (OOM, crash,
 * SIGKILL, deploy). These sessions are "orphaned" — the DB reflects a running
 * state but no actual process is executing them.
 *
 * Claw sessions are deliberately NOT reconciled here. A persisted
 * 'running' / 'waiting' claw session is the resume marker: ClawManager.stop()
 * keeps that state on shutdown and ClawManager.start() resumes every such
 * session via getInterruptedSessions(). Marking them 'stopped' first (this
 * sweep runs earlier in boot) killed every interval/event claw idle for more
 * than the threshold, and every claw after > 5 min of downtime.
 *
 * This module provides a single reconcileOrphanedSessions() call that scans
 * all relevant tables and marks orphans as aborted with a reason.
 * Called once at server boot, before any autonomous system starts.
 *
 * Also provides per-system reconciliation functions for use in health checks
 * and manual recovery.
 */

import { getLog } from './log.js';

const log = getLog('OrphanReconciliation');

// ============================================================================
// Constants
// ============================================================================

/**
 * Any workflow run that has been in 'running' state without completing
 * for longer than this threshold is considered orphaned (failed here); younger
 * runs are resumed by the boot workflow recovery in server.ts.
 * Plans do not use it: they have no resume (see reconcileOrphanedPlans).
 */
const ORPHAN_THRESHOLD_MS = 5 * 60 * 1000; // 5 minutes

// ============================================================================
// Types
// ============================================================================

interface ReconciliationResult {
  system: string;
  orphaned: number;
  recovered: number;
  errors: string[];
}

// ============================================================================
// Workflow Reconciliation
// ============================================================================

/**
 * Reconcile orphaned workflow executions.
 * Finds workflow_logs rows that are the latest entry for a workflow_run
 * with status='running' and duration_ms IS NULL where the started_at
 * is older than ORPHAN_THRESHOLD_MS.
 * Marks them as 'failed' with reason 'orphan_recovery'.
 */
async function reconcileOrphanedWorkflows(): Promise<ReconciliationResult> {
  const result: ReconciliationResult = {
    system: 'workflow',
    orphaned: 0,
    recovered: 0,
    errors: [],
  };

  try {
    const { createWorkflowsRepository } = await import('../db/repositories/workflows/index.js');
    const repo = createWorkflowsRepository();

    const orphaned = await repo.getOrphanedRuns(ORPHAN_THRESHOLD_MS);
    result.orphaned = orphaned.length;

    for (const run of orphaned) {
      try {
        await repo.markRunFailed(run.id, 'orphan_recovery');
        result.recovered++;
        log.warn(`[reconcile] Workflow orphan recovered: ${run.id} [${run.name}]`);
      } catch (err) {
        const msg = `Failed to reconcile workflow ${run.id}: ${err}`;
        log.error(msg);
        result.errors.push(msg);
      }
    }

    if (orphaned.length > 0) {
      log.warn(
        `[reconcile] Workflow: found ${orphaned.length} orphaned runs, recovered ${result.recovered}`
      );
    }
  } catch (err) {
    const msg = `Workflow reconciliation failed: ${err}`;
    log.error(msg);
    result.errors.push(msg);
  }

  return result;
}

// ============================================================================
// Plan Reconciliation
// ============================================================================

/**
 * Reconcile orphaned plan executions.
 * Marks EVERY plan with status='running' as 'failed' with reason
 * 'orphan_recovery', whatever its age: plan runs live only in the process
 * that started them (PlanExecutor's in-memory run map), plans have no boot
 * resume, and this sweep runs before anything in this process can start one.
 * An age threshold left a plan started < 5 min before the restart 'running'
 * with no run behind it — execute/resume refused, pause/abort no-ops.
 * Steps left 'running' (in any plan, e.g. one paused mid-step) go back to
 * 'pending' so a re-execute / resume runs the interrupted step again.
 */
async function reconcileOrphanedPlans(): Promise<ReconciliationResult> {
  const result: ReconciliationResult = {
    system: 'plan',
    orphaned: 0,
    recovered: 0,
    errors: [],
  };

  try {
    const { createPlansRepository } = await import('../db/repositories/plans.js');
    const repo = createPlansRepository();

    const orphaned = await repo.getOrphanedPlans(0);
    result.orphaned = orphaned.length;

    for (const plan of orphaned) {
      try {
        await repo.markPlanFailed(plan.id, 'orphan_recovery');
        result.recovered++;
        log.warn(`[reconcile] Plan orphan recovered: ${plan.id} [${plan.name}]`);
      } catch (err) {
        const msg = `Failed to reconcile plan ${plan.id}: ${err}`;
        log.error(msg);
        result.errors.push(msg);
      }
    }

    if (orphaned.length > 0) {
      log.warn(
        `[reconcile] Plan: found ${orphaned.length} orphaned executions, recovered ${result.recovered}`
      );
    }

    try {
      const resetSteps = await repo.resetInterruptedSteps('interrupted by gateway restart');
      if (resetSteps > 0) {
        log.warn(`[reconcile] Plan: reset ${resetSteps} interrupted step(s) to pending`);
      }
    } catch (err) {
      const msg = `Failed to reset interrupted plan steps: ${err}`;
      log.error(msg);
      result.errors.push(msg);
    }
  } catch (err) {
    const msg = `Plan reconciliation failed: ${err}`;
    log.error(msg);
    result.errors.push(msg);
  }

  return result;
}

// ============================================================================
// Master Reconciliation
// ============================================================================

/**
 * Reconcile ALL orphaned sessions across all autonomous systems.
 * Called at server boot, before any manager starts.
 *
 * Returns a summary of all reconciliation results.
 */
export async function reconcileOrphanedSessions(): Promise<ReconciliationResult[]> {
  log.info('[reconcile] Starting orphan session reconciliation...');

  const results = await Promise.allSettled([
    reconcileOrphanedWorkflows(),
    reconcileOrphanedPlans(),
  ]);

  const summaries = results.map((r) =>
    r.status === 'fulfilled'
      ? r.value
      : { system: 'unknown', orphaned: 0, recovered: 0, errors: [String(r.reason)] }
  );

  const totalOrphaned = summaries.reduce((sum, r) => sum + r.orphaned, 0);
  const totalRecovered = summaries.reduce((sum, r) => sum + r.recovered, 0);
  const totalErrors = summaries.reduce((sum, r) => sum + r.errors.length, 0);

  log.info(
    `[reconcile] Done. orphaned=${totalOrphaned} recovered=${totalRecovered} errors=${totalErrors}`
  );

  return summaries;
}
