// @vitest-environment happy-dom

import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, flushAsyncUpdates, hasText, render } from '../test-harness';
import type { HabitWithTodayStatus } from '../api/endpoints/personal-data';
import { HabitsPage } from './HabitsPage';

const mockList = vi.fn();
const mockToday = vi.fn();
const mockLog = vi.fn();
const mockToast = { success: vi.fn(), error: vi.fn() };

vi.mock('../api/endpoints/personal-data', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/endpoints/personal-data')>();
  return {
    ...actual,
    habitsApi: {
      ...actual.habitsApi,
      list: (...args: unknown[]) => mockList(...args),
      getToday: () => mockToday(),
      log: (...args: unknown[]) => mockLog(...args),
    },
  };
});
vi.mock('../hooks/useWebSocket', () => ({
  useGateway: () => ({ subscribe: () => () => {} }),
}));
vi.mock('../components/ToastProvider', () => ({ useToast: () => mockToast }));
vi.mock('../components/ConfirmDialog', () => ({ useDialog: () => ({ confirm: vi.fn() }) }));
vi.mock('../components/icons', async () => {
  const { createIconStubs } = await import('../test-harness');
  return createIconStubs();
});

const habit: HabitWithTodayStatus = {
  id: 'reading',
  name: 'Read a chapter',
  frequency: 'daily',
  targetDays: [],
  targetCount: 1,
  isArchived: false,
  streakCurrent: 2,
  streakLongest: 4,
  totalCompletions: 5,
  completedToday: false,
  todayCount: 0,
  createdAt: '2026-10-01T00:00:00.000Z',
  updatedAt: '2026-10-25T00:00:00.000Z',
};

beforeEach(() => {
  vi.clearAllMocks();
  mockList.mockResolvedValue({ habits: [habit], count: 1 });
  mockToday.mockResolvedValue({ habits: [habit], total: 1, completed: 0, percentage: 0 });
  mockLog.mockResolvedValue({});
});
afterEach(cleanup);

describe('HabitsPage', () => {
  it('opens the habit list and today progress directly', async () => {
    const container = render(<HabitsPage />);
    await flushAsyncUpdates();
    expect(hasText(container, "Today's Progress")).toBe(true);
    expect(container.querySelector('button[aria-label="Log Read a chapter today"]')).not.toBeNull();
    expect(hasText(container, 'New Habit')).toBe(true);
    expect(
      Array.from(container.querySelectorAll('button')).some(
        (button) => button.textContent === 'Home'
      )
    ).toBe(false);
  });

  it('keeps today progress actionable and refreshes after logging a habit', async () => {
    const container = render(<HabitsPage />);
    await flushAsyncUpdates();
    mockToday.mockResolvedValue({
      habits: [{ ...habit, completedToday: true, todayCount: 1 }],
      total: 1,
      completed: 1,
      percentage: 100,
    });
    const button = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Log Read a chapter today"]'
    )!;
    await act(async () => button.click());
    await flushAsyncUpdates();
    expect(mockLog).toHaveBeenCalledWith('reading');
    expect(mockToday).toHaveBeenCalledTimes(2);
    const completed = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Read a chapter completed today"]'
    )!;
    expect(completed).not.toBeNull();
    await act(async () => completed.click());
    expect(mockLog).toHaveBeenCalledTimes(1);
  });
});
