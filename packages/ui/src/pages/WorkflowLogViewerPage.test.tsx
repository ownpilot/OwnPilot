// @vitest-environment happy-dom

/**
 * WorkflowLogViewerPage smoke + regression tests.
 *
 * Regressions (audit round 113):
 * - F1133: the page is reused when :logId changes (Re-run navigates in place);
 *   a late response for the previous log must not replace the current one.
 * - F1134: a replay that finishes after the page unmounted must not navigate.
 * - F1135: an SSE `data:` line split across two reads must still be parsed.
 */

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WorkflowLogViewerPage } from './WorkflowLogViewerPage';

// ─── Mocks ────────────────────────────────────────────────────────────────

const route = vi.hoisted(() => ({ logId: 'log-A' }));
const mockNavigate = vi.hoisted(() => vi.fn());
vi.mock('react-router', () => ({
  useParams: () => ({ logId: route.logId }),
  useNavigate: () => mockNavigate,
}));

const mockLogDetail = vi.fn();
const mockReplay = vi.fn();
vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  workflowsApi: {
    logDetail: (...a: unknown[]) => mockLogDetail(...a),
    replayLog: (...a: unknown[]) => mockReplay(...a),
    get: async () => ({ nodes: [{ id: 'node_1', type: 'toolNode', data: { label: 'Fetch' } }] }),
  },
}));

vi.mock('../components/icons', async () => {
  const { createIconStubs } = await import('../test-harness');
  return createIconStubs();
});

// ─── Fixtures (shape: api/types/workflows.ts WorkflowLog) ───────────────────

function log(id: string, name: string, nodeResults: Record<string, unknown> = {}) {
  return {
    id,
    workflowId: 'wf-1',
    workflowName: name,
    status: 'completed',
    nodeResults,
    error: null,
    durationMs: 1200,
    startedAt: '2026-10-09T10:00:00Z',
    completedAt: '2026-10-09T10:00:01Z',
  };
}

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

/** Fake SSE body whose reads are released one at a time by the test. */
function gatedStream() {
  type Chunk = { value?: Uint8Array; done: boolean };
  const queue: Chunk[] = [];
  const waiters: Array<(c: Chunk) => void> = [];
  const push = (c: Chunk) => {
    const w = waiters.shift();
    if (w) w(c);
    else queue.push(c);
  };
  return {
    response: {
      body: {
        getReader: () => ({
          read: () =>
            queue.length
              ? Promise.resolve(queue.shift()!)
              : new Promise<Chunk>((r) => waiters.push(r)),
        }),
      },
    },
    send: (t: string) => push({ value: new TextEncoder().encode(t), done: false }),
    end: () => push({ done: true }),
  };
}

// Local mount helpers: the shared harness has no rerender, and these tests
// change the route param on a live instance.
let root: Root | null = null;
let container: HTMLElement;

function mount() {
  container = document.createElement('div');
  document.body.appendChild(container);
  act(() => {
    root = createRoot(container);
    root.render(<WorkflowLogViewerPage />);
  });
}

function rerender() {
  act(() => root!.render(<WorkflowLogViewerPage />));
}

function unmount() {
  act(() => root?.unmount());
  root = null;
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await new Promise((r) => setTimeout(r, 0));
  });
}

function clickReRun() {
  const btn = Array.from(container.querySelectorAll('button')).find((b) =>
    b.textContent?.includes('Re-run')
  )!;
  act(() => btn.dispatchEvent(new MouseEvent('click', { bubbles: true })));
}

const text = () => container.textContent ?? '';

afterEach(() => {
  if (root) unmount();
  container?.remove();
  route.logId = 'log-A';
  mockNavigate.mockReset();
  mockLogDetail.mockReset();
  mockReplay.mockReset();
});

// ─── Tests ────────────────────────────────────────────────────────────────

describe('WorkflowLogViewerPage', () => {
  it('loads the log and renders its node results with workflow labels', async () => {
    mockLogDetail.mockResolvedValue(
      log('log-A', 'Nightly sync', {
        node_1: { nodeId: 'node_1', status: 'success', durationMs: 40, output: 'ok' },
      })
    );
    mount();
    await flush();
    expect(mockLogDetail).toHaveBeenCalledWith('log-A');
    expect(text()).toContain('Nightly sync');
    expect(text()).toContain('Fetch');
    expect(text()).toContain('1 node');
  });

  it('renders the empty state when no node results were recorded', async () => {
    mockLogDetail.mockResolvedValue(log('log-A', 'Nightly sync'));
    mount();
    await flush();
    expect(text()).toContain('No node results recorded.');
  });

  it('navigates back to /workflows when the log cannot be loaded', async () => {
    mockLogDetail.mockRejectedValue(new Error('404'));
    mount();
    await flush();
    expect(mockNavigate).toHaveBeenCalledWith('/workflows');
  });

  it('F1133: a late response for the previous logId is discarded', async () => {
    const a = deferred<unknown>();
    const b = deferred<unknown>();
    mockLogDetail.mockImplementation((id: string) => (id === 'log-A' ? a.promise : b.promise));
    mount();
    route.logId = 'log-B';
    rerender();
    await act(async () => b.resolve(log('log-B', 'Workflow Bravo')));
    await act(async () => a.resolve(log('log-A', 'Workflow Alpha')));
    await flush();
    expect(text()).toContain('Workflow Bravo');
    expect(text()).not.toContain('Workflow Alpha');
  });

  it('F1134: a replay finishing after unmount does not navigate', async () => {
    mockLogDetail.mockResolvedValue(log('log-A', 'Workflow Alpha'));
    const s = gatedStream();
    mockReplay.mockResolvedValue(s.response);
    mount();
    await flush();
    clickReRun();
    await flush();
    unmount();
    await act(async () => {
      s.send('data: {"type":"done","logId":"log-new"}\n\n');
      s.end();
    });
    await flush();
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it('F1135: navigates to the new log even when the done event is split across reads', async () => {
    mockLogDetail.mockResolvedValue(log('log-A', 'Workflow Alpha'));
    const s = gatedStream();
    mockReplay.mockResolvedValue(s.response);
    mount();
    await flush();
    clickReRun();
    await act(async () => {
      s.send('data: {"type":"node_start","nodeId":"node_1"}\n\ndata: {"type":"done","lo');
      s.send('gId":"log-split"}\n\n');
      s.end();
    });
    await flush();
    expect(mockNavigate).toHaveBeenCalledWith('/workflows/logs/log-split');
  });
});
