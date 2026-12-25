/**
 * Retention Service
 *
 * Centralized database retention enforcement (gap 24.3).
 * Runs per-table cleanup methods on a configurable schedule.
 * A single nightly job reads retention_policies metadata and executes
 * each table's existing cleanup method.
 */

import { getErrorMessage } from '@ownpilot/core/services';
import { MS_PER_DAY } from '../config/defaults.js';
import { getLog } from './log.js';
import { getJobsRepository } from '../db/repositories/jobs.js';
import { getClawsRepository } from '../db/repositories/claws.js';
import { createWorkflowsRepository } from '../db/repositories/workflows/index.js';
import { createTriggersRepository } from '../db/repositories/triggers.js';
import { getHeartbeatLogRepository } from '../db/repositories/heartbeats/log.js';
import { embeddingCacheRepo } from '../db/repositories/embedding-cache.js';
import { createLogsRepository } from '../db/repositories/logs.js';
import { getProviderMetricsRepository } from '../db/repositories/costs/provider-metrics.js';
import { JobQueueService } from './job-queue-service.js';

const log = getLog('RetentionService');

interface RetentionResult {
  table: string;
  deleted: number;
  retentionDays: number;
}

/** Table name → cleanup method (using factory functions for user-scoped repos) */
const CLEANUP_METHODS: Record<string, () => Promise<number>> = {
  request_logs: () => createLogsRepository('default').cleanupOld(30),
  claw_history: () => getClawsRepository().cleanupOldHistory(90),
  claw_audit_log: () => getClawsRepository().cleanupOldAuditLog(30),
  workflow_logs: () => createWorkflowsRepository('default').cleanupOldWorkflowLogs(90),
  trigger_history: () => createTriggersRepository('default').cleanupHistory(30),
  heartbeat_log: () => getHeartbeatLogRepository().cleanupOld(30),
  embedding_cache: () => embeddingCacheRepo.cleanupOld(7),
  jobs: () => getJobsRepository().cleanupOld(30),
  job_history: () => getJobsRepository().cleanupHistory(90),
  provider_metrics: () => getProviderMetricsRepository().purgeOld(30),
};

/**
 * Run retention cleanup for all enabled tables.
 * Called by the nightly retention cleanup job.
 */
async function runRetentionCleanup(): Promise<RetentionResult[]> {
  const results: RetentionResult[] = [];

  for (const [table, cleanupFn] of Object.entries(CLEANUP_METHODS)) {
    try {
      const count = await cleanupFn();
      results.push({ table, deleted: count, retentionDays: getRetentionDays(table) });
      log.debug('Retention cleanup done', { table, deleted: count });
    } catch (err) {
      log.warn('Retention cleanup failed', { table, error: String(err) });
      results.push({ table, deleted: 0, retentionDays: getRetentionDays(table) });
    }
  }

  const total = results.reduce((sum, r) => sum + r.deleted, 0);
  log.info(`Retention cleanup complete. Total deleted: ${total}`, {
    byTable: results.map((r) => `${r.table}:${r.deleted}`).join(', '),
  });

  return results;
}

const RETENTION_JOB_NAME = 'nightly_retention_cleanup';
const RETENTION_QUEUE = 'system';
const DEFAULT_CLEANUP_HOUR_UTC = 2;

/** The first `hour`:00 UTC strictly after `after`. */
function nextCleanupSlot(hour: number, after: Date): Date {
  const slot = Date.UTC(
    after.getUTCFullYear(),
    after.getUTCMonth(),
    after.getUTCDate(),
    hour,
    0,
    0,
    0
  );
  return new Date(slot > after.getTime() ? slot : slot + MS_PER_DAY);
}

/**
 * Enqueue the cleanup for the first slot after `after`. The job id is derived
 * from the slot, so repeated boots, several gateway instances and the worker's
 * own re-enqueue all collapse into exactly one job per night.
 */
async function enqueueCleanupSlot(hour: number, after: Date): Promise<Date> {
  const runAfter = nextCleanupSlot(hour, after);
  const scheduledUtc = runAfter.toISOString();
  const created = await getJobsRepository().createIfAbsent({
    id: `${RETENTION_JOB_NAME}:${scheduledUtc}`,
    name: RETENTION_JOB_NAME,
    queue: RETENTION_QUEUE,
    priority: 100,
    payload: { scheduledUtc, hour },
    runAfter,
  });
  log.info(created ? 'Retention cleanup scheduled' : 'Retention cleanup already scheduled', {
    runAfter: scheduledUtc,
  });
  return runAfter;
}

/**
 * Schedule the nightly retention cleanup job (called once at boot). The worker
 * re-enqueues the next night after every run, so the cleanup keeps a daily
 * cadence on a long-running gateway. Never rejects: server.ts does not await it.
 *
 * @param hour UTC hour for cleanup (default 2 = 02:00 UTC)
 */
export async function scheduleRetentionCleanup(hour = DEFAULT_CLEANUP_HOUR_UTC): Promise<string> {
  try {
    await enqueueCleanupSlot(hour, new Date());
  } catch (err) {
    log.warn('Failed to schedule retention cleanup', { error: getErrorMessage(err) });
  }
  return RETENTION_JOB_NAME;
}

/**
 * Register the retention cleanup worker with JobQueueService.
 * Called once at server boot.
 */
export function registerRetentionCleanupWorker(): () => void {
  const queue = JobQueueService.getInstance();
  return queue.startWorker(
    async (job) => {
      log.info('Running nightly retention cleanup...');
      const results = await runRetentionCleanup();
      if (job.name !== RETENTION_JOB_NAME) return { cleaned: results };

      // Chain the next night. Start from the later of now and this job's own
      // slot: if app and DB clocks disagree and the job starts just before its
      // slot, "next slot after now" would be this same slot (id taken) and the
      // chain would silently end.
      const payload = (job.payload ?? {}) as { scheduledUtc?: unknown; hour?: unknown };
      const hour = typeof payload.hour === 'number' ? payload.hour : DEFAULT_CLEANUP_HOUR_UTC;
      const slot =
        typeof payload.scheduledUtc === 'string' ? Date.parse(payload.scheduledUtc) : Number.NaN;
      const after = new Date(Math.max(Date.now(), Number.isFinite(slot) ? slot : 0));
      const next = await enqueueCleanupSlot(hour, after);
      return { cleaned: results, nextRunAfter: next.toISOString() };
    },
    { queue: RETENTION_QUEUE, concurrency: 1, name: 'retention_cleanup_worker' }
  );
}

const RETENTION_DAYS: Record<string, number> = {
  request_logs: 30,
  audit_log: 90,
  claw_history: 90,
  claw_audit_log: 30,
  workflow_logs: 90,
  plan_history: 90,
  trigger_history: 30,
  heartbeat_log: 30,
  embedding_cache: 7,
  jobs: 30,
  job_history: 90,
  provider_metrics: 30,
};

function getRetentionDays(table: string): number {
  return RETENTION_DAYS[table] ?? 30;
}
