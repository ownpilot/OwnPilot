// @vitest-environment happy-dom

/**
 * WorkflowsPage smoke test + regression from round 102 (F1023).
 *
 * "New Workflow" and "Clone" POST and only navigate away once the response
 * arrives; nothing guarded the gap, so a double-click created two
 * "Untitled Workflow" rows (or two clones) and left one behind in the list.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { cleanup, flushAsyncUpdates, hasText, render } from '../test-harness';
import { WorkflowsPage } from './WorkflowsPage';
import type { Workflow } from '../api';

// ─── Mocks ────────────────────────────────────────────────────────────────

const mockList = vi.fn();
const mockRecentLogs = vi.fn();
const mockCreate = vi.fn();
const mockClone = vi.fn();

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  workflowsApi: {
    list: (...a: unknown[]) => mockList(...a),
    recentLogs: (...a: unknown[]) => mockRecentLogs(...a),
    create: (...a: unknown[]) => mockCreate(...a),
    clone: (...a: unknown[]) => mockClone(...a),
    update: vi.fn().mockResolvedValue({}),
    delete: vi.fn().mockResolvedValue(undefined),
  },
}));

const mockNavigate = vi.hoisted(() => vi.fn());
vi.mock('react-router', () => ({ useNavigate: () => mockNavigate }));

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

// ─── Fixtures (api/types/workflows.ts) ────────────────────────────────────

const workflow: Workflow = {
  id: 'wf-1',
  name: 'Daily digest',
  description: 'Summarise the inbox',
  nodes: [],
  edges: [],
  status: 'active',
  variables: {},
  inputSchema: [],
  lastRun: null,
  runCount: 0,
  createdAt: '2026-10-01T00:00:00Z',
  updatedAt: '2026-10-01T00:00:00Z',
};

// ─── Helpers ──────────────────────────────────────────────────────────────

async function click(el: Element | null | undefined) {
  if (!el) throw new Error('element not found');
  await act(async () => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
}
const buttonByText = (scope: HTMLElement, text: string) =>
  Array.from(scope.querySelectorAll('button')).find((b) => b.textContent?.trim() === text);
const cloneButton = (scope: HTMLElement) => scope.querySelector('button[title="Clone workflow"]');

async function mountOnWorkflowsTab() {
  const container = render(<WorkflowsPage />);
  await flushAsyncUpdates();
  await click(buttonByText(container, 'Workflows'));
  await flushAsyncUpdates();
  return container;
}

beforeEach(() => {
  vi.clearAllMocks();
  mockList.mockResolvedValue({ workflows: [workflow], total: 1, limit: 100, offset: 0 });
  mockRecentLogs.mockResolvedValue({ logs: [], total: 0, limit: 50, offset: 0 });
});
afterEach(cleanup);

// ─── Smoke ────────────────────────────────────────────────────────────────

describe('WorkflowsPage', () => {
  it('mounts and fires its data calls', async () => {
    render(<WorkflowsPage />);
    await flushAsyncUpdates();
    expect(mockList).toHaveBeenCalledWith({ limit: '100' });
    expect(mockRecentLogs).toHaveBeenCalledWith({ limit: '50' });
  });

  it('renders populated workflows', async () => {
    const container = await mountOnWorkflowsTab();
    expect(hasText(container, 'Daily digest')).toBe(true);
    expect(hasText(container, 'Summarise the inbox')).toBe(true);
  });

  it('renders the empty state', async () => {
    mockList.mockResolvedValue({ workflows: [], total: 0, limit: 100, offset: 0 });
    const container = await mountOnWorkflowsTab();
    expect(hasText(container, 'No workflows yet')).toBe(true);
  });

  it('survives a failing list request', async () => {
    mockList.mockRejectedValue(new Error('gateway down'));
    const container = await mountOnWorkflowsTab();
    expect(hasText(container, 'Failed to load workflows')).toBe(true);
  });

  it('tears down its WebSocket subscription on unmount', async () => {
    render(<WorkflowsPage />);
    await flushAsyncUpdates();
    expect(mockSubscribe).toHaveBeenCalledWith('data:changed', expect.any(Function));
    cleanup();
    expect(unsubscribe).toHaveBeenCalled();
  });
});

// ─── F1023 ────────────────────────────────────────────────────────────────

describe('WorkflowsPage — create/clone in-flight guard (F1023)', () => {
  it('a double-click on New Workflow creates one workflow', async () => {
    let release!: (v: unknown) => void;
    mockCreate.mockImplementation(() => new Promise((r) => (release = r)));
    const container = await mountOnWorkflowsTab();

    await click(buttonByText(container, 'New Workflow'));
    await click(buttonByText(container, 'New Workflow'));
    expect(mockCreate).toHaveBeenCalledTimes(1);

    await act(async () => release({ ...workflow, id: 'wf-new' }));
    await flushAsyncUpdates();
    expect(mockNavigate).toHaveBeenCalledWith('/workflows/wf-new');
  });

  it('a double-click on Clone clones once', async () => {
    mockClone.mockImplementation(() => new Promise(() => {}));
    const container = await mountOnWorkflowsTab();
    await click(cloneButton(container));
    await click(cloneButton(container));
    expect(mockClone).toHaveBeenCalledTimes(1);
  });

  it('a failed create releases the guard so the user can retry', async () => {
    mockCreate
      .mockRejectedValueOnce(new Error('500'))
      .mockResolvedValueOnce({ ...workflow, id: 'x' });
    const container = await mountOnWorkflowsTab();
    await click(buttonByText(container, 'New Workflow'));
    await flushAsyncUpdates();
    expect(mockToast.error).toHaveBeenCalledWith('Failed to create workflow');
    await click(buttonByText(container, 'New Workflow'));
    await flushAsyncUpdates();
    expect(mockCreate).toHaveBeenCalledTimes(2);
    expect(mockNavigate).toHaveBeenCalledWith('/workflows/x');
  });
});
