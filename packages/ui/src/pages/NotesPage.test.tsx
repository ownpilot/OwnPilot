// @vitest-environment happy-dom

/**
 * NotesPage smoke test + regressions (round 101).
 *
 * F1010: clearing a note's category sent `category: undefined` (dropped by
 * JSON; NotesRepository.update skips undefined), so the category stuck. It is
 * now sent as ''.
 * F1015: an older, slower search response overwrote the newer one.
 *
 * GET /notes returns a bare array (routes/personal-data.ts).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { MemoryRouter } from 'react-router';
import { cleanup, flushAsyncUpdates, hasText, render } from '../test-harness';
import type { Note } from '../api';
import { NotesPage } from './NotesPage';

const mockList = vi.fn();
const mockUpdate = vi.fn();
const mockUnsubscribe = vi.fn();
const mockSubscribe = vi.fn((..._a: unknown[]) => mockUnsubscribe);

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  notesApi: {
    list: (...a: unknown[]) => mockList(...a),
    update: (...a: unknown[]) => mockUpdate(...a),
    create: vi.fn(),
    delete: vi.fn(),
    pin: vi.fn(),
  },
}));
vi.mock('../hooks', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useDebouncedValue: (v: unknown) => v,
}));
vi.mock('../hooks/useWebSocket', () => ({
  useGateway: () => ({ subscribe: mockSubscribe }),
}));

vi.mock('../components/ConfirmDialog', () => ({ useDialog: () => ({ confirm: vi.fn() }) }));
vi.mock('../components/ToastProvider', () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn() }),
}));
vi.mock('../components/icons', async () => {
  const { createIconStubs } = await import('../test-harness');
  return createIconStubs();
});

const note = (id: string, title: string, extra: Partial<Note> = {}): Note => ({
  id,
  title,
  content: `${title} body`,
  contentType: 'text',
  tags: [],
  isPinned: false,
  isArchived: false,
  createdAt: '2026-10-01T10:00:00.000Z',
  updatedAt: '2026-10-01T10:00:00.000Z',
  ...extra,
});

let container: HTMLElement;

async function mount(entry = '/notes?tab=notes'): Promise<void> {
  container = render(
    createElement(MemoryRouter, { initialEntries: [entry] }, createElement(NotesPage))
  );
  await flushAsyncUpdates();
}

function setValue(el: Element, value: string): void {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});
afterEach(cleanup);

describe('NotesPage', () => {
  it.each(['/notes', '/notes?tab=home', '/notes?tab=unknown'])(
    'opens the notes list directly at %s',
    async (entry) => {
      mockList.mockResolvedValue([note('n1', 'Meeting notes')]);
      await mount(entry);
      expect(hasText(container, 'Meeting notes')).toBe(true);
      expect(container.querySelector('input[placeholder="Search notes..."]')).not.toBeNull();
      expect(
        Array.from(container.querySelectorAll('button')).some(
          (button) => button.textContent === 'Home'
        )
      ).toBe(false);
    }
  );

  it('fetches notes and renders pinned and other sections', async () => {
    mockList.mockResolvedValue([
      note('n1', 'Groceries', { isPinned: true, category: 'home' }),
      note('n2', 'Ideas'),
    ]);
    await mount();
    expect(mockList).toHaveBeenCalledWith({});
    expect(hasText(container, 'Pinned')).toBe(true);
    expect(hasText(container, 'Groceries')).toBe(true);
    expect(hasText(container, 'Ideas')).toBe(true);
    expect(container.textContent).toContain('2 notes');
  });

  it('renders the empty state', async () => {
    mockList.mockResolvedValue([]);
    await mount();
    expect(hasText(container, 'No notes yet')).toBe(true);
  });

  it('survives a failing API', async () => {
    mockList.mockRejectedValue(new Error('gateway down'));
    await mount();
    expect(hasText(container, 'Failed to load notes')).toBe(true);
  });

  it('unsubscribes from data:changed on unmount', async () => {
    mockList.mockResolvedValue([]);
    await mount();
    cleanup();
    expect(mockUnsubscribe).toHaveBeenCalled();
  });

  it('F1010: clearing the category in the edit dialog sends an empty string', async () => {
    mockList.mockResolvedValue([note('n1', 'Groceries', { category: 'home' })]);
    mockUpdate.mockResolvedValue({});
    await mount();
    const card = Array.from(container.querySelectorAll('[role="button"]')).find((e) =>
      (e.textContent ?? '').includes('Groceries')
    ) as HTMLElement;
    act(() => card.click());
    setValue(container.querySelector('input[placeholder="Category..."]')!, '');
    await act(async () => {
      container
        .querySelector('form')!
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await flushAsyncUpdates();
    expect(mockUpdate.mock.calls[0]![0]).toBe('n1');
    expect(JSON.parse(JSON.stringify(mockUpdate.mock.calls[0]![1]))).toEqual({
      title: 'Groceries',
      content: 'Groceries body',
      category: '',
    });
  });

  it('F1015: an older search response landing last does not replace newer results', async () => {
    const pending = new Map<string, (v: Note[]) => void>();
    mockList.mockImplementation(
      (p: Record<string, string>) =>
        new Promise((resolve) => pending.set(p.search ?? '', resolve as (v: Note[]) => void))
    );
    await mount();
    await act(async () => pending.get('')!([note('n1', 'Grammar'), note('n2', 'Groceries')]));
    const input = container.querySelector('input[placeholder="Search notes..."]')!;
    setValue(input, 'gr');
    setValue(input, 'gro');
    await flushAsyncUpdates();
    await act(async () => pending.get('gro')!([note('n2', 'Groceries')]));
    await act(async () => pending.get('gr')!([note('n1', 'Grammar'), note('n2', 'Groceries')]));
    await flushAsyncUpdates();
    expect(hasText(container, 'Groceries')).toBe(true);
    expect(hasText(container, 'Grammar')).toBe(false);
  });
});
