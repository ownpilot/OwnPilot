// @vitest-environment happy-dom

/**
 * ApprovalsPage smoke + regression tests.
 *
 * Regressions (audit round 113):
 * - F1130: the expiry gate is re-checked when Approve is clicked — the gateway
 *   does not enforce expiresAt, so a button rendered before the deadline must
 *   not resume an expired gate.
 * - F1131: overlapping list fetches (tab switch / WS events) — only the latest
 *   may write state, or a decided approval reappears as pending.
 * - F1132: a future expiry is shown as "Expires in Xm", not "just now".
 */

import { act } from 'react';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, flushAsyncUpdates, render } from '../test-harness';
import { ApprovalsPage } from './ApprovalsPage';

// ─── Mocks ────────────────────────────────────────────────────────────────

const mockPending = vi.fn();
const mockAll = vi.fn();
const mockApprove = vi.fn();
const mockReject = vi.fn();

vi.mock('../api/endpoints/workflows', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  workflowsApi: {
    pendingApprovals: (...a: unknown[]) => mockPending(...a),
    allApprovals: (...a: unknown[]) => mockAll(...a),
    approveApproval: (...a: unknown[]) => mockApprove(...a),
    rejectApproval: (...a: unknown[]) => mockReject(...a),
  },
}));

vi.mock('react-router', () => ({
  useSearchParams: () => [new URLSearchParams('tab=approvals'), () => {}],
}));

vi.mock('../hooks/useSkipHome', () => ({
  useSkipHome: () => ({ skipHome: false, onSkipHomeChange: () => {} }),
}));

const handlers = vi.hoisted(() => new Map<string, () => void>());
vi.mock('../hooks/useWebSocket', () => ({
  useGateway: () => ({
    subscribe: (event: string, fn: () => void) => {
      handlers.set(event, fn);
      return () => handlers.delete(event);
    },
  }),
}));

const mockToast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
vi.mock('../components/ToastProvider', () => ({ useToast: () => mockToast }));

vi.mock('../components/ConfirmDialog', () => ({
  useDialog: () => ({ confirm: async () => true, alert: vi.fn() }),
}));

vi.mock('../components/icons', async () => {
  const { createIconStubs } = await import('../test-harness');
  return createIconStubs();
});

// The clock only moves forward: each test takes a fresh base an hour ahead.
let now = Date.now();
let T0 = now;
const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);

// ─── Fixtures (shape: api/types/workflows.ts WorkflowApproval) ──────────────

function approval(id: string, over: Record<string, unknown> = {}) {
  return {
    id,
    workflowLogId: `log-${id}`,
    workflowId: 'wf-1',
    nodeId: 'node_3',
    userId: 'default',
    status: 'pending',
    context: {},
    message: `Approve ${id}`,
    decidedAt: null,
    expiresAt: null,
    createdAt: new Date(T0 - 5 * 60_000).toISOString(),
    ...over,
  };
}

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

const text = (c: HTMLElement) => c.textContent ?? '';

function click(c: HTMLElement, label: string, nth = 0) {
  const btn = Array.from(c.querySelectorAll('button')).filter(
    (b) => b.textContent?.trim() === label
  )[nth]!;
  act(() => btn.dispatchEvent(new MouseEvent('click', { bubbles: true })));
}

beforeEach(() => {
  T0 = now + 3_600_000;
  now = T0;
  mockApprove.mockResolvedValue({});
  mockReject.mockResolvedValue({});
});

afterEach(() => {
  cleanup();
  handlers.clear();
  for (const m of [mockPending, mockAll, mockApprove, mockReject]) m.mockReset();
  mockToast.success.mockReset();
  mockToast.error.mockReset();
});

afterAll(() => clock.mockRestore());

// ─── Tests ────────────────────────────────────────────────────────────────

describe('ApprovalsPage', () => {
  it('fetches pending approvals and renders them', async () => {
    mockPending.mockResolvedValue({ approvals: [approval('ap-1')], total: 1 });
    const c = render(<ApprovalsPage />);
    await flushAsyncUpdates();
    expect(mockPending).toHaveBeenCalledWith({ limit: '50' });
    expect(text(c)).toContain('Approve ap-1');
    expect(text(c)).toContain('1 pending');
  });

  it('renders the empty state', async () => {
    mockPending.mockResolvedValue({ approvals: [], total: 0 });
    const c = render(<ApprovalsPage />);
    await flushAsyncUpdates();
    expect(text(c)).toContain('No Pending Approvals');
  });

  it('survives a failing API', async () => {
    mockPending.mockRejectedValue(new Error('down'));
    const c = render(<ApprovalsPage />);
    await flushAsyncUpdates();
    expect(mockToast.error).toHaveBeenCalledWith('Failed to load approvals');
    expect(text(c)).toContain('No Pending Approvals');
  });

  it('unsubscribes from WS events on unmount', async () => {
    mockPending.mockResolvedValue({ approvals: [], total: 0 });
    render(<ApprovalsPage />);
    await flushAsyncUpdates();
    expect([...handlers.keys()].sort()).toEqual(['approval:decided', 'approval:required']);
    cleanup();
    expect(handlers.size).toBe(0);
  });

  it('F1130: refuses to approve a gate that expired after the list rendered', async () => {
    const expiresAt = new Date(T0 + 60_000).toISOString();
    mockPending.mockImplementation(async () => ({
      approvals: [approval('ap-ctrl'), approval('ap-exp', { expiresAt })],
      total: 2,
    }));
    const c = render(<ApprovalsPage />);
    await flushAsyncUpdates();

    click(c, 'Approve', 0);
    await flushAsyncUpdates();
    expect(mockApprove).toHaveBeenCalledWith('ap-ctrl');
    mockApprove.mockClear();

    now = T0 + 120_000; // deadline passes with no re-render
    click(c, 'Approve', 1);
    await flushAsyncUpdates();
    expect(mockApprove).not.toHaveBeenCalled();
    expect(mockToast.error).toHaveBeenCalledWith(
      'This approval has expired and can no longer be approved'
    );
    expect(text(c)).toContain('Expired');
  });

  it('F1131: an older list response landing last does not overwrite the newer one', async () => {
    const first = deferred<unknown>();
    const second = deferred<unknown>();
    mockPending.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const c = render(<ApprovalsPage />);
    await flushAsyncUpdates();
    await act(async () => {
      handlers.get('approval:decided')!();
    });
    await act(async () => second.resolve({ approvals: [], total: 0 }));
    await act(async () => first.resolve({ approvals: [approval('ap-old')], total: 1 }));
    await flushAsyncUpdates();
    expect(text(c)).toContain('No Pending Approvals');
    expect(text(c)).not.toContain('Approve ap-old');
  });

  it('F1132: shows a future expiry as a countdown', async () => {
    mockPending.mockResolvedValue({
      approvals: [approval('ap-30', { expiresAt: new Date(T0 + 30 * 60_000).toISOString() })],
      total: 1,
    });
    const c = render(<ApprovalsPage />);
    await flushAsyncUpdates();
    expect(text(c)).toContain('Expires in 30m');
    expect(text(c)).not.toContain('Expires just now');
  });
});
