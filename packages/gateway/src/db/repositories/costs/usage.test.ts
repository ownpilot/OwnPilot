/**
 * Usage Records Repository Tests
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createMockAdapter } from '../../../test-helpers.js';

const mockAdapter = createMockAdapter();

vi.mock('../../adapters/index.js', () => ({
  getAdapter: async () => mockAdapter,
  getAdapterSync: () => mockAdapter,
}));

import { UsageRepository } from './usage.js';

describe('UsageRepository.getSummary', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAdapter.queryOne.mockResolvedValue({
      total_records: '2',
      total_input: '20',
      total_output: '10',
      total_cost: '0.002',
    });
    mockAdapter.query
      .mockResolvedValueOnce([
        {
          provider: 'openai',
          requests: '2',
          input_tokens: '20',
          output_tokens: '10',
          cost: '0.002',
          avg_latency: '200.00',
        },
      ])
      .mockResolvedValueOnce([
        {
          model: 'gpt-4o',
          provider: 'openai',
          requests: '2',
          input_tokens: '20',
          output_tokens: '10',
          cost: '0.002',
          avg_latency: '200.00',
        },
      ])
      .mockResolvedValueOnce([
        {
          day: '2026-10-08',
          requests: '2',
          cost: '0.002',
          input_tokens: '20',
          output_tokens: '10',
        },
      ]);
  });

  it('groups days on the host local calendar day', async () => {
    // Regression: DATE(timestamp) used the DB session zone (UTC) while every
    // cost window starts at local midnight — early-morning usage in UTC+
    // zones landed in yesterday's bucket.
    await new UsageRepository().getSummary(new Date(0), new Date(), 'u1');

    const [daySql, dayParams] = mockAdapter.query.mock.calls[2]!;
    expect(daySql).toContain('DATE(timestamp AT TIME ZONE $4)');
    expect(dayParams).toEqual([
      expect.any(String),
      expect.any(String),
      'u1',
      Intl.DateTimeFormat().resolvedOptions().timeZone,
    ]);
  });

  it('returns the average latency per provider and model', async () => {
    // Regression: the summary had no latency, and the breakdown route divided
    // an existing average by the request count again.
    const summary = await new UsageRepository().getSummary(new Date(0), new Date());

    expect(mockAdapter.query.mock.calls[0]![0]).toContain('AVG(latency_ms)');
    expect(summary.byProvider.openai!.averageLatencyMs).toBe(200);
    expect(summary.byModel['gpt-4o']!.averageLatencyMs).toBe(200);
    expect(summary.byDay['2026-10-08']!.requests).toBe(2);
  });
});
