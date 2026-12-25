// @vitest-environment happy-dom

/**
 * PomodoroPage smoke test + stats wire-shape regression (round 119, F1190).
 *
 * GET /pomodoro/stats answers `{ ...repo.getTotalStats(), today }`
 * (gateway routes/productivity.ts): all-time `totalSessions` / `totalWorkMinutes` /
 * `totalBreakMinutes` / `totalInterruptions` (pg SUM() -> bigint -> string on the
 * wire), `currentStreak`, `bestStreak` and today's row or null. The page used to
 * read `completedSessions` / `interruptions`, which the endpoint never sends, so
 * the "Sessions" and "Interrupts" cells were always blank.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, flushAsyncUpdates, hasText, render } from '../test-harness';
import { PomodoroPage } from './PomodoroPage';

const mockGetSession = vi.fn();
const mockGetStats = vi.fn();
const unsubscribe = vi.fn();
const subscribe = vi.fn(() => unsubscribe);

vi.mock('../api/endpoints/personal-data', async (importOriginal) => {
  const orig = await importOriginal<Record<string, unknown>>();
  return {
    ...orig,
    pomodoroApi: {
      ...(orig.pomodoroApi as Record<string, unknown>),
      getSession: (...a: unknown[]) => mockGetSession(...a),
      getStats: (...a: unknown[]) => mockGetStats(...a),
      startSession: vi.fn(),
      completeSession: vi.fn(async () => ({})),
      interruptSession: vi.fn(),
    },
  };
});
vi.mock('../hooks/useWebSocket', () => ({
  useGateway: () => ({ subscribe }),
}));
vi.mock('../components/ToastProvider', () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn() }),
}));
vi.mock('../components/icons', async () => {
  const { createIconStubs } = await import('../test-harness');
  return createIconStubs();
});

// Matches the real GET /pomodoro/stats body (PomodoroStats in api/endpoints/personal-data.ts).
const statsResponse = {
  totalSessions: '7',
  totalWorkMinutes: '175',
  totalBreakMinutes: '20',
  totalInterruptions: '2',
  currentStreak: 1,
  bestStreak: 3,
  today: {
    date: '2026-10-09',
    completedSessions: 3,
    totalWorkMinutes: 75,
    totalBreakMinutes: 10,
    interruptions: 1,
  },
};

/** Value cell rendered above a stats label ("Sessions", "Focus min", "Interrupts"). */
function statCell(container: HTMLElement, label: string): string | null {
  const labelEl = Array.from(container.querySelectorAll('div')).find(
    (d) => d.children.length === 0 && d.textContent?.trim() === label
  );
  return labelEl?.previousElementSibling?.textContent ?? null;
}

describe('PomodoroPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetSession.mockResolvedValue({ session: null });
    mockGetStats.mockResolvedValue(statsResponse);
  });
  afterEach(cleanup);

  it('fetches the session + stats and renders the idle timer', async () => {
    const container = render(<PomodoroPage />);
    await flushAsyncUpdates();

    expect(mockGetSession).toHaveBeenCalledTimes(1);
    expect(mockGetStats).toHaveBeenCalledTimes(1);
    expect(hasText(container, 'Ready')).toBe(true);
    expect(hasText(container, 'Short Break')).toBe(true);
  });

  it('renders every stats cell from the real /pomodoro/stats shape (F1190)', async () => {
    const container = render(<PomodoroPage />);
    await flushAsyncUpdates();

    expect(statCell(container, 'Sessions')).toBe('7');
    expect(statCell(container, 'Focus min')).toBe('175');
    expect(statCell(container, 'Interrupts')).toBe('2');
  });

  it('renders zeros when nothing has been recorded yet', async () => {
    mockGetStats.mockResolvedValue({
      totalSessions: 0,
      totalWorkMinutes: 0,
      totalBreakMinutes: 0,
      totalInterruptions: 0,
      currentStreak: 0,
      bestStreak: 0,
      today: null,
    });
    const container = render(<PomodoroPage />);
    await flushAsyncUpdates();

    expect(statCell(container, 'Sessions')).toBe('0');
    expect(statCell(container, 'Focus min')).toBe('0');
    expect(statCell(container, 'Interrupts')).toBe('0');
  });

  it('survives failing APIs with zeroed stats', async () => {
    mockGetSession.mockRejectedValue(new Error('down'));
    mockGetStats.mockRejectedValue(new Error('down'));
    const container = render(<PomodoroPage />);
    await flushAsyncUpdates();

    expect(hasText(container, 'Ready')).toBe(true);
    expect(statCell(container, 'Sessions')).toBe('0');
    expect(statCell(container, 'Interrupts')).toBe('0');
  });

  it('unsubscribes from data:changed on unmount', async () => {
    render(<PomodoroPage />);
    await flushAsyncUpdates();
    expect(subscribe).toHaveBeenCalledWith('data:changed', expect.any(Function));

    cleanup();
    expect(unsubscribe).toHaveBeenCalled();
  });
});
