// @vitest-environment happy-dom

/**
 * EventMonitorPage smoke + regression tests.
 *
 * The page has no REST calls; its data source is the EventBusBridge over the
 * shared WebSocket. Covers: auto-subscribe on connect, rendering live events,
 * the empty state, a rejected subscribe, and the server-side subscription
 * lifecycle — patterns are replayed on reconnect (a new WS session has none)
 * and released on unmount (the gateway otherwise keeps pushing every '**'
 * event to the browser after the page is gone). Also: the evt/s figure keeps
 * updating once the 500-event buffer is full.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { cleanup, hasText, render } from '../test-harness';
import { EventMonitorPage } from './EventMonitorPage';

// ─── Mocks ────────────────────────────────────────────────────────────────

const gw = vi.hoisted(() => {
  const handlers = new Map<string, Set<(d: unknown) => void>>();
  return {
    status: 'connected' as string,
    handlers,
    send: vi.fn(),
    subscribe: (event: string, h: (d: unknown) => void) => {
      if (!handlers.has(event)) handlers.set(event, new Set());
      handlers.get(event)!.add(h);
      return () => handlers.get(event)?.delete(h);
    },
    emit(event: string, data: unknown) {
      for (const h of handlers.get(event) ?? []) h(data);
    },
  };
});
vi.mock('../hooks/useWebSocket', () => ({
  useGateway: () => ({ send: gw.send, subscribe: gw.subscribe, status: gw.status }),
}));

const mockToast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
vi.mock('../components/ToastProvider', () => ({ useToast: () => mockToast }));

vi.mock('../components/icons', async () => {
  const { createIconStubs } = await import('../test-harness');
  return createIconStubs();
});

// ─── Helpers ──────────────────────────────────────────────────────────────

const T0 = new Date('2026-10-09T12:00:00Z').getTime();
let container: HTMLElement;

const button = (text: string) =>
  Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.trim() === text);
async function click(el: Element | null | undefined) {
  if (!el) throw new Error('element not found');
  await act(async () => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
}
async function emit(event: string, data: unknown) {
  await act(async () => gw.emit(event, data));
}
async function advance(ms: number) {
  await act(async () => {
    vi.advanceTimersByTime(ms);
  });
}
async function mountMonitor() {
  container = render(<EventMonitorPage />);
  await advance(600); // auto-subscribe delay
}
const sent = (type: string) =>
  gw.send.mock.calls.filter((c) => c[0] === type).map((c) => (c[1] as { pattern: string }).pattern);
const message = (type: string) => ({
  type,
  source: 'test',
  data: { ok: true },
  timestamp: new Date().toISOString(),
});

// ─── Tests ────────────────────────────────────────────────────────────────

describe('EventMonitorPage', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(T0);
    vi.clearAllMocks();
    gw.handlers.clear();
    gw.status = 'connected';
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('auto-subscribes to the default pattern and renders live events', async () => {
    await mountMonitor();
    expect(sent('event:subscribe')).toEqual(['**']);
    await emit('event:subscribed', { pattern: '**', success: true });
    await emit('event:message', message('agent.started'));
    expect(hasText(container, 'agent.started')).toBe(true);
  });

  it('renders the empty state before any event arrives', async () => {
    await mountMonitor();
    expect(hasText(container, 'Waiting for events...')).toBe(true);
    expect(hasText(container, 'No subscriptions yet')).toBe(true);
  });

  it('surfaces a rejected subscribe', async () => {
    await mountMonitor();
    await emit('event:subscribed', { pattern: '**', success: false, error: 'limit reached' });
    expect(mockToast.error).toHaveBeenCalledWith('Subscribe failed: limit reached');
  });

  it('replays every held pattern after a reconnect', async () => {
    await mountMonitor();
    await emit('event:subscribed', { pattern: '**', success: true });
    await click(button('agent.*'));
    await emit('event:subscribed', { pattern: 'agent.*', success: true });
    gw.send.mockClear();

    // Drop and restore the connection. Pause/Resume are just a way to make the
    // page re-render so it reads the new status from the gateway hook.
    gw.status = 'disconnected';
    await click(button('Pause'));
    gw.status = 'connected';
    await click(button('Resume'));
    await advance(600);

    expect(sent('event:subscribe').sort()).toEqual(['**', 'agent.*']);
  });

  it('subscribes although the page before it was just released', async () => {
    container = render(<EventMonitorPage />);
    await emit('event:unsubscribed', { pattern: '**' });
    await advance(600);
    expect(sent('event:subscribe')).toEqual(['**']);
  });

  it('does not ask again for a pattern that was removed', async () => {
    await mountMonitor();
    await emit('event:subscribed', { pattern: '**', success: true });
    await click(container.querySelector('[aria-label="Unsubscribe from **"]'));
    await emit('event:unsubscribed', { pattern: '**' });
    gw.send.mockClear();
    gw.status = 'disconnected';
    await click(button('Pause'));
    gw.status = 'connected';
    await click(button('Resume'));
    await advance(600);
    expect(sent('event:subscribe')).toEqual([]);
  });

  it('releases its server-side subscriptions on unmount', async () => {
    await mountMonitor();
    await emit('event:subscribed', { pattern: '**', success: true });
    await click(button('agent.*'));
    await emit('event:subscribed', { pattern: 'agent.*', success: true });
    gw.send.mockClear();
    cleanup();
    expect(sent('event:unsubscribe').sort()).toEqual(['**', 'agent.*']);
  });

  it('shows the opened event in place of the stream on a phone, with a way back', async () => {
    await mountMonitor();
    await emit('event:message', message('agent.started'));
    const stream = () =>
      container.querySelector('input[placeholder^="Filter"]')!.closest('.md\\:flex')!;
    expect(stream().classList.contains('hidden')).toBe(false);
    await click([...container.querySelectorAll('button')].find((b) => hasText(b, 'agent.started')));
    expect(hasText(container, 'Event Detail')).toBe(true);
    expect(stream().classList.contains('hidden')).toBe(true);
    await click(container.querySelector('[aria-label="Close the event"]'));
    expect(stream().classList.contains('hidden')).toBe(false);
  });

  it('keeps the evt/s figure live once the event buffer is full', async () => {
    await mountMonitor();
    await act(async () => {
      for (let i = 0; i < 500; i++) gw.emit('event:message', message('agent.tick'));
    });
    expect(container.textContent).toContain('50.0 evt/s');
    vi.setSystemTime(T0 + 60_000);
    await act(async () => {
      for (let i = 0; i < 10; i++) gw.emit('event:message', message('agent.tick'));
    });
    expect(container.textContent).toContain('1.0 evt/s');
  });
});
