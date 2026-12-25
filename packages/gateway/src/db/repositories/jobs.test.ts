/**
 * JobsRepository Tests
 *
 * SQL-shape tests against a mocked adapter for the retention / listing /
 * idempotent-insert paths. (Behaviour against real Postgres was verified in
 * audit round 40: .temp_files/verify_F40{0,2,3}_*.ts.)
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { DatabaseAdapter } from '../adapters/types.js';

const mockAdapter: {
  [K in keyof DatabaseAdapter]: ReturnType<typeof vi.fn>;
} = {
  type: 'postgres' as unknown as ReturnType<typeof vi.fn>,
  isConnected: vi.fn().mockReturnValue(true),
  query: vi.fn().mockResolvedValue([]),
  queryOne: vi.fn().mockResolvedValue(null),
  execute: vi.fn().mockResolvedValue({ changes: 0 }),
  exec: vi.fn().mockResolvedValue(undefined),
  transaction: vi.fn().mockImplementation((fn: () => Promise<unknown>) => fn()),
  now: vi.fn().mockReturnValue('NOW()'),
  date: vi.fn(),
  dateSubtract: vi.fn(),
  placeholder: vi.fn().mockImplementation((i: number) => `$${i}`),
  boolean: vi.fn().mockImplementation((v: boolean) => v),
  parseBoolean: vi.fn().mockImplementation((v: unknown) => Boolean(v)),
  close: vi.fn().mockResolvedValue(undefined),
};

vi.mock('../adapters/index.js', () => ({
  getAdapter: vi.fn().mockResolvedValue(mockAdapter),
  getAdapterSync: vi.fn().mockReturnValue(mockAdapter),
}));

const { getJobsRepository } = await import('./jobs.js');

/** Highest $n placeholder referenced by a SQL string. */
function maxPlaceholder(sql: string): number {
  return Math.max(0, ...Array.from(sql.matchAll(/\$(\d+)/g), (m) => Number(m[1])));
}

describe('JobsRepository', () => {
  const repo = getJobsRepository();

  beforeEach(() => {
    vi.clearAllMocks();
    mockAdapter.query.mockResolvedValue([]);
    mockAdapter.execute.mockResolvedValue({ changes: 0 });
  });

  describe('listByStatus', () => {
    it('puts LIMIT after ORDER BY (not inside the WHERE clause) with a queue filter', async () => {
      await repo.listByStatus('available', 'system', 5);

      const [sql, params] = mockAdapter.query.mock.calls[0]!;
      expect(sql).not.toMatch(/AND\s+LIMIT/);
      expect(sql).toMatch(
        /WHERE status = \$1 AND queue = \$2 ORDER BY created_at DESC LIMIT \$3\s*$/
      );
      expect(params).toEqual(['available', 'system', 5]);
      expect(maxPlaceholder(sql as string)).toBe((params as unknown[]).length);
    });

    it('binds the limit as $2 without a queue filter', async () => {
      await repo.listByStatus('failed');

      const [sql, params] = mockAdapter.query.mock.calls[0]!;
      expect(sql).toMatch(/WHERE status = \$1 ORDER BY created_at DESC LIMIT \$2\s*$/);
      expect(params).toEqual(['failed', 100]);
    });
  });

  describe('cleanupOld', () => {
    it('also purges cancelled jobs and active jobs abandoned by a dead worker', async () => {
      mockAdapter.execute.mockResolvedValue({ changes: 4 });

      const deleted = await repo.cleanupOld(30);

      const [sql, params] = mockAdapter.execute.mock.calls[0]!;
      expect(deleted).toBe(4);
      expect(sql).toContain(`status IN ('completed', 'failed', 'cancelled')`);
      // Abandoned 'active' rows are never reclaimed by claimJob — only retention removes them,
      // with a one-day floor so a tiny window can't delete in-flight jobs.
      expect(sql).toMatch(
        /status = 'active' AND updated_at < NOW\(\) - INTERVAL '1 day' \* GREATEST\(\$1, 1\)/
      );
      expect(sql).not.toMatch(/'available'/);
      expect(params).toEqual([30]);
    });
  });

  describe('createIfAbsent', () => {
    it('inserts with ON CONFLICT (id) DO NOTHING and reports whether a row was inserted', async () => {
      mockAdapter.execute
        .mockResolvedValueOnce({ changes: 1 })
        .mockResolvedValueOnce({ changes: 0 });
      const runAfter = new Date('2026-10-09T02:00:00.000Z');
      const input = {
        id: 'nightly_retention_cleanup:2026-10-09T02:00:00.000Z',
        name: 'nightly_retention_cleanup',
        queue: 'system',
        priority: 100,
        payload: { hour: 2 },
        runAfter,
      };

      await expect(repo.createIfAbsent(input)).resolves.toBe(true);
      await expect(repo.createIfAbsent(input)).resolves.toBe(false);

      const [sql, params] = mockAdapter.execute.mock.calls[0]!;
      expect(sql).toMatch(/ON CONFLICT \(id\) DO NOTHING/);
      expect((params as unknown[]).slice(0, 7)).toEqual([
        input.id,
        'nightly_retention_cleanup',
        'system',
        100,
        JSON.stringify({ hour: 2 }),
        3,
        runAfter.toISOString(),
      ]);
    });
  });
});
