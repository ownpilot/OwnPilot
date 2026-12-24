// @vitest-environment happy-dom

/**
 * MemoriesPage smoke test + regressions (round 101).
 *
 * F1011: the search box sent `?query=` to GET /memories, which has no search
 * parameter — searching returned the unfiltered list. Search now calls
 * GET /memories/search?q=.
 * F1012: GET /memories defaults to 20 rows; the page showed only those and
 * printed the page size as the total. It now asks for the route max (100) and
 * shows the server's `total`.
 * F1013: PATCH /memories/:id has no `type` field (zod strips it), so a type
 * change in the edit dialog was silently discarded. The type select is now
 * read-only when editing and the edit body carries content/importance only.
 * F1015: an older, slower search response overwrote the newer one.
 *
 * Wire shapes: GET /memories -> { memories, total }; GET /memories/search ->
 * { query, mode, memories, count }.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { MemoryRouter } from 'react-router';
import { cleanup, flushAsyncUpdates, hasText, render } from '../test-harness';
import type { Memory } from '../api';
import { MemoriesPage } from './MemoriesPage';

const mockList = vi.fn();
const mockSearch = vi.fn();
const mockUpdate = vi.fn();
const mockUnsubscribe = vi.fn();
const mockSubscribe = vi.fn((..._a: unknown[]) => mockUnsubscribe);

vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    memoriesApi: {
      list: (...a: unknown[]) => mockList(...a),
      update: (...a: unknown[]) => mockUpdate(...a),
      create: vi.fn(),
      delete: vi.fn(),
    },
    apiClient: {
      ...(actual.apiClient as object),
      get: (...a: unknown[]) => mockSearch(...a),
    },
  };
});
vi.mock('../hooks', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useDebouncedValue: (v: unknown) => v,
}));
vi.mock('../hooks/useWebSocket', () => ({
  useGateway: () => ({ subscribe: mockSubscribe }),
}));
vi.mock('../hooks/useSkipHome', () => ({
  useSkipHome: () => ({ skipHome: false, onSkipHomeChange: vi.fn() }),
}));
vi.mock('../components/ConfirmDialog', () => ({ useDialog: () => ({ confirm: vi.fn() }) }));
vi.mock('../components/ToastProvider', () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn() }),
}));
vi.mock('../components/icons', async () => {
  const { createIconStubs } = await import('../test-harness');
  return createIconStubs();
});

const memory = (id: string, content: string, type: Memory['type'] = 'fact'): Memory => ({
  id,
  type,
  content,
  importance: 0.5,
  createdAt: '2026-10-01T10:00:00.000Z',
  updatedAt: '2026-10-01T10:00:00.000Z',
});

let container: HTMLElement;

async function mount(): Promise<void> {
  container = render(
    createElement(
      MemoryRouter,
      { initialEntries: ['/memories?tab=memories'] },
      createElement(MemoriesPage)
    )
  );
  await flushAsyncUpdates();
}

function setValue(el: Element, value: string, event = 'input'): void {
  act(() => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event(event, { bubbles: true }));
  });
}

const header = () => container.querySelector('header p')?.textContent ?? '';

beforeEach(() => {
  vi.clearAllMocks();
});
afterEach(cleanup);

describe('MemoriesPage', () => {
  it('fetches memories with the route max limit and renders them', async () => {
    mockList.mockResolvedValue({ memories: [memory('m1', 'Likes tea')], total: 1 });
    await mount();
    expect(mockList).toHaveBeenCalledWith({ limit: '100' });
    expect(hasText(container, 'Likes tea')).toBe(true);
  });

  it('renders the empty state', async () => {
    mockList.mockResolvedValue({ memories: [], total: 0 });
    await mount();
    expect(hasText(container, 'No memories yet')).toBe(true);
  });

  it('survives a failing API', async () => {
    mockList.mockRejectedValue(new Error('gateway down'));
    await mount();
    expect(hasText(container, 'Failed to load memories')).toBe(true);
  });

  it('unsubscribes from data:changed on unmount', async () => {
    mockList.mockResolvedValue({ memories: [], total: 0 });
    await mount();
    cleanup();
    expect(mockUnsubscribe).toHaveBeenCalled();
  });

  it('F1011: searching calls /memories/search with q and shows its results', async () => {
    mockList.mockResolvedValue({
      memories: [memory('m1', 'Likes tea'), memory('m2', 'Lives in Berlin')],
      total: 2,
    });
    mockSearch.mockResolvedValue({
      query: 'Berlin',
      mode: 'hybrid',
      memories: [memory('m2', 'Lives in Berlin')],
      count: 1,
    });
    await mount();
    setValue(container.querySelector('input[placeholder="Search memories..."]')!, 'Berlin');
    await flushAsyncUpdates();
    expect(mockSearch).toHaveBeenCalledWith('/memories/search', {
      params: { limit: '100', q: 'Berlin' },
    });
    expect(hasText(container, 'Lives in Berlin')).toBe(true);
    expect(hasText(container, 'Likes tea')).toBe(false);
  });

  it('F1012: the header shows the server total, not the page size', async () => {
    const page = Array.from({ length: 100 }, (_, i) => memory(`m${i}`, `Memory ${i}`));
    mockList.mockResolvedValue({ memories: page, total: 150 });
    await mount();
    expect(header()).toContain('150 total (showing 100)');
  });

  it('F1013: the edit dialog does not offer a type change and PATCHes content/importance only', async () => {
    mockList.mockResolvedValue({ memories: [memory('m1', 'Prefers dark mode')], total: 1 });
    mockUpdate.mockResolvedValue({});
    await mount();
    const card = Array.from(container.querySelectorAll('div.cursor-pointer')).find((e) =>
      (e.textContent ?? '').includes('Prefers dark mode')
    ) as HTMLElement;
    act(() => card.click());
    const typeSelect = Array.from(container.querySelectorAll('select')).find(
      (s) => s.getAttribute('aria-label') !== 'Filter by memory type'
    )!;
    expect(typeSelect.disabled).toBe(true);
    setValue(container.querySelector('textarea')!, 'Prefers light mode');
    const forms = container.querySelectorAll('form');
    await act(async () => {
      forms[forms.length - 1]!.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
      );
    });
    await flushAsyncUpdates();
    expect(mockUpdate).toHaveBeenCalledWith('m1', {
      content: 'Prefers light mode',
      importance: 0.5,
    });
  });

  it('F1015: an older search response landing last does not replace newer results', async () => {
    mockList.mockResolvedValue({ memories: [], total: 0 });
    const pending = new Map<string, (v: unknown) => void>();
    mockSearch.mockImplementation(
      (_path: string, opts: { params: Record<string, string> }) =>
        new Promise((resolve) => pending.set(opts.params.q!, resolve))
    );
    await mount();
    const input = container.querySelector('input[placeholder="Search memories..."]')!;
    setValue(input, 'Ber');
    setValue(input, 'Berl');
    await flushAsyncUpdates();
    await act(async () => pending.get('Berl')!({ memories: [memory('m1', 'Berlin flat')] }));
    await act(async () =>
      pending.get('Ber')!({ memories: [memory('m1', 'Berlin flat'), memory('m2', 'Bern trip')] })
    );
    await flushAsyncUpdates();
    expect(hasText(container, 'Berlin flat')).toBe(true);
    expect(hasText(container, 'Bern trip')).toBe(false);
  });
});
