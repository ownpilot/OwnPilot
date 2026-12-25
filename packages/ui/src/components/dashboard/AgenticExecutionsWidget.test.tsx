// @vitest-environment happy-dom

/**
 * AgenticExecutionsWidget smoke test + list-row wire-shape regression (round 119, F1193).
 *
 * GET /agentic/executions rows carry `stepCount` but no `completedSteps`; the widget
 * rendered `{completedSteps}/{stepCount} steps` -> "/2 steps" on every row.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router';
import { cleanup, flushAsyncUpdates, hasText, render } from '../../test-harness';
import { AgenticExecutionsWidget } from './AgenticExecutionsWidget';

const mockList = vi.fn();
const mockStats = vi.fn();
const unsubscribe = vi.fn();
const subscribe = vi.fn(() => unsubscribe);

vi.mock('../../api/endpoints/agentic', async (importOriginal) => {
  const orig = await importOriginal<Record<string, unknown>>();
  return {
    ...orig,
    agenticApi: {
      ...(orig.agenticApi as Record<string, unknown>),
      list: (...a: unknown[]) => mockList(...a),
      stats: (...a: unknown[]) => mockStats(...a),
    },
  };
});
vi.mock('../../hooks/useWebSocket', () => ({
  useGateway: () => ({ subscribe }),
}));
vi.mock('../icons', async () => {
  const { createIconStubs } = await import('../../test-harness');
  return createIconStubs();
});

// Matches GET /agentic/executions (AgenticExecution in api/endpoints/agentic.ts).
const row = {
  id: 'exec-1',
  taskName: 'Summarize inbox',
  status: 'completed',
  summary: 'Completed 2/2 steps',
  provider: null,
  model: null,
  totalCostUsd: 0.002,
  totalDurationMs: 40,
  stepCount: 2,
  startedAt: '2026-10-09T08:00:00.000Z',
  completedAt: '2026-10-09T08:00:01.000Z',
};
const stats = {
  totalExecutions: 1,
  activeExecutions: 0,
  totalCostUsd: 0.002,
  successRate: 1,
  byExecutorKind: { direct_llm: 1 },
};

const mount = () =>
  render(
    <MemoryRouter>
      <AgenticExecutionsWidget />
    </MemoryRouter>
  );

describe('AgenticExecutionsWidget', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockList.mockResolvedValue({ executions: [row], total: 1, limit: 5, offset: 0 });
    mockStats.mockResolvedValue(stats);
  });
  afterEach(cleanup);

  it('renders the step count from the real list row shape (F1193)', async () => {
    const container = mount();
    await flushAsyncUpdates();

    expect(mockList).toHaveBeenCalledWith(5, 0);
    expect(hasText(container, 'Summarize inbox')).toBe(true);
    const counters = Array.from(container.querySelectorAll('span'))
      .map((s) => s.textContent?.trim() ?? '')
      .filter((t) => t.endsWith(' steps'));
    expect(counters).toEqual(['2 steps']);
  });

  it('survives a failing API', async () => {
    mockList.mockRejectedValue(new Error('down'));
    const container = mount();
    await flushAsyncUpdates();

    expect(hasText(container, 'Could not load')).toBe(true);
  });

  it('unsubscribes from agentic events on unmount', async () => {
    mount();
    await flushAsyncUpdates();
    cleanup();

    expect(unsubscribe).toHaveBeenCalledTimes(3);
  });
});
