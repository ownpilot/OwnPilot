// @vitest-environment happy-dom

/**
 * ConnectedAppsPage smoke test + stale-reload regression.
 *
 * Mounts, fires its data calls, renders connected and empty states, survives a
 * failing API, refuses unsafe OAuth URLs, and never lets a reload that started
 * before a disconnect put the disconnected app back on screen.
 */

import { act } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, flushAsyncUpdates, hasText, render } from '../test-harness';
import { ConnectedAppsPage } from './ConnectedAppsPage';

const mockStatus = vi.fn();
const mockConnections = vi.fn();
const mockApps = vi.fn();
const mockConnect = vi.fn();
const mockDisconnect = vi.fn();
const mockRefresh = vi.fn();

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  composioApi: {
    status: (...a: unknown[]) => mockStatus(...a),
    connections: (...a: unknown[]) => mockConnections(...a),
    apps: (...a: unknown[]) => mockApps(...a),
    connect: (...a: unknown[]) => mockConnect(...a),
    disconnect: (...a: unknown[]) => mockDisconnect(...a),
    refresh: (...a: unknown[]) => mockRefresh(...a),
  },
}));

const mockConfirm = vi.fn().mockResolvedValue(true);
vi.mock('../components/ConfirmDialog', () => ({
  useDialog: () => ({ confirm: mockConfirm, alert: vi.fn(), prompt: vi.fn() }),
}));

const mockToast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
vi.mock('../components/ToastProvider', () => ({ useToast: () => mockToast }));

vi.mock('../components/icons', async () => {
  const { createIconStubs } = await import('../test-harness');
  return createIconStubs();
});

/** GET /composio/connections → { connections, count } (ComposioConnection). */
const conn = (id: string, appName: string, status = 'ACTIVE') => ({
  id,
  appName,
  status,
  createdAt: '2026-01-01',
});
const connectionList = (...c: ReturnType<typeof conn>[]) => ({ connections: c, count: c.length });
const BOTH = connectionList(conn('c1', 'github'), conn('c2', 'gmail'));

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/settings/connected-apps?tab=apps']}>
      <ConnectedAppsPage />
    </MemoryRouter>
  );
}
const connectedCount = (c: HTMLElement) =>
  (c.textContent ?? '').match(/Connected \((\d+)\)/)?.[1] ?? '0';
const buttons = (c: HTMLElement, title: string) =>
  Array.from(c.querySelectorAll<HTMLButtonElement>(`button[title="${title}"]`));
const click = (el: HTMLElement) =>
  act(async () => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });

describe('ConnectedAppsPage', () => {
  beforeEach(() => {
    mockStatus.mockResolvedValue({ configured: true, message: 'ok' });
    mockConnections.mockResolvedValue(BOTH);
    mockApps.mockResolvedValue({
      apps: [{ slug: 'notion', name: 'Notion', description: 'Docs' }],
      count: 1,
    });
    mockDisconnect.mockResolvedValue({ disconnected: true, connectionId: 'c2' });
  });
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    mockConnections.mockReset();
    mockDisconnect.mockReset();
  });

  it('mounts, fires its data calls and renders connections + available apps', async () => {
    const c = renderPage();
    await flushAsyncUpdates();
    expect(mockStatus).toHaveBeenCalled();
    expect(mockConnections).toHaveBeenCalled();
    expect(mockApps).toHaveBeenCalled();
    expect(connectedCount(c)).toBe('2');
    expect(hasText(c, 'Notion')).toBe(true);
  });

  it('renders the not-configured state with the static catalog', async () => {
    mockStatus.mockResolvedValue({ configured: false, message: 'no key' });
    const c = renderPage();
    await flushAsyncUpdates();
    expect(hasText(c, 'Composio API key not configured')).toBe(true);
    expect(mockConnections).not.toHaveBeenCalled();
    expect(connectedCount(c)).toBe('0');
    expect(hasText(c, 'Gmail')).toBe(true);
  });

  it('survives a failing status endpoint', async () => {
    mockStatus.mockRejectedValue(new Error('down'));
    const c = renderPage();
    await flushAsyncUpdates();
    expect(hasText(c, 'Connected Apps')).toBe(true);
  });

  it('refuses a non-http OAuth redirect URL', async () => {
    mockConnect.mockResolvedValue({
      appName: 'notion',
      redirectUrl: 'javascript:alert(1)',
      connectionId: 'x',
      status: 'INITIATED',
    });
    const open = vi.spyOn(window, 'open').mockImplementation(() => null);
    const c = renderPage();
    await flushAsyncUpdates();
    const connectBtn = Array.from(c.querySelectorAll('button')).find((b) =>
      (b.textContent ?? '').includes('Connect')
    )!;
    await click(connectBtn);
    await flushAsyncUpdates();
    expect(open).not.toHaveBeenCalled();
    expect(mockToast.error).toHaveBeenCalled();
    open.mockRestore();
  });

  it('a reload in flight across a disconnect does not resurrect the app', async () => {
    mockConnections.mockResolvedValueOnce(BOTH);
    const c = renderPage();
    await flushAsyncUpdates();
    const stale = deferred<typeof BOTH>();
    mockConnections.mockReturnValueOnce(stale.promise);
    await click(buttons(c, 'Refresh')[0]!);
    await click(buttons(c, 'Disconnect')[1]!);
    await flushAsyncUpdates();
    expect(connectedCount(c)).toBe('1');
    await act(async () => stale.resolve(BOTH));
    await flushAsyncUpdates();
    expect(connectedCount(c)).toBe('1');
    expect(c.textContent).not.toContain('gmail');
  });

  it('out-of-order reloads: the newest one wins', async () => {
    mockConnections.mockResolvedValueOnce(connectionList(conn('c1', 'github')));
    const c = renderPage();
    await flushAsyncUpdates();
    const older = deferred<typeof BOTH>();
    const newer = deferred<typeof BOTH>();
    mockConnections.mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise);
    await click(buttons(c, 'Refresh')[0]!);
    await click(buttons(c, 'Refresh')[0]!);
    await act(async () => newer.resolve(BOTH));
    await act(async () => older.resolve(connectionList(conn('c1', 'github', 'EXPIRED'))));
    await flushAsyncUpdates();
    expect(connectedCount(c)).toBe('2');
    expect(c.textContent).not.toContain('Expired');
  });
});
