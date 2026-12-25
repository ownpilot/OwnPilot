/**
 * Tests for retention-service.ts.
 *
 * Tests the retention cleanup scheduling and worker registration.
 * The actual cleanup methods are mocked — we verify orchestration, not
 * that individual repo cleanup methods work (those have their own tests).
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockEnqueue = vi.fn();
const mockStartWorker = vi.fn().mockReturnValue(() => {});
const mockGetInstance = vi.fn().mockReturnValue({
  enqueue: mockEnqueue,
  startWorker: mockStartWorker,
});

vi.mock('./job-queue-service.js', () => ({
  JobQueueService: {
    getInstance: () => mockGetInstance(),
  },
}));

const mockCleanupOld = vi.fn().mockResolvedValue(0);
const mockCleanupOldHistory = vi.fn().mockResolvedValue(5);
const mockCleanupOldAuditLog = vi.fn().mockResolvedValue(2);
const mockCleanupOldWorkflowLogs = vi.fn().mockResolvedValue(3);
const mockCleanupHistory = vi.fn().mockResolvedValue(1);
const mockHeartbeatCleanup = vi.fn().mockResolvedValue(0);
const mockEmbeddingCleanup = vi.fn().mockResolvedValue(10);
const mockJobsCleanup = vi.fn().mockResolvedValue(0);
const mockJobsCleanupHistory = vi.fn().mockResolvedValue(0);
const mockCreateIfAbsent = vi.fn().mockResolvedValue(true);
const mockProviderMetricsPurge = vi.fn().mockResolvedValue(0);

vi.mock('../db/repositories/claws.js', () => ({
  getClawsRepository: () => ({
    cleanupOldHistory: mockCleanupOldHistory,
    cleanupOldAuditLog: mockCleanupOldAuditLog,
  }),
}));

vi.mock('../db/repositories/jobs.js', () => ({
  getJobsRepository: () => ({
    cleanupOld: mockJobsCleanup,
    cleanupHistory: mockJobsCleanupHistory,
    createIfAbsent: mockCreateIfAbsent,
  }),
}));

vi.mock('../db/repositories/workflows/index.js', () => ({
  createWorkflowsRepository: () => ({
    cleanupOldWorkflowLogs: mockCleanupOldWorkflowLogs,
  }),
}));

vi.mock('../db/repositories/triggers.js', () => ({
  createTriggersRepository: () => ({
    cleanupHistory: mockCleanupHistory,
  }),
}));

vi.mock('../db/repositories/heartbeats/log.js', () => ({
  getHeartbeatLogRepository: () => ({
    cleanupOld: mockHeartbeatCleanup,
  }),
}));

vi.mock('../db/repositories/embedding-cache.js', () => ({
  embeddingCacheRepo: {
    cleanupOld: mockEmbeddingCleanup,
  },
}));

vi.mock('../db/repositories/logs.js', () => ({
  createLogsRepository: () => ({
    cleanupOld: mockCleanupOld,
  }),
}));

vi.mock('../db/repositories/costs/provider-metrics.js', () => ({
  getProviderMetricsRepository: () => ({
    purgeOld: mockProviderMetricsPurge,
  }),
}));

vi.mock('./log.js', () => ({
  getLog: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  }),
}));

const { scheduleRetentionCleanup, registerRetentionCleanupWorker } =
  await import('./retention-service.js');

type CreatedJob = {
  id: string;
  name: string;
  queue: string;
  priority: number;
  payload: { scheduledUtc: string; hour: number };
  runAfter: Date;
};

const DAY = 86_400_000;

function createdJob(call = 0): CreatedJob {
  return mockCreateIfAbsent.mock.calls[call]![0] as CreatedJob;
}

/** Register the worker and return the job handler it was started with. */
function captureHandler(): (job: {
  name: string;
  payload: Record<string, unknown>;
}) => Promise<Record<string, unknown>> {
  registerRetentionCleanupWorker();
  return mockStartWorker.mock.calls.at(-1)![0];
}

describe('retention-service', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCreateIfAbsent.mockResolvedValue(true);
    vi.useRealTimers();
  });

  describe('scheduleRetentionCleanup', () => {
    it('enqueues a nightly_retention_cleanup job on the system queue', async () => {
      const jobName = await scheduleRetentionCleanup(2);

      expect(jobName).toBe('nightly_retention_cleanup');
      expect(mockCreateIfAbsent).toHaveBeenCalledTimes(1);
      const job = createdJob();
      expect(job.name).toBe('nightly_retention_cleanup');
      expect(job.queue).toBe('system');
      expect(job.payload).toMatchObject({ scheduledUtc: job.runAfter.toISOString(), hour: 2 });
    });

    it('targets the next occurrence of the UTC hour', async () => {
      await scheduleRetentionCleanup(3);

      const { runAfter } = createdJob();
      expect(runAfter.getUTCHours()).toBe(3);
      expect(runAfter.getTime()).toBeGreaterThan(Date.now());
      expect(runAfter.getTime()).toBeLessThanOrEqual(Date.now() + DAY);
    });

    it('uses one deterministic job id per slot so repeated boots do not stack jobs', async () => {
      vi.useFakeTimers({ now: new Date('2026-10-08T10:00:00.000Z') });
      await scheduleRetentionCleanup(2);
      vi.setSystemTime(new Date('2026-10-08T23:59:00.000Z'));
      await scheduleRetentionCleanup(2);

      expect(createdJob(0).id).toBe('nightly_retention_cleanup:2026-10-09T02:00:00.000Z');
      expect(createdJob(1).id).toBe(createdJob(0).id);
    });

    it('schedules today when booting before the hour', async () => {
      vi.useFakeTimers({ now: new Date('2026-10-08T01:30:00.000Z') });
      await scheduleRetentionCleanup(2);

      expect(createdJob().runAfter.toISOString()).toBe('2026-10-08T02:00:00.000Z');
    });

    it('never rejects when the insert fails (server.ts does not await it)', async () => {
      mockCreateIfAbsent.mockRejectedValueOnce(new Error('db down'));

      await expect(scheduleRetentionCleanup()).resolves.toBe('nightly_retention_cleanup');
    });
  });

  describe('registerRetentionCleanupWorker', () => {
    it('starts a worker and returns a stop function', () => {
      const stop = registerRetentionCleanupWorker();

      expect(mockStartWorker).toHaveBeenCalledTimes(1);
      const [, opts] = mockStartWorker.mock.calls[0]!;
      expect(opts).toMatchObject({ queue: 'system', concurrency: 1 });
      expect(typeof stop).toBe('function');
    });

    it('runs the cleanup and re-enqueues the next night (daily cadence)', async () => {
      vi.useFakeTimers({ now: new Date('2026-10-09T02:00:03.000Z') });
      const handler = captureHandler();

      const result = await handler({
        name: 'nightly_retention_cleanup',
        payload: { scheduledUtc: '2026-10-09T02:00:00.000Z', hour: 2 },
      });

      expect(mockEmbeddingCleanup).toHaveBeenCalledTimes(1);
      expect(mockCreateIfAbsent).toHaveBeenCalledTimes(1);
      expect(createdJob().id).toBe('nightly_retention_cleanup:2026-10-10T02:00:00.000Z');
      expect(result).toMatchObject({ nextRunAfter: '2026-10-10T02:00:00.000Z' });
    });

    it('chains to the next day even when the job starts before its own slot (clock skew)', async () => {
      vi.useFakeTimers({ now: new Date('2026-10-09T01:59:58.000Z') });
      const handler = captureHandler();

      await handler({
        name: 'nightly_retention_cleanup',
        payload: { scheduledUtc: '2026-10-09T02:00:00.000Z', hour: 2 },
      });

      expect(createdJob().runAfter.toISOString()).toBe('2026-10-10T02:00:00.000Z');
    });

    it('keeps a custom hour and defaults legacy payloads to 02:00', async () => {
      vi.useFakeTimers({ now: new Date('2026-10-09T05:00:01.000Z') });
      const handler = captureHandler();

      await handler({
        name: 'nightly_retention_cleanup',
        payload: { scheduledUtc: '2026-10-09T05:00:00.000Z', hour: 5 },
      });
      await handler({
        name: 'nightly_retention_cleanup',
        payload: { scheduledUtc: '2026-10-09T02:00:00.000Z' },
      });

      expect(createdJob(0).runAfter.toISOString()).toBe('2026-10-10T05:00:00.000Z');
      expect(createdJob(1).runAfter.toISOString()).toBe('2026-10-10T02:00:00.000Z');
    });

    it('does not start a chain for other jobs on the system queue', async () => {
      const handler = captureHandler();

      await handler({ name: 'something_else', payload: {} });

      expect(mockCreateIfAbsent).not.toHaveBeenCalled();
    });
  });
});
