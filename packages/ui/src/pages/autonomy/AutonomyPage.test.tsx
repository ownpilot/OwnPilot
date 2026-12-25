// @vitest-environment happy-dom

import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AutonomyConfig, PulseStatus } from '../../api';
import { cleanup, flushAsyncUpdates, hasText, render } from '../../test-harness';
import { AutonomyPage } from './AutonomyPage';

const autonomy = vi.hoisted(() => ({ getConfig: vi.fn(), getApprovals: vi.fn() }));
const pulse = vi.hoisted(() => ({
  status: vi.fn(),
  stats: vi.fn(),
  history: vi.fn(),
  getDirectives: vi.fn(),
  start: vi.fn(),
  stop: vi.fn(),
}));
const unsubscribe = vi.hoisted(() => vi.fn());
const subscribe = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  warning: vi.fn(),
}));

vi.mock('../../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api')>()),
  autonomyApi: autonomy,
  pulseApi: pulse,
}));
vi.mock('../../hooks/useWebSocket', () => ({ useGateway: () => ({ subscribe }) }));
vi.mock('../../components/ToastProvider', () => ({ useToast: () => toast }));
vi.mock('../../components/ConfirmDialog', () => ({ useDialog: () => ({ confirm: vi.fn() }) }));

const config: AutonomyConfig = {
  userId: 'default',
  level: 2,
  allowedTools: [],
  blockedTools: ['send_email'],
  dailyBudget: 10000,
  dailySpend: 0,
  maxCostPerAction: 1000,
  budgetResetAt: '2026-12-25T00:00:00.000Z',
  notificationThreshold: 2,
  auditEnabled: true,
};
const status = (running: boolean): PulseStatus => ({
  running,
  enabled: running,
  config: {
    userId: 'default',
    enabled: running,
    minIntervalMs: 300_000,
    maxIntervalMs: 900_000,
    maxActions: 5,
    quietHoursStart: 22,
    quietHoursEnd: 7,
  },
  activePulse: null,
});
const toggle = (page: HTMLElement, label: string) =>
  page.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;

describe('AutonomyPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    autonomy.getConfig.mockResolvedValue({
      config,
      levels: [{ level: 2, name: 'Supervised', description: 'Asks for risky actions' }],
    });
    autonomy.getApprovals.mockResolvedValue([]);
    pulse.status.mockResolvedValue(status(false));
    pulse.stats.mockResolvedValue({
      totalPulses: 0,
      llmCallRate: 0,
      avgDurationMs: 0,
      actionsExecuted: 0,
    });
    pulse.history.mockResolvedValue({ history: [], total: 0 });
    pulse.getDirectives.mockRejectedValue(new Error('down'));
    pulse.start.mockResolvedValue({ running: true, message: '' });
    pulse.stop.mockResolvedValue({ running: false, message: '' });
    subscribe.mockReturnValue(unsubscribe);
  });
  afterEach(cleanup);

  it('shows the settings and explains Pulse while it is off, then turns it on', async () => {
    const page = render(<AutonomyPage />);
    await flushAsyncUpdates();
    expect(hasText(page, 'send_email')).toBe(true);
    expect(hasText(page, 'When on, Pulse checks')).toBe(true);

    pulse.status.mockResolvedValue(status(true));
    await act(async () => toggle(page, 'Turn Pulse on').click());
    await flushAsyncUpdates();
    expect(pulse.start).toHaveBeenCalledTimes(1);
    expect(hasText(page, 'When on, Pulse checks')).toBe(false);

    await act(async () => toggle(page, 'Turn Pulse off').click());
    expect(pulse.stop).toHaveBeenCalledTimes(1);
  });

  it('loads the approvals again when one is added or decided', async () => {
    render(<AutonomyPage />);
    await flushAsyncUpdates();
    const changed = subscribe.mock.calls.find(([event]) => event === 'data:changed')![1];
    const loaded = autonomy.getApprovals.mock.calls.length;

    await act(async () => changed({ entity: 'note', action: 'created' }));
    expect(autonomy.getApprovals).toHaveBeenCalledTimes(loaded);
    await act(async () => changed({ entity: 'approval', action: 'pending' }));
    expect(autonomy.getApprovals).toHaveBeenCalledTimes(loaded + 1);
  });

  it('survives a failing Pulse API and unsubscribes on unmount', async () => {
    pulse.status.mockRejectedValue(new Error('down'));
    pulse.stats.mockRejectedValue(new Error('down'));
    pulse.history.mockRejectedValue(new Error('down'));
    const page = render(<AutonomyPage />);
    await flushAsyncUpdates();
    expect(hasText(page, 'Autonomy Settings')).toBe(true);
    expect(toggle(page, 'Turn Pulse on')).toBeNull();
    cleanup();
    expect(unsubscribe).toHaveBeenCalled();
  });
});
