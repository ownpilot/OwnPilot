// @vitest-environment happy-dom
import { act } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, flushAsyncUpdates, render } from '../test-harness';
import { AgentsObservabilityPage } from './AgentsObservabilityPage';
import type { AgentOverview } from '../api';

const { overview, handlers } = vi.hoisted(() => ({
  overview: vi.fn(),
  handlers: new Map<string, () => void>(),
}));
vi.mock('../api', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  agentsOverviewApi: { overview },
}));
vi.mock('../hooks/useWebSocket', () => ({
  useGateway: () => ({
    subscribe: (event: string, fn: () => void) => {
      handlers.set(event, fn);
      return () => handlers.delete(event);
    },
  }),
}));
const toast = { error: vi.fn() };
vi.mock('../components/ToastProvider', () => ({ useToast: () => toast }));
vi.mock('../components/icons', async () => {
  const { createIconStubs } = await import('../test-harness');
  return createIconStubs();
});

function snapshot(running = 3): AgentOverview {
  const health = { status: 'healthy' as const, score: 90, signals: [], recommendations: [] };
  return {
    observedAt: '2026-10-25T12:00:00.000Z',
    errors: [],
    totalCost: 1.75,
    costScope: 'Live Claw sessions',
    claw: {
      stats: { total: 4, running: 2, totalCost: 1.25, totalCycles: 3, byMode: {}, byState: {} },
      health,
    },
    coding: {
      stats: {
        total: 2,
        running: 1,
        failed: 0,
        byState: { running: 1, completed: 1 },
        byProvider: { codex: 2 },
      },
      health,
    },
    summary: { totalProfiles: 5, runningRuntimes: running },
  };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}
function mount() {
  return render(
    <MemoryRouter>
      <AgentsObservabilityPage />
    </MemoryRouter>
  );
}
const activeCount = (container: HTMLElement) =>
  container.querySelector('output[aria-label="Active runtime sessions"]')?.textContent;

beforeEach(() => {
  overview.mockReset().mockResolvedValue(snapshot());
  toast.error.mockReset();
});
afterEach(() => {
  cleanup();
  handlers.clear();
});

describe('Shared runtime metrics', () => {
  it('loads one snapshot and presents both runtimes', async () => {
    const container = mount();
    await flushAsyncUpdates();
    expect(overview).toHaveBeenCalledTimes(1);
    expect(activeCount(container)).toBe('3');
    expect(container.querySelector('section[aria-label="Code runners"]')?.textContent).toContain(
      'codex'
    );
    expect(container.textContent).not.toContain('Avg Health');
  });

  it('shows missing runtime data as unavailable, not a healthy zero', async () => {
    const data = snapshot();
    data.claw.stats = null;
    data.claw.health.status = 'unknown';
    data.errors = ['Claw runtime unavailable'];
    data.summary.runningRuntimes = null;
    overview.mockResolvedValue(data);
    const container = mount();
    await flushAsyncUpdates();
    expect(activeCount(container)).toBe('Unavailable');
    expect(container.querySelector('section[aria-label="Claw runners"]')?.textContent).toContain(
      'Unavailable'
    );
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      'Claw runtime unavailable'
    );
    expect(container.querySelector('section[aria-label="Code runners"]')?.textContent).toContain(
      'codex'
    );
  });

  it('distinguishes an observed empty runtime from unavailable metrics', async () => {
    const data = snapshot(0);
    data.claw.stats!.running = 0;
    data.coding.stats!.running = 0;
    overview.mockResolvedValue(data);
    const container = mount();
    await flushAsyncUpdates();
    expect(activeCount(container)).toBe('0');
  });

  it('removes current metrics after a failed refresh instead of presenting a stale healthy snapshot', async () => {
    const container = mount();
    await flushAsyncUpdates();
    overview.mockRejectedValueOnce(new Error('offline'));
    await act(async () => handlers.get('coding-agent:session:state')!());
    await flushAsyncUpdates();
    expect(activeCount(container)).toBe('Unavailable');
    expect(toast.error).toHaveBeenCalled();
  });

  it('does not overwrite a newer snapshot with an older request', async () => {
    const older = deferred<AgentOverview>();
    const newer = deferred<AgentOverview>();
    overview.mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise);
    const container = mount();
    await flushAsyncUpdates();
    expect(handlers.has('coding-agent:session:state')).toBe(true);
    await act(async () => {
      handlers.get('coding-agent:session:state')!();
    });
    await act(async () => newer.resolve(snapshot(7)));
    await act(async () => older.resolve(snapshot(1)));
    expect(activeCount(container)).toBe('7');
  });

  it('unsubscribes and discards a pending completion after unmount', async () => {
    const pending = deferred<AgentOverview>();
    overview.mockReturnValueOnce(pending.promise);
    mount();
    await flushAsyncUpdates();
    expect(handlers.has('coding-agent:session:created')).toBe(true);
    cleanup();
    expect(handlers.size).toBe(0);
    await act(async () => pending.resolve(snapshot()));
    expect(toast.error).not.toHaveBeenCalled();
  });
});
