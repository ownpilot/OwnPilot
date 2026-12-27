// @vitest-environment happy-dom

/**
 * TriggersPage smoke test + regressions from round 102:
 *
 * - F1020: POST /triggers/:id/fire awaits the whole action run. "Fire now" had
 *   no in-flight guard, so a second click before the response executed the
 *   trigger again (duplicate chat/LLM spend, notifications, tool/workflow runs).
 * - F1021: on the Activity tab only the date-range buttons reset the page.
 *   Picking a Status chip or a trigger on page 3 kept offset=50 → zero rows →
 *   "No entries match current filters." with no pagination to get back.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { cleanup, flushAsyncUpdates, hasText, render } from '../test-harness';
import { TriggersPage } from './TriggersPage';

// ─── Mocks ────────────────────────────────────────────────────────────────

const mockList = vi.fn();
const mockStats = vi.fn();
const mockEngineStatus = vi.fn();
const mockDue = vi.fn();
const mockGlobalHistory = vi.fn();
const mockFire = vi.fn();

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  triggersApi: {
    list: (...a: unknown[]) => mockList(...a),
    stats: (...a: unknown[]) => mockStats(...a),
    engineStatus: (...a: unknown[]) => mockEngineStatus(...a),
    due: (...a: unknown[]) => mockDue(...a),
    globalHistory: (...a: unknown[]) => mockGlobalHistory(...a),
    fire: (...a: unknown[]) => mockFire(...a),
    history: vi.fn().mockResolvedValue({ history: [], total: 0, limit: 50, offset: 0 }),
    update: vi.fn().mockResolvedValue({}),
    delete: vi.fn().mockResolvedValue(undefined),
    engineStart: vi.fn().mockResolvedValue({ running: true, message: 'started' }),
    engineStop: vi.fn().mockResolvedValue({ running: false, message: 'stopped' }),
  },
}));

const unsubscribe = vi.hoisted(() => vi.fn());
const mockSubscribe = vi.hoisted(() => vi.fn(() => unsubscribe));
vi.mock('../hooks/useWebSocket', () => ({
  useGateway: () => ({ subscribe: mockSubscribe }),
}));
vi.mock('../hooks/useSkipHome', () => ({
  useSkipHome: () => ({ skipHome: false, onSkipHomeChange: vi.fn() }),
}));
const mockToast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
vi.mock('../components/ToastProvider', () => ({ useToast: () => mockToast }));
vi.mock('../components/ConfirmDialog', () => ({
  useDialog: () => ({ confirm: vi.fn().mockResolvedValue(true), alert: vi.fn(), prompt: vi.fn() }),
}));
vi.mock('../components/icons', async () => {
  const { createIconStubs } = await import('../test-harness');
  return createIconStubs();
});

// ─── Fixtures (api/types/triggers.ts) ─────────────────────────────────────

function makeTrigger(id: string, name: string) {
  return {
    id,
    type: 'schedule' as const,
    name,
    description: null,
    config: { cron: '0 8 * * *' },
    action: { type: 'chat' as const, payload: {} },
    enabled: true,
    priority: 5,
    lastFired: null,
    nextFire: null,
    fireCount: 30,
    createdAt: '2026-10-01T00:00:00Z',
    updatedAt: '2026-10-01T00:00:00Z',
  };
}
const triggers = [makeTrigger('trg-1', 'Morning briefing'), makeTrigger('trg-2', 'Evening recap')];

type HistoryParams = { status?: string; triggerId?: string; limit?: number; offset?: number };
/** GET /triggers/history: 60 entries, the first 5 are failures. */
function serverHistory(p: HistoryParams) {
  const all = Array.from({ length: 60 }, (_, i) => ({
    id: `h-${i}`,
    triggerId: i % 2 ? 'trg-2' : 'trg-1',
    triggerName: i % 2 ? 'Evening recap' : 'Morning briefing',
    firedAt: new Date(Date.UTC(2026, 9, 1, 0, i)).toISOString(),
    status: i < 5 ? ('failure' as const) : ('success' as const),
    error: i < 5 ? 'boom' : null,
    durationMs: 10,
  }));
  const rows = all.filter(
    (e) => (!p.status || e.status === p.status) && (!p.triggerId || e.triggerId === p.triggerId)
  );
  const offset = p.offset ?? 0;
  const limit = p.limit ?? 25;
  return { history: rows.slice(offset, offset + limit), total: rows.length, limit, offset };
}

function resolvePopulated() {
  mockList.mockResolvedValue({ triggers });
  mockStats.mockResolvedValue({
    totalTriggers: 2,
    enabledTriggers: 2,
    totalFires: 60,
    successCount: 55,
    failureCount: 5,
  });
  mockEngineStatus.mockResolvedValue({ running: true });
  mockDue.mockResolvedValue({ triggers: [], count: 0 });
  mockGlobalHistory.mockImplementation(async (p: HistoryParams) => serverHistory(p));
}

// ─── Helpers ──────────────────────────────────────────────────────────────

async function click(el: Element | null | undefined) {
  if (!el) throw new Error('element not found');
  await act(async () => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
  await flushAsyncUpdates();
}
function buttonByText(scope: HTMLElement, text: string) {
  return Array.from(scope.querySelectorAll('button')).find((b) => b.textContent?.trim() === text);
}
function fireButtons(scope: HTMLElement) {
  return Array.from(
    scope.querySelectorAll<HTMLButtonElement>('button[aria-label="Fire trigger now"]')
  );
}
function nextPageButton(scope: HTMLElement) {
  return Array.from(scope.querySelectorAll('button')).find(
    (b) =>
      b.nextElementSibling === null && b.previousElementSibling?.textContent?.startsWith('Page ')
  );
}
/** React splits `Page {n} of {m}` into several text nodes, so match on textContent. */
function pageLabel(scope: HTMLElement) {
  return scope.textContent?.match(/Page \d+ of \d+/)?.[0];
}
async function mountOn(tab: 'Triggers' | 'Activity') {
  const container = render(<TriggersPage />);
  await flushAsyncUpdates();
  await click(buttonByText(container, tab));
  return container;
}

beforeEach(() => {
  vi.clearAllMocks();
  resolvePopulated();
});
afterEach(cleanup);

// ─── Smoke ────────────────────────────────────────────────────────────────

describe('TriggersPage', () => {
  it('mounts and fires its data calls', async () => {
    render(<TriggersPage />);
    await flushAsyncUpdates();
    expect(mockList).toHaveBeenCalled();
    expect(mockStats).toHaveBeenCalled();
    expect(mockEngineStatus).toHaveBeenCalled();
    expect(mockDue).toHaveBeenCalled();
  });

  it('renders populated triggers', async () => {
    const container = await mountOn('Triggers');
    expect(hasText(container, 'Morning briefing')).toBe(true);
    expect(hasText(container, 'Evening recap')).toBe(true);
    expect(hasText(container, 'Engine Running')).toBe(true);
  });

  it('renders the empty state', async () => {
    mockList.mockResolvedValue({ triggers: [] });
    const container = await mountOn('Triggers');
    expect(hasText(container, 'No triggers yet')).toBe(true);
  });

  it('survives a failing list request', async () => {
    mockList.mockRejectedValue(new Error('gateway down'));
    const container = await mountOn('Triggers');
    expect(hasText(container, 'Failed to load triggers')).toBe(true);
    expect(hasText(container, 'gateway down')).toBe(true);
  });

  it('tears down its WebSocket subscriptions on unmount', async () => {
    render(<TriggersPage />);
    await flushAsyncUpdates();
    expect(mockSubscribe).toHaveBeenCalledWith('trigger:executed', expect.any(Function));
    const subscriptions = mockSubscribe.mock.calls.length;
    cleanup();
    expect(unsubscribe.mock.calls.length).toBeGreaterThanOrEqual(subscriptions);
  });

  it('shows the address of a webhook', async () => {
    mockList.mockResolvedValue({
      triggers: [{ ...makeTrigger('trg-9', 'Orders'), type: 'webhook', config: { secret: 's' } }],
      total: 1,
    });
    const container = await mountOn('Triggers');
    expect(container.textContent).toContain('POST /webhooks/trigger/trg-9');
  });
});

// ─── F1020 ────────────────────────────────────────────────────────────────

describe('TriggersPage — Fire now in-flight guard (F1020)', () => {
  it('does not fire again while the first request is still running', async () => {
    let release!: (v: unknown) => void;
    mockFire.mockImplementation(() => new Promise((r) => (release = r)));
    const container = await mountOn('Triggers');

    await click(fireButtons(container)[0]);
    expect(fireButtons(container)[0]?.disabled).toBe(true);
    await click(fireButtons(container)[0]);
    expect(mockFire).toHaveBeenCalledTimes(1);

    await act(async () => release({}));
    await flushAsyncUpdates();
    expect(fireButtons(container)[0]?.disabled).toBe(false);
  });

  it('releases the guard after a failure so the fire can be retried', async () => {
    mockFire.mockRejectedValueOnce(new Error('500')).mockResolvedValueOnce({});
    const container = await mountOn('Triggers');
    await click(fireButtons(container)[0]);
    await click(fireButtons(container)[0]);
    expect(mockFire).toHaveBeenCalledTimes(2);
    expect(mockToast.success).toHaveBeenCalledTimes(1);
  });

  it('guards per trigger — another trigger can fire meanwhile', async () => {
    mockFire.mockImplementation(() => new Promise(() => {}));
    const container = await mountOn('Triggers');
    await click(fireButtons(container)[0]);
    await click(fireButtons(container)[1]);
    expect(mockFire.mock.calls.map((c) => c[0])).toEqual(['trg-1', 'trg-2']);
  });
});

// ─── F1021 ────────────────────────────────────────────────────────────────

describe('TriggersPage — activity filters restart at page 1 (F1021)', () => {
  async function onPage3() {
    const container = await mountOn('Activity');
    await click(nextPageButton(container));
    await click(nextPageButton(container));
    expect(pageLabel(container)).toBe('Page 3 of 3');
    return container;
  }
  const lastParams = () => mockGlobalHistory.mock.calls.at(-1)![0] as HistoryParams;

  it('a Status chip picked on page 3 queries offset 0 and shows the matches', async () => {
    const container = await onPage3();
    await click(buttonByText(container, 'Failure'));
    expect(lastParams()).toMatchObject({ status: 'failure', offset: 0 });
    expect(hasText(container, 'No entries match current filters.')).toBe(false);
    expect(pageLabel(container)).toBe('Page 1 of 1');
    expect(container.textContent).toContain('Showing 1–5 of 5');
  });

  it('a trigger picked in the dropdown on page 3 queries offset 0', async () => {
    const container = await onPage3();
    const select = container.querySelector('select')!;
    await act(async () => {
      select.value = 'trg-2';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await flushAsyncUpdates();
    expect(lastParams()).toMatchObject({ triggerId: 'trg-2', offset: 0 });
  });

  it('pagination itself still advances the offset', async () => {
    const container = await mountOn('Activity');
    await click(nextPageButton(container));
    expect(lastParams().offset).toBe(25);
  });

  it('shows when a one-time trigger runs', async () => {
    resolvePopulated();
    mockList.mockResolvedValue({
      triggers: [{ ...makeTrigger('trg-3', 'Weather'), config: { at: '2030-05-31T15:00:00' } }],
    });
    const container = render(<TriggersPage />);
    await flushAsyncUpdates();
    const text = 'Once: 2030-05-31 15:00';
    if (!container.textContent?.includes(text)) await click(buttonByText(container, 'Triggers'));
    expect(container.textContent).toContain(text);
  });
});
