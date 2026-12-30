// @vitest-environment happy-dom

/**
 * ChatHistoryPage smoke + regression tests.
 *
 * Mounts, lists conversations, renders the empty state, survives a failing
 * list request, tears down its WS subscriptions, and only shows the thread of
 * the conversation that is still selected (a late response for a previously
 * clicked conversation used to overwrite it — the reply box then named one
 * sender while posting to another conversation).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { cleanup, flushAsyncUpdates, hasText, render } from '../test-harness';
import { ChatHistoryPage } from './ChatHistoryPage';

// ─── Mocks ────────────────────────────────────────────────────────────────

const mockListHistory = vi.fn();
const mockGetUnified = vi.fn();
const mockChannelReply = vi.fn();

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  chatApi: {
    listHistory: (...a: unknown[]) => mockListHistory(...a),
    getUnifiedHistory: (...a: unknown[]) => mockGetUnified(...a),
    channelReply: (...a: unknown[]) => mockChannelReply(...a),
  },
}));

const ws = vi.hoisted(() => ({
  subscribe: vi.fn(),
  unsubscribed: [] as string[],
}));
vi.mock('../hooks/useWebSocket', () => ({
  useGateway: () => ({ subscribe: ws.subscribe, status: 'connected' }),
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

// ─── Fixtures (match api/types/channels.ts + GET /chat/history[/:id/unified]) ─

const conv = (id: string, title: string, sender: string) => ({
  id,
  title,
  messageCount: 1,
  isArchived: false,
  metadata: { source: 'channel', platform: 'telegram' },
  createdAt: '2026-10-01T00:00:00Z',
  updatedAt: '2026-10-01T00:00:00Z',
  source: 'channel' as const,
  channelPlatform: 'telegram',
  channelSenderName: sender,
});
const convA = conv('conv-a', 'Alice chat', 'Alice');
const convB = conv('conv-b', 'Bob chat', 'Bob');
const unified = (c: typeof convA, text: string) => ({
  conversation: c,
  messages: [
    {
      id: `${c.id}-m1`,
      role: 'user',
      content: text,
      createdAt: '2026-10-01T00:00:00Z',
      source: 'channel',
      direction: 'inbound',
      senderName: c.channelSenderName,
    },
  ],
  channelInfo: {
    platform: 'telegram',
    channelPluginId: 'channel.telegram',
    platformChatId: `chat-${c.id}`,
    senderName: c.channelSenderName,
    sessionId: `sess-${c.id}`,
  },
});

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

async function click(el: Element | null | undefined) {
  if (!el) throw new Error('element not found');
  await act(async () => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
}
const button = (container: HTMLElement, text: string) =>
  Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes(text));

async function mountHistoryTab() {
  const container = render(<ChatHistoryPage />);
  await flushAsyncUpdates();
  return container;
}

// ─── Tests ────────────────────────────────────────────────────────────────

describe('ChatHistoryPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    ws.unsubscribed = [];
    ws.subscribe.mockImplementation((event: string) => () => ws.unsubscribed.push(event));
    mockListHistory.mockResolvedValue({
      conversations: [convA, convB],
      total: 2,
      limit: 100,
      offset: 0,
    });
    mockChannelReply.mockResolvedValue({ sent: true, messageId: 'm1', channelPluginId: 'p' });
  });

  afterEach(cleanup);

  it('lists conversations from the history endpoint', async () => {
    const container = await mountHistoryTab();
    expect(mockListHistory).toHaveBeenCalled();
    expect(hasText(container, 'Alice chat')).toBe(true);
    expect(hasText(container, 'Bob chat')).toBe(true);
  });

  it('shows the name of a local provider, not its id', async () => {
    localStorage.setItem('ownpilot-provider-names', '{"c453d8e9":"My Ollama"}');
    mockListHistory.mockResolvedValue({
      conversations: [{ ...convA, provider: 'c453d8e9', model: 'llama' }],
      total: 1,
      limit: 100,
      offset: 0,
    });
    const container = await mountHistoryTab();
    localStorage.removeItem('ownpilot-provider-names');
    expect(container.textContent).toContain('My Ollama/llama');
    expect(container.textContent).not.toContain('c453d8e9');
  });

  it('renders the empty state', async () => {
    mockListHistory.mockResolvedValue({ conversations: [], total: 0, limit: 100, offset: 0 });
    const container = await mountHistoryTab();
    expect(hasText(container, 'No conversations found')).toBe(true);
  });

  it('survives a failing list request', async () => {
    mockListHistory.mockRejectedValue(new Error('boom'));
    const container = await mountHistoryTab();
    expect(mockToast.error).toHaveBeenCalledWith('Failed to load conversations');
    expect(hasText(container, 'No conversations found')).toBe(true);
  });

  it('tears down its WS subscriptions on unmount', async () => {
    await mountHistoryTab();
    cleanup();
    expect(ws.unsubscribed).toEqual(
      expect.arrayContaining(['chat:history:updated', 'channel:message'])
    );
  });

  it('shows the question without the text of the file that came with it', async () => {
    mockGetUnified.mockResolvedValue(
      unified(convA, '[File "a.pdf", 1 page]\nsecret page\n[End of file]\n\nsum it up')
    );
    const container = await mountHistoryTab();
    await click(button(container, 'Alice chat'));
    await flushAsyncUpdates();
    expect(hasText(container, 'sum it up')).toBe(true);
    expect(hasText(container, 'secret page')).toBe(false);
  });

  it('ignores a late response for a previously clicked conversation', async () => {
    const pending = new Map<string, ReturnType<typeof deferred<unknown>>>();
    mockGetUnified.mockImplementation((id: string) => {
      const d = deferred<unknown>();
      pending.set(id, d);
      return d.promise;
    });
    const container = await mountHistoryTab();

    await click(button(container, 'Alice chat'));
    await click(button(container, 'Bob chat'));
    await act(async () => pending.get('conv-b')!.resolve(unified(convB, 'hi from bob')));
    await act(async () => pending.get('conv-a')!.resolve(unified(convA, 'hi from alice')));
    await flushAsyncUpdates();

    expect(container.querySelector('h3')?.textContent).toBe('Bob chat');
    expect(hasText(container, 'hi from alice')).toBe(false);
    const input = container.querySelector('input[placeholder^="Reply to"]') as HTMLInputElement;
    expect(input.placeholder).toBe('Reply to Bob...');

    // The reply goes to the conversation the box names.
    await act(async () => {
      const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setValue.call(input, 'see you at 5');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await click(button(container, 'Send'));
    expect(mockChannelReply).toHaveBeenCalledWith('conv-b', 'see you at 5');
  });
});
