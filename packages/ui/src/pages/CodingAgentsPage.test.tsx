// @vitest-environment happy-dom

/**
 * CodingAgentsPage smoke test — see docs/archive/IMPROVEMENT_PLAN_2026-08-12.md (WI-5).
 *
 * Heavy child components (xterm terminal, ACP and auto-mode
 * panels) are stubbed: they own their own behaviour and, in xterm's case, need
 * canvas/measurement APIs happy-dom does not provide. This test covers the
 * page's own contract — mount, fetch, render, tear down.
 */

import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, flushAsyncUpdates, hasText, render } from '../test-harness';
import { CodingAgentsPage } from './CodingAgentsPage';

// ─── Mocks ────────────────────────────────────────────────────────────────

const mockTestAcp = vi.fn();
const mockCreate = vi.fn();
const mockListSessions = vi.fn();
const mockStatus = vi.fn();
const mockListResults = vi.fn();

vi.mock('../api', () => ({
  codingAgentsApi: {
    listSessions: (...a: unknown[]) => mockListSessions(...a),
    status: (...a: unknown[]) => mockStatus(...a),
    listResults: (...a: unknown[]) => mockListResults(...a),
    test: (...a: unknown[]) => mockTestAcp(...a),
    createSession: (...a: unknown[]) => mockCreate(...a),
    terminateSession: vi.fn().mockResolvedValue({}),
  },
  fileWorkspacesApi: {
    list: vi.fn().mockResolvedValue({ workspaces: [] }),
  },
}));

const mockSubscribe = vi.hoisted(() => vi.fn());
vi.mock('../hooks/useWebSocket', () => ({
  useGateway: () => ({ subscribe: mockSubscribe }),
}));

vi.mock('react-router', async () => {
  const { createElement } = await import('react');
  return {
    useSearchParams: () => [new URLSearchParams(), () => {}],
    Link: ({ children, to }: { children?: unknown; to?: string }) =>
      createElement('a', { href: to }, children as never),
  };
});

const mockToast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
vi.mock('../components/ToastProvider', () => ({ useToast: () => mockToast }));

// xterm needs canvas/measurement APIs happy-dom lacks.
vi.mock('../components/XTerminal', async () => {
  const { createElement } = await import('react');
  return { XTerminal: () => createElement('div', { 'data-testid': 'xterminal' }) };
});

vi.mock('../components/AcpPanel', async () => {
  const { createElement } = await import('react');
  return { AcpPanel: () => createElement('div', { 'data-testid': 'acp-panel' }) };
});

vi.mock('../components/AutoModePanel', async () => {
  const { createElement } = await import('react');
  return { AutoModePanel: () => createElement('div', { 'data-testid': 'auto-mode-panel' }) };
});

vi.mock('../components/icons', async () => {
  const { createIconStubs } = await import('../test-harness');
  return createIconStubs();
});

// ─── Fixtures ─────────────────────────────────────────────────────────────

// listSessions and status return bare arrays (CodingAgentSession[] /
// CodingAgentStatus[]), not wrapper objects — the page calls
// `setSessions(sessionsData)` and then `sessions.find(...)` directly.
function resolveEmpty() {
  mockListSessions.mockResolvedValue([]);
  mockStatus.mockResolvedValue([]);
  mockListResults.mockResolvedValue({ data: [] });
}

// ─── Tests ────────────────────────────────────────────────────────────────

describe('CodingAgentsPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSubscribe.mockReturnValue(() => {});
    resolveEmpty();
  });

  afterEach(cleanup);

  it('mounts without throwing', () => {
    expect(() => render(<CodingAgentsPage />)).not.toThrow();
  });

  it('fetches sessions, status and results on mount', async () => {
    render(<CodingAgentsPage />);
    await flushAsyncUpdates();

    expect(mockListSessions).toHaveBeenCalled();
    expect(mockStatus).toHaveBeenCalled();
    expect(mockListResults).toHaveBeenCalled();
  });

  it('renders an empty state rather than a blank page', async () => {
    const container = render(<CodingAgentsPage />);
    await flushAsyncUpdates();

    expect(container.querySelectorAll('*').length).toBeGreaterThan(10);
  });

  it('shows the sessions without tabs', async () => {
    const container = render(<CodingAgentsPage />);
    await flushAsyncUpdates();

    expect(container.textContent).toContain('No sessions yet');
    expect(container.textContent).not.toContain('Pipelines');
  });

  it('does not crash when every request fails', async () => {
    mockListSessions.mockRejectedValue(new Error('boom'));
    mockStatus.mockRejectedValue(new Error('boom'));
    mockListResults.mockRejectedValue(new Error('boom'));

    const container = render(<CodingAgentsPage />);
    await flushAsyncUpdates();

    expect(container.querySelectorAll('*').length).toBeGreaterThan(0);
  });

  it('opens the ACP panel directly from an ACP session list entry', async () => {
    mockListSessions.mockResolvedValue([
      {
        id: 'acp1',
        displayName: 'Antigravity CLI',
        provider: 'antigravity',
        state: 'running',
        mode: 'auto',
        acpEnabled: true,
        cwd: '/tmp',
        prompt: 'hello',
        startedAt: new Date().toISOString(),
      },
    ]);
    const c = render(<CodingAgentsPage />);
    await flushAsyncUpdates();
    c.querySelector<HTMLElement>('[role="button"]')!.click();
    await flushAsyncUpdates();
    expect(c.querySelector('[data-testid="acp-panel"]')).toBeTruthy();
    expect(c.querySelector('[data-testid="xterminal"]')).toBeNull();
  });

  it('renders returned sessions', async () => {
    mockListSessions.mockResolvedValue([
      {
        id: 'sess-1',
        provider: 'claude-code',
        displayName: 'Claude Code',
        state: 'running',
        mode: 'interactive',
        cwd: '/tmp/ws',
        prompt: 'Review the workspace',
        startedAt: '2026-08-12T10:00:00Z',
      },
    ]);

    const container = render(<CodingAgentsPage />);
    await flushAsyncUpdates();

    expect(container.textContent).toContain('Review the workspace');

    expect(container.querySelectorAll('*').length).toBeGreaterThan(10);
    expect(hasText(container, 'Coding') || container.textContent!.length > 0).toBe(true);
  });

  it('loads grouped WrongStack choices only on demand and sends the selected IDs', async () => {
    mockStatus.mockResolvedValue([
      { provider: 'wrongstack', displayName: 'WrongStack', installed: true, acpMode: 'native' },
    ]);
    mockTestAcp.mockResolvedValue({
      acp: {
        model: { currentValue: 'p/a', choices: [{ value: 'p/b', name: 'Model B', group: 'P' }] },
        effort: { currentValue: 'high', choices: [{ value: 'low', name: 'Low' }] },
      },
    });
    mockCreate.mockResolvedValue({
      id: 's',
      mode: 'auto',
      acpEnabled: true,
      provider: 'wrongstack',
      prompt: 'hello',
      state: 'running',
      startedAt: new Date().toISOString(),
    });
    const c = render(<CodingAgentsPage />);
    await flushAsyncUpdates();
    const click = (label: string) =>
      act(() => {
        [...c.querySelectorAll('button')].find((b) => b.textContent?.includes(label))!.click();
      });
    click('New Session');
    await flushAsyncUpdates();
    expect(mockTestAcp).not.toHaveBeenCalled();
    click('Load agent options');
    await flushAsyncUpdates();
    expect(mockTestAcp).toHaveBeenCalledWith('wrongstack', true);
    expect(c.querySelector('optgroup[label="P"]')?.textContent).toContain('Model B');
    const prompt = c.querySelector('textarea')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
        prompt,
        'hello'
      );
      prompt.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const choose = (name: string, value: string) =>
      act(() => {
        const el = c.querySelector<HTMLSelectElement>('[name="' + name + '"]')!;
        el.value = value;
        el.dispatchEvent(new Event('change', { bubbles: true }));
      });
    choose('acpEffort', 'low');
    let resolveModel!: (response: unknown) => void;
    mockTestAcp.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveModel = resolve;
      })
    );
    choose('acpModel', 'p/b');
    expect(mockTestAcp).toHaveBeenLastCalledWith('wrongstack', true, 'p/b');
    expect(c.querySelector('[name="acpEffort"]')).toBeNull();
    expect(c.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(true);
    resolveModel({
      acp: {
        model: { currentValue: 'p/b' },
        effort: { currentValue: 'medium', choices: [{ value: 'medium', name: 'Medium' }] },
      },
    });
    await flushAsyncUpdates();
    expect(c.querySelector('[name="acpEffort"]')?.textContent).not.toContain('Low');
    choose('acpEffort', 'medium');
    c.querySelector<HTMLInputElement>('[name="timeoutSeconds"]')!.value = '75';
    const save = c.querySelector<HTMLInputElement>('[name="saveFollowUps"]')!;
    expect(save.checked).toBe(false);
    save.checked = true;
    click('Start Session');
    await flushAsyncUpdates();
    expect(mockCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: 'wrongstack',
        model: 'p/b',
        acp_effort: 'medium',
        timeout_seconds: 75,
        save_follow_ups: true,
      })
    );
  });

  it('opens the new-session modal', async () => {
    // NewSessionModal lives in ./coding-agents/NewSessionModal — the largest
    // piece split out of this page. Without this the smoke test never renders
    // it, so a mistake in ~460 moved lines would go unnoticed.
    const container = render(<CodingAgentsPage />);
    await flushAsyncUpdates();

    const button = [...container.querySelectorAll('button')].find((b) =>
      /New Session/i.test(b.textContent ?? '')
    );
    expect(button, 'expected a "New Session" button').toBeTruthy();
    expect((button as HTMLButtonElement).disabled, 'should be enabled with no sessions').toBe(
      false
    );

    button!.click();
    await flushAsyncUpdates();

    // The modal renders its own form controls.
    expect(container.querySelector('textarea, select'), 'expected modal form').toBeTruthy();
    expect(hasText(container, 'Cancel')).toBe(true);
  });

  it('pages through history, opens the full result and refreshes after a committed turn', async () => {
    const result = {
      id: 'one',
      provider: 'wrongstack',
      prompt: 'First task',
      output: 'original',
      createdAt: new Date().toISOString(),
      durationMs: 80,
      success: true,
    };
    const pagination = { total: 21, totalPages: 2, limit: 20 };
    mockListResults.mockImplementation(async (page: number) => ({
      pagination,
      data: [
        page === 1
          ? result
          : {
              ...result,
              id: 'two',
              prompt: 'Older task',
              output: 'saved output',
              success: false,
              error: 'Agent stopped',
            },
      ],
    }));
    const c = render(<CodingAgentsPage />);
    await flushAsyncUpdates();
    const click = (label: string) =>
      act(() => {
        [...c.querySelectorAll('button')].find((b) => b.textContent?.includes(label))!.click();
      });
    click('History (21)');
    click('Older');
    await flushAsyncUpdates();
    expect(mockListResults).toHaveBeenLastCalledWith(2, 20);
    click('Older task');
    expect(c.querySelector('[role=dialog]')?.textContent).toContain('saved output');
    expect(c.querySelector('[role=dialog]')?.textContent).toContain('Agent stopped');
    click('Close');
    click('Newer');
    await flushAsyncUpdates();
    expect(hasText(c, 'First task')).toBe(true);
    mockListResults.mockResolvedValue({ data: [{ ...result, prompt: 'Second task' }], pagination });
    act(() => {
      mockSubscribe.mock.calls.find((call) => call[0] === 'coding-agent:results:changed')![1]({});
    });
    await flushAsyncUpdates();
    expect(hasText(c, 'Second task')).toBe(true);
  });

  it('unsubscribes from gateway events on unmount', async () => {
    const unsubscribe = vi.fn();
    mockSubscribe.mockReturnValue(unsubscribe);

    render(<CodingAgentsPage />);
    await flushAsyncUpdates();

    expect(mockSubscribe).toHaveBeenCalled();

    cleanup();
    expect(unsubscribe).toHaveBeenCalled();
  });
});
