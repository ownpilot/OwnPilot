// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { cleanup, flushAsyncUpdates, hasText, render } from '../test-harness';
import type { Capture } from '../api';
import { CapturesPage } from './CapturesPage';

const inbox = vi.fn();
const process = vi.fn();
const remove = vi.fn();
const confirm = vi.fn();
const unsubscribe = vi.fn();
const toast = { success: vi.fn(), error: vi.fn() };
const subscribe = () => unsubscribe;

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  capturesApi: {
    inbox: () => inbox(),
    process: (...a: unknown[]) => process(...a),
    delete: (...a: unknown[]) => remove(...a),
    create: vi.fn(),
  },
}));
vi.mock('../hooks/useWebSocket', () => ({ useGateway: () => ({ subscribe }) }));
vi.mock('../components/ConfirmDialog', () => ({ useDialog: () => ({ confirm }) }));
vi.mock('../components/ToastProvider', () => ({ useToast: () => toast }));
vi.mock('../components/icons', async () => {
  const { createIconStubs } = await import('../test-harness');
  return createIconStubs();
});

const capture = (id: string, content: string, extra: Partial<Capture> = {}): Capture => ({
  id,
  content,
  type: 'thought',
  tags: [],
  processed: false,
  createdAt: '2026-10-01T10:00:00.000Z',
  ...extra,
});

let container: HTMLElement;

async function mount(): Promise<void> {
  container = render(createElement(CapturesPage));
  await flushAsyncUpdates();
}

const buttons = (label: string) =>
  Array.from(container.querySelectorAll<HTMLButtonElement>(`button[aria-label="${label}"]`));

async function click(button: HTMLButtonElement): Promise<void> {
  act(() => button.click());
  await flushAsyncUpdates();
}

beforeEach(() => {
  vi.clearAllMocks();
  inbox.mockResolvedValue({
    inbox: [
      capture('c1', 'Buy milk', { tags: ['home'] }),
      capture('c2', 'Read https://example.com', { type: 'link', url: 'https://example.com' }),
    ],
    totalUnprocessed: 2,
  });
});
afterEach(cleanup);

describe('CapturesPage', () => {
  it('shows the captures, and a bookmark button only for a link', async () => {
    await mount();
    expect(hasText(container, 'Buy milk')).toBe(true);
    expect(container.textContent).toContain('2 to sort');
    expect(buttons('Save as a task')).toHaveLength(2);
    expect(buttons('Save as a bookmark')).toHaveLength(1);
  });

  it('turns a capture into a task and loads the list again', async () => {
    process.mockResolvedValue({});
    await mount();
    await click(buttons('Save as a task')[0]!);
    expect(process).toHaveBeenCalledWith('c1', 'task');
    expect(toast.success).toHaveBeenCalledWith('Saved as a task');
    expect(inbox).toHaveBeenCalledTimes(2);
  });

  it('reports no success when it fails, and the buttons work again', async () => {
    process.mockRejectedValue(new Error('no'));
    await mount();
    await click(buttons('Save as a note')[0]!);
    expect(toast.success).not.toHaveBeenCalled();
    expect(buttons('Save as a note')[0]!.disabled).toBe(false);
  });

  it('deletes only after a yes', async () => {
    await mount();
    confirm.mockResolvedValueOnce(false);
    await click(buttons('Delete capture')[0]!);
    expect(remove).not.toHaveBeenCalled();
    confirm.mockResolvedValueOnce(true);
    await click(buttons('Delete capture')[0]!);
    expect(remove).toHaveBeenCalledWith('c1');
  });

  it('says how many are shown when there are more', async () => {
    inbox.mockResolvedValue({ inbox: [capture('c1', 'One')], totalUnprocessed: 70 });
    await mount();
    expect(container.textContent).toContain('70 to sort, the newest 1 are shown');
  });

  it('shows the empty state', async () => {
    inbox.mockResolvedValue({ inbox: [], totalUnprocessed: 0 });
    await mount();
    expect(hasText(container, 'Nothing to sort')).toBe(true);
  });

  it('survives a failing API', async () => {
    inbox.mockRejectedValue(new Error('gateway down'));
    await mount();
    expect(hasText(container, 'Failed to load captures')).toBe(true);
  });

  it('ends its subscription', async () => {
    await mount();
    cleanup();
    expect(unsubscribe).toHaveBeenCalled();
  });
});
