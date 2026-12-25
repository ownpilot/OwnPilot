// @vitest-environment happy-dom

/**
 * CostsPage smoke test + daily-chart day-basis regression (round 89, F893).
 *
 * `breakdown.daily[].date` is a calendar day 'YYYY-MM-DD' (usage repo:
 * `DATE(timestamp AT TIME ZONE tz)::text`). Both daily charts labelled it with
 * `new Date(d.date).toLocaleDateString(...)` — UTC midnight, the previous local
 * evening west of UTC — so in New York today's spend was plotted as "Oct 7".
 *
 * recharts is stubbed; the stub records each chart's `data` prop so the test
 * can read the x-axis labels the page computed.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { cleanup, flushAsyncUpdates, hasText, render } from '../test-harness';
import { CostsPage } from './CostsPage';

const ORIGINAL_TZ = process.env.TZ;
const mockSummary = vi.fn();
const mockBreakdown = vi.fn();
const mockSetBudget = vi.fn();
const mockToastError = vi.fn();
const chartData: Array<Array<Record<string, unknown>>> = [];

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  costsApi: {
    getSummary: (...a: unknown[]) => mockSummary(...a),
    getBreakdown: (...a: unknown[]) => mockBreakdown(...a),
    setBudget: (...a: unknown[]) => mockSetBudget(...a),
  },
}));
vi.mock('../components/ToastProvider', () => ({
  useToast: () => ({ success: vi.fn(), error: mockToastError }),
}));
vi.mock('../hooks/useSkipHome', () => ({
  useSkipHome: () => ({ skipHome: false, onSkipHomeChange: vi.fn() }),
}));
vi.mock('../components/icons', async () => {
  const { createIconStubs } = await import('../test-harness');
  return createIconStubs();
});
vi.mock('recharts', async () => {
  const { createElement: h } = await import('react');
  const stub =
    () =>
    ({ children, data }: { children?: unknown; data?: Array<Record<string, unknown>> }) => {
      if (Array.isArray(data)) chartData.push(data);
      return h('div', null, children as never);
    };
  return new Proxy(
    {},
    {
      get: (_t, prop) => {
        if (typeof prop !== 'string') return undefined;
        if (prop === '__esModule') return true;
        // `then` must not be callable, or the namespace looks like a thenable.
        if (prop === 'then' || prop === 'default') return undefined;
        return stub();
      },
      has: () => true,
    }
  );
});

// Matches { summary: CostSummary; budget: BudgetStatus } in api/types/finance.ts.
const summaryResponse = {
  summary: {
    totalRequests: 3,
    successfulRequests: 3,
    failedRequests: 0,
    totalInputTokens: 100,
    totalOutputTokens: 50,
    totalCost: 0.12,
    totalCostFormatted: '$0.12',
    averageLatencyMs: 10,
    periodStart: '2026-10-01T00:00:00.000Z',
    periodEnd: '2026-10-08T12:00:00.000Z',
  },
  budget: {
    daily: { spent: 0, percentage: 0 },
    weekly: { spent: 0, percentage: 0 },
    monthly: { spent: 4, percentage: 40, limit: 10 },
    alerts: [],
    limitAction: 'warn',
  },
};
const day = {
  date: '2026-10-08',
  requests: 3,
  cost: 0.12,
  costFormatted: '$0.12',
  inputTokens: 100,
  outputTokens: 50,
};

let container: HTMLElement;

async function mountOverview(): Promise<void> {
  container = render(createElement(CostsPage));
  await flushAsyncUpdates();
  const overview = Array.from(container.querySelectorAll('button')).find(
    (b) => (b.textContent ?? '').trim() === 'Overview'
  );
  expect(overview, 'Overview tab').toBeTruthy();
  await act(async () => overview!.click());
}

beforeEach(() => {
  vi.clearAllMocks();
  chartData.length = 0;
  mockSummary.mockResolvedValue(summaryResponse);
  mockBreakdown.mockResolvedValue({ byProvider: [], daily: [day] });
});

afterEach(() => {
  cleanup();
  if (ORIGINAL_TZ === undefined) delete process.env.TZ;
  else process.env.TZ = ORIGINAL_TZ;
});

describe('CostsPage', () => {
  it('fetches summary + breakdown and renders the overview', async () => {
    await mountOverview();
    expect(mockSummary).toHaveBeenCalledWith('month');
    expect(mockBreakdown).toHaveBeenCalledWith('month');
    expect(hasText(container, '$0.12')).toBe(true);
    expect(hasText(container, 'Daily Cost Trend')).toBe(true);
  });

  it('renders no daily charts for an empty breakdown', async () => {
    mockBreakdown.mockResolvedValue({ byProvider: [], daily: [] });
    await mountOverview();
    expect(hasText(container, 'Daily Cost Trend')).toBe(false);
  });

  it('shows the saved limits, removes an emptied one and can stop at the limit', async () => {
    mockSetBudget.mockResolvedValue({ status: summaryResponse.budget });
    await mountOverview();
    const click = async (label: string) =>
      act(async () =>
        Array.from(container.querySelectorAll('button'))
          .find((b) => (b.textContent ?? '').trim().toLowerCase() === label)!
          .click()
      );
    const change = (id: string, value: string) => {
      const el = container.querySelector<HTMLInputElement | HTMLSelectElement>(id)!;
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')!.set!.call(el, value);
      const type = el.tagName === 'SELECT' ? 'change' : 'input';
      act(() => void el.dispatchEvent(new Event(type, { bubbles: true })));
    };
    await click('budget');
    expect(container.querySelector<HTMLInputElement>('#budget-monthly')!.value).toBe('10');

    change('#budget-daily', '-1');
    await click('save budget');
    expect(mockToastError).toHaveBeenCalled();
    expect(mockSetBudget).not.toHaveBeenCalled();

    change('#budget-daily', '2.5');
    change('#budget-monthly', '');
    change('#budget-action', 'block');
    await click('save budget');
    expect(mockSetBudget).toHaveBeenCalledWith({
      dailyLimit: 2.5,
      weeklyLimit: null,
      monthlyLimit: null,
      limitAction: 'block',
    });
  });

  it('survives a failing API', async () => {
    mockSummary.mockRejectedValue(new Error('boom'));
    await mountOverview();
    expect(hasText(container, 'Failed to load cost data')).toBe(true);
  });

  it.each(['America/New_York', 'Asia/Tokyo'])(
    'labels a daily row with its own day in %s (F893)',
    async (tz) => {
      process.env.TZ = tz;
      await mountOverview();
      const expected = new Date(2026, 9, 8).toLocaleDateString('en', {
        month: 'short',
        day: 'numeric',
      });
      // Both daily charts (cost trend + token volume) rendered.
      expect(chartData.length).toBeGreaterThanOrEqual(2);
      for (const data of chartData) expect(data[0]?.date).toBe(expected);
    }
  );
});
