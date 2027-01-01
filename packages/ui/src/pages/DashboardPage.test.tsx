// @vitest-environment happy-dom
import { act } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, flushAsyncUpdates, render } from '../test-harness';
import { DashboardPage } from './DashboardPage';

const { getSummary, subscribe } = vi.hoisted(() => ({
  getSummary: vi.fn(),
  subscribe: vi.fn(() => () => {}),
}));

vi.mock('../api', () => ({ summaryApi: { get: getSummary } }));
vi.mock('../api/endpoints/artifacts', () => ({
  artifactsApi: { list: async () => ({ artifacts: [] }) },
}));
vi.mock('../hooks/useWebSocket', () => ({ useGateway: () => ({ subscribe }) }));
// Child widgets have their own API lifecycle tests. This suite exercises the
// dashboard navigation, refresh and accessibility contracts around those slots.
vi.mock('../components/AIBriefingCard', () => ({ AIBriefingCard: () => <div>AI briefing</div> }));
vi.mock('../components/TimelineView', () => ({ TimelineView: () => <div>Timeline</div> }));
vi.mock('../components/dashboard', () => ({
  SystemStatsWidget: () => <div>System stats</div>,
  WorkflowsWidget: () => <div>Workflows</div>,
  SkillsWidget: () => <div>Skills</div>,
  ClawsWidget: () => <div>Claws</div>,
}));

const summary = {
  tasks: { total: 5, pending: 3, completed: 2, overdue: 1, dueToday: 2 },
  notes: { total: 2, recent: 1, pinned: 0 },
  bookmarks: { total: 3, favorites: 1 },
  calendar: { total: 1, today: 1, upcoming: 1 },
  contacts: { total: 4, favorites: 0, upcomingBirthdays: 0 },
};
async function mount() {
  const container = render(
    <MemoryRouter>
      <DashboardPage />
    </MemoryRouter>
  );
  await flushAsyncUpdates();
  return container;
}
beforeEach(() => {
  vi.clearAllMocks();
  getSummary.mockResolvedValue(summary);
});
afterEach(cleanup);

describe('DashboardPage navigation and refresh', () => {
  it('exposes selected tabs and their associated panel', async () => {
    const container = await mount();
    const tabs = container.querySelectorAll('[role="tab"]');
    expect(tabs).toHaveLength(4);
    expect(tabs[0]?.getAttribute('aria-selected')).toBe('true');
    expect(tabs[0]?.getAttribute('aria-controls')).toBe(
      container.querySelector('[role="tabpanel"]')?.id
    );
    act(() => (tabs[1] as HTMLElement).click());
    expect(tabs[1]?.getAttribute('aria-selected')).toBe('true');
    expect(container.querySelector('[role="tabpanel"]')?.getAttribute('aria-labelledby')).toBe(
      tabs[1]?.id
    );
    expect(container.textContent).toContain('Claws');
  });

  it('navigates tabs with arrows, Home and End while preserving a single tab stop', async () => {
    const container = await mount();
    const tabs = [...container.querySelectorAll<HTMLElement>('[role="tab"]')];
    const press = (index: number, key: string) =>
      act(() => tabs[index]?.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })));
    press(0, 'ArrowRight');
    expect(document.activeElement).toBe(tabs[1]);
    press(1, 'End');
    expect(document.activeElement).toBe(tabs[3]);
    press(3, 'ArrowRight');
    expect(document.activeElement).toBe(tabs[0]);
    press(0, 'ArrowLeft');
    expect(document.activeElement).toBe(tabs[3]);
    press(3, 'Home');
    expect(document.activeElement).toBe(tabs[0]);
    expect(tabs.filter((tab) => tab.tabIndex === 0)).toHaveLength(1);
  });

  it('leads to the captures that wait to be sorted', async () => {
    const container = await mount();
    expect(container.querySelector('a[href="/captures"]')?.textContent).toContain('Sort');
  });

  it('names the currency of what was spent this month', async () => {
    getSummary.mockResolvedValue({
      ...summary,
      expenses: { total: 3, thisMonth: 120.4, currency: 'TRY' },
    });
    expect((await mount()).textContent).toContain('120 TRY this month');
  });

  it('keeps loaded data visible and reports a failed refresh', async () => {
    const container = await mount();
    getSummary.mockRejectedValueOnce(new Error('network unavailable'));
    const refresh = container.querySelector<HTMLButtonElement>('button[title="Refresh"]')!;
    act(() => refresh.click());
    await flushAsyncUpdates();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      'Failed to load dashboard data'
    );
    expect(container.textContent).toContain('Tasks');
    expect(refresh.disabled).toBe(false);
  });

  it('loads the summary again after a tool has run', async () => {
    await mount();
    const calls = subscribe.mock.calls as unknown as [string, () => void][];
    const toolRan = calls.find(([event]) => event === 'tool:executed')![1];
    vi.useFakeTimers();
    try {
      toolRan();
      toolRan();
      await act(() => vi.advanceTimersByTimeAsync(2000));
    } finally {
      vi.useRealTimers();
    }
    expect(getSummary).toHaveBeenCalledTimes(2);
  });

  it('renders a retry action when the initial request fails', async () => {
    getSummary.mockRejectedValueOnce(new Error('offline'));
    const container = await mount();
    expect(container.textContent).toContain('Failed to load dashboard data');
    const retry = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
      (button) => button.textContent?.trim() === 'Retry'
    )!;
    act(() => retry.click());
    await flushAsyncUpdates();
    expect(container.textContent).toContain('Dashboard');
    expect(getSummary).toHaveBeenCalledTimes(2);
  });
});
