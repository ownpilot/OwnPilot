// @vitest-environment happy-dom

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act } from 'react';
import { cleanup, flushAsyncUpdates, render } from '../test-harness';
import { StatsPanel } from './StatsPanel';

vi.mock('../hooks/useWebSocket', () => ({
  useGateway: () => ({ status: 'connected', subscribe: () => () => {} }),
}));
vi.mock('../hooks/usePageContext', () => ({ usePageContext: () => ({ context: {} }) }));
vi.mock('../hooks/usePageCopilotContext', () => ({
  usePageCopilotContext: () => ({ config: undefined }),
}));
vi.mock('../hooks/useSidebarChat', () => ({
  useSidebarChat: () => ({
    messages: [],
    isStreaming: false,
    streamingContent: '',
    provider: '',
    model: '',
    sendMessage: vi.fn(),
    setContext: vi.fn(),
    setProvider: vi.fn(),
    setModel: vi.fn(),
    cancelStream: vi.fn(),
  }),
}));
vi.mock('./stats/ContextBanner', () => ({ ContextBanner: () => null }));
vi.mock('../api', async (importOriginal) => {
  const down = () => Promise.reject(new Error('offline'));
  return {
    ...(await importOriginal<typeof import('../api')>()),
    summaryApi: { get: down },
    costsApi: { usage: down },
    providersApi: { list: down },
    modelsApi: { list: down },
  };
});

beforeEach(() => localStorage.clear());
afterEach(cleanup);

it('keeps the typed text while the other tab is open', async () => {
  const container = render(<StatsPanel isCollapsed={false} onToggle={() => {}} />);
  const open = async (tab: string) => {
    await act(async () => container.querySelector<HTMLElement>(`[data-testid="${tab}"]`)!.click());
    await flushAsyncUpdates();
  };
  const field = () =>
    container.querySelector<HTMLTextAreaElement>('textarea[data-testid="chat-input"]');

  await open('chat-tab');
  await act(async () => {
    const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
    set.call(field(), 'half a question');
    field()!.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await open('stats-tab');
  expect(field()).toBeNull();
  await open('chat-tab');
  expect(field()!.value).toBe('half a question');
});
