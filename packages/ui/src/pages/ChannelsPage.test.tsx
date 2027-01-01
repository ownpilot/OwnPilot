// @vitest-environment happy-dom

/**
 * ChannelsPage smoke + regression tests.
 *
 * Mounts, loads the channel list and the auto-selected channel's detail,
 * renders the empty state, survives a failing list request, tears down its WS
 * subscriptions, and never shows one channel's users under another channel's
 * header (a late detail response for the previously selected channel used to
 * overwrite the current one).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { MemoryRouter } from 'react-router';
import { cleanup, flushAsyncUpdates, hasText, render } from '../test-harness';
import { ChannelsPage } from './ChannelsPage';

// ─── Mocks ────────────────────────────────────────────────────────────────

const mockList = vi.fn();
const mockGetUsers = vi.fn();
const mockGetStats = vi.fn();
const mockBlockUser = vi.fn();
const mockConnect = vi.fn();

vi.mock('../api/endpoints/misc', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/endpoints/misc')>()),
  channelsApi: {
    list: (...a: unknown[]) => mockList(...a),
    getUsers: (...a: unknown[]) => mockGetUsers(...a),
    getStats: (...a: unknown[]) => mockGetStats(...a),
    getPairing: vi.fn().mockResolvedValue({ channels: [] }),
    blockUser: (...a: unknown[]) => mockBlockUser(...a),
    connect: (...a: unknown[]) => mockConnect(...a),
  },
}));

const ws = vi.hoisted(() => ({ subscribe: vi.fn(), unsubscribed: [] as string[] }));
vi.mock('../hooks/useWebSocket', () => ({
  useGateway: () => ({ subscribe: ws.subscribe, status: 'connected' }),
}));

vi.mock('../hooks/useSkipHome', () => ({
  useSkipHome: () => ({ skipHome: false, onSkipHomeChange: () => {} }),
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

// ─── Fixtures (match api/types/channels.ts + GET /channels[/:id/users|stats]) ─

const tg = { id: 'channel.telegram', type: 'telegram', name: 'Telegram Bot', status: 'connected' };
const wa = { id: 'channel.whatsapp', type: 'whatsapp', name: 'WhatsApp', status: 'connected' };
const user = (id: string, platform: string, platformUserId: string, displayName: string) => ({
  id,
  platform,
  platformUserId,
  displayName,
  isVerified: true,
  isBlocked: false,
  lastSeenAt: '2026-10-01T00:00:00Z',
});
const stats = (totalMessages: number) => ({
  totalMessages,
  todayMessages: 0,
  weekMessages: 0,
  lastActivityAt: null,
});
const detail: Record<
  string,
  { users: ReturnType<typeof user>[]; stats: ReturnType<typeof stats> }
> = {
  'channel.telegram': {
    users: [user('u-tg', 'telegram', 'tg-111', 'Alice TG')],
    stats: stats(111),
  },
  'channel.whatsapp': { users: [user('u-wa', 'whatsapp', 'wa-222', 'Bob WA')], stats: stats(222) },
};

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

function mountChannelsTab() {
  return render(
    <MemoryRouter initialEntries={['/channels?tab=channels']}>
      <ChannelsPage />
    </MemoryRouter>
  );
}
const sidebarButton = (container: HTMLElement, name: string) =>
  Array.from(container.querySelectorAll('button')).find((b) =>
    b.querySelector('span')?.textContent?.includes(name)
  );

// ─── Tests ────────────────────────────────────────────────────────────────

describe('ChannelsPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    ws.unsubscribed = [];
    ws.subscribe.mockImplementation((event: string) => () => ws.unsubscribed.push(event));
    mockList.mockResolvedValue({
      channels: [tg, wa],
      summary: { total: 2, connected: 2, disconnected: 0 },
      availableTypes: ['telegram', 'whatsapp'],
    });
    mockGetUsers.mockImplementation(async (id: string) => ({
      users: detail[id]!.users,
      count: detail[id]!.users.length,
    }));
    mockGetStats.mockImplementation(async (id: string) => detail[id]!.stats);
  });

  afterEach(cleanup);

  it('loads the channel list and the first channel detail', async () => {
    const container = mountChannelsTab();
    await flushAsyncUpdates();
    await flushAsyncUpdates();
    expect(mockList).toHaveBeenCalled();
    expect(mockGetUsers).toHaveBeenCalledWith('channel.telegram');
    expect(hasText(container, 'Alice TG')).toBe(true);
    expect(container.textContent).toContain('2 Connected');
  });

  it('offers no approval for other people, but can block them', async () => {
    mockBlockUser.mockResolvedValue({ blocked: true });
    mockGetUsers.mockResolvedValue({
      users: [{ ...user('u-x', 'telegram', 'tg-9', 'Group Member'), isVerified: false }],
      count: 1,
    });
    const container = mountChannelsTab();
    await flushAsyncUpdates();
    await flushAsyncUpdates();

    expect(hasText(container, 'No access')).toBe(true);
    expect(container.querySelector('button[title="Approve"]')).toBeNull();
    expect(container.querySelector('button[title="Deny"]')).toBeNull();
    await act(async () => container.querySelector<HTMLElement>('button[title="Block"]')!.click());
    await flushAsyncUpdates();
    expect(mockBlockUser).toHaveBeenCalledWith('u-x');
  });

  it('says why a channel could not connect', async () => {
    mockList.mockResolvedValue({
      channels: [{ ...tg, status: 'disconnected' }],
      summary: { total: 1, connected: 0, disconnected: 1 },
      availableTypes: ['telegram'],
    });
    mockConnect.mockRejectedValue(new Error('Telegram bot token is required.'));
    const container = mountChannelsTab();
    await flushAsyncUpdates();
    await flushAsyncUpdates();
    const connect = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Connect'
    );
    await act(async () => connect!.click());
    expect(mockToast.error).toHaveBeenCalledWith('Telegram bot token is required.');
  });

  it('renders the empty state', async () => {
    mockList.mockResolvedValue({
      channels: [],
      summary: { total: 0, connected: 0, disconnected: 0 },
      availableTypes: [],
    });
    const container = mountChannelsTab();
    await flushAsyncUpdates();
    expect(hasText(container, 'No channels yet')).toBe(true);
  });

  it('survives a failing list request', async () => {
    mockList.mockRejectedValue(new Error('boom'));
    const container = mountChannelsTab();
    await flushAsyncUpdates();
    expect(mockToast.error).toHaveBeenCalledWith('Failed to load channels');
    expect(hasText(container, 'No channels yet')).toBe(true);
  });

  it('tears down its WS subscriptions on unmount', async () => {
    mountChannelsTab();
    await flushAsyncUpdates();
    cleanup();
    expect(ws.unsubscribed).toEqual(
      expect.arrayContaining(['data:changed', 'channel:message', 'channel:status'])
    );
  });

  it('ignores a late detail response for the previously selected channel', async () => {
    const tgDetail = deferred<void>();
    mockGetUsers.mockImplementation(async (id: string) => {
      if (id === 'channel.telegram') await tgDetail.promise;
      return { users: detail[id]!.users, count: detail[id]!.users.length };
    });
    mockGetStats.mockImplementation(async (id: string) => {
      if (id === 'channel.telegram') await tgDetail.promise;
      return detail[id]!.stats;
    });
    const container = mountChannelsTab();
    await flushAsyncUpdates();

    await act(async () => {
      sidebarButton(container, 'WhatsApp')!.dispatchEvent(
        new MouseEvent('click', { bubbles: true })
      );
    });
    await flushAsyncUpdates();
    expect(hasText(container, 'Bob WA')).toBe(true);

    await act(async () => tgDetail.resolve());
    await flushAsyncUpdates();

    expect(hasText(container, 'Bob WA')).toBe(true);
    expect(hasText(container, 'Alice TG')).toBe(false);
    expect(hasText(container, '222')).toBe(true);
  });
});
