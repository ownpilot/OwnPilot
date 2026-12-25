// @vitest-environment happy-dom

/**
 * DataBrowserPage smoke test + date-cell day-basis regression (round 89, F891).
 *
 * Date columns rendered `new Date(value).toLocaleDateString()`. A bare
 * 'YYYY-MM-DD' (task dueDate, expense date) parses as UTC midnight — the
 * previous local evening west of UTC — so a task due 2026-10-06 showed as the
 * 5th in America/New_York. Fixed by rendering day strings via parseLocalDay().
 *
 * TZ: runtime `process.env.TZ` mutation is honoured (launch-time TZ is not on
 * Windows). Assertions are locale-free (formatter-relative).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { MemoryRouter } from 'react-router';
import { cleanup, flushAsyncUpdates, hasText, render } from '../test-harness';
import { DataBrowserPage } from './DataBrowserPage';

const ORIGINAL_TZ = process.env.TZ;
const mockGet = vi.fn();

vi.mock('../api/client', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  apiClient: {
    get: (...a: unknown[]) => mockGet(...a),
    post: vi.fn(),
    put: vi.fn(),
    delete: vi.fn(),
  },
}));
vi.mock('../components/ConfirmDialog', () => ({ useDialog: () => ({ confirm: vi.fn() }) }));
vi.mock('../components/ToastProvider', () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn() }),
}));
vi.mock('../hooks', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useSkipHome: () => ({ skipHome: false, onSkipHomeChange: vi.fn() }),
}));

let container: HTMLElement;

async function mount(): Promise<void> {
  container = render(
    createElement(
      MemoryRouter,
      { initialEntries: ['/data?tab=browser'] },
      createElement(DataBrowserPage)
    )
  );
  await flushAsyncUpdates();
}

/** Text of column `i` in the row whose text includes `title`. */
function cell(title: string, i: number): string | null {
  const row = Array.from(container.querySelectorAll('tbody tr')).find((tr) =>
    (tr.textContent ?? '').includes(title)
  );
  return row?.querySelectorAll('td')[i]?.textContent ?? null;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(Date.parse('2026-10-06T15:00:00.000Z'));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  if (ORIGINAL_TZ === undefined) delete process.env.TZ;
  else process.env.TZ = ORIGINAL_TZ;
});

describe('DataBrowserPage', () => {
  it('fetches the tasks endpoint and renders its rows', async () => {
    mockGet.mockResolvedValue([
      { id: 't1', title: 'Write report', status: 'pending', priority: 'high', dueDate: null },
    ]);
    await mount();
    expect(mockGet).toHaveBeenCalledWith('/tasks', expect.anything());
    expect(hasText(container, 'Write report')).toBe(true);
    expect(cell('Write report', 3)).toBe('-');
  });

  it('renders the empty state', async () => {
    mockGet.mockResolvedValue([]);
    await mount();
    expect(hasText(container, 'No tasks yet')).toBe(true);
  });

  it('survives a failing API', async () => {
    mockGet.mockRejectedValue(new Error('boom'));
    await mount();
    expect(hasText(container, 'No tasks yet')).toBe(true);
  });

  it.each(['America/New_York', 'Asia/Tokyo'])(
    'renders a date-only due date as the stored day in %s (F891)',
    async (tz) => {
      process.env.TZ = tz;
      mockGet.mockResolvedValue([
        {
          id: 't1',
          title: 'date only',
          status: 'pending',
          priority: 'normal',
          dueDate: '2026-10-06',
        },
        {
          id: 't2',
          title: 'timed',
          status: 'pending',
          priority: 'normal',
          dueDate: '2026-10-07T14:00:00',
        },
      ]);
      await mount();
      expect(cell('date only', 3)).toBe(new Date(2026, 9, 6).toLocaleDateString());
      // A local wall-clock value keeps its date + time rendering.
      const t = new Date(2026, 9, 7, 14, 0);
      expect(cell('timed', 3)).toBe(
        `${t.toLocaleDateString()} ${t.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
      );
    }
  );
});
