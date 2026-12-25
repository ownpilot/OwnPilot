// @vitest-environment happy-dom

/**
 * TimelineView smoke test + date-only task regression (round 89, F892).
 *
 * Task dueDate is usually a bare calendar day ('YYYY-MM-DD'). The timeline
 * labelled and sorted it via `new Date(dueDate)` = UTC midnight, inventing a
 * clock time the task never had: "8:00 PM" (the previous evening) in New York,
 * "9:00 AM" in Tokyo — where it also sorted after a real 08:30 event. Fixed:
 * a day-only task reads "All day" and sorts at the local start of its day.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { cleanup, flushAsyncUpdates, hasText, render } from '../test-harness';
import { TimelineView } from './TimelineView';

const ORIGINAL_TZ = process.env.TZ;
const mockData = vi.fn();

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  dashboardApi: { data: (...a: unknown[]) => mockData(...a) },
}));

let container: HTMLElement;

function briefing(over: {
  todayEvents?: unknown[];
  overdue?: unknown[];
  dueToday?: unknown[];
  scheduledToday?: unknown[];
}) {
  return {
    calendar: { todayEvents: over.todayEvents ?? [] },
    tasks: { overdue: over.overdue ?? [], dueToday: over.dueToday ?? [] },
    triggers: { scheduledToday: over.scheduledToday ?? [] },
  };
}

async function mount(): Promise<void> {
  container = render(createElement(TimelineView));
  await flushAsyncUpdates();
}

/** [timeLabel, title] per rendered row, in order. */
function rows(): [string, string][] {
  return Array.from(container.querySelectorAll('div.space-y-2 > div')).map((row) => [
    (row.firstElementChild?.textContent ?? '').trim(),
    (row.querySelector('span.text-sm')?.textContent ?? '').trim(),
  ]);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ['Date'] });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  if (ORIGINAL_TZ === undefined) delete process.env.TZ;
  else process.env.TZ = ORIGINAL_TZ;
});

describe('TimelineView', () => {
  it('renders the empty state', async () => {
    mockData.mockResolvedValue(briefing({}));
    await mount();
    expect(mockData).toHaveBeenCalledTimes(1);
    expect(hasText(container, 'No events, tasks, or triggers scheduled for today')).toBe(true);
  });

  it('survives a failing API', async () => {
    mockData.mockRejectedValue(new Error('boom'));
    await mount();
    expect(hasText(container, 'Failed to load timeline')).toBe(true);
  });

  it.each(['America/New_York', 'Asia/Tokyo'])(
    'shows a date-only task due today as "All day", first, in %s (F892)',
    async (tz) => {
      process.env.TZ = tz;
      vi.setSystemTime(new Date(2026, 9, 8, 7, 0));
      const eventAt = new Date(2026, 9, 8, 8, 30).toISOString();
      mockData.mockResolvedValue(
        briefing({
          todayEvents: [{ id: 'e1', title: 'Standup', startTime: eventAt }],
          overdue: [{ id: 'o1', title: 'Late', dueDate: '2026-10-07', priority: 'low' }],
          dueToday: [
            {
              id: 't1',
              title: 'Timed',
              dueDate: '2026-10-08T14:00:00',
              priority: 'low',
              status: 'pending',
            },
            {
              id: 't2',
              title: 'Pay rent',
              dueDate: '2026-10-08',
              priority: 'high',
              status: 'pending',
            },
          ],
        })
      );
      await mount();
      expect(rows()).toEqual([
        ['Overdue', 'Late'],
        ['All day', 'Pay rent'],
        ['8:30 AM', 'Standup'],
        ['2:00 PM', 'Timed'],
      ]);
    }
  );
});
