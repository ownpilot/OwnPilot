// @vitest-environment happy-dom

/**
 * ContactsPage smoke test + regressions (round 101).
 *
 * F1010: the edit dialog built its PATCH body with `field.trim() || undefined`.
 * JSON drops undefined and ContactsRepository.update skips undefined fields, so
 * emptying a contact's phone/email/... toasted "Contact updated" while the old
 * value stayed. Cleared fields are now sent as ''.
 * F1015: an older, slower search response overwrote the newer one.
 *
 * GET /contacts returns a bare array (routes/personal-data.ts).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { MemoryRouter } from 'react-router';
import { cleanup, flushAsyncUpdates, hasText, render } from '../test-harness';
import type { Contact } from '../api';
import { ContactsPage } from './ContactsPage';

const mockList = vi.fn();
const mockUpdate = vi.fn();
const mockCreate = vi.fn();
const mockUnsubscribe = vi.fn();
const mockSubscribe = vi.fn((..._a: unknown[]) => mockUnsubscribe);

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  contactsApi: {
    list: (...a: unknown[]) => mockList(...a),
    update: (...a: unknown[]) => mockUpdate(...a),
    create: (...a: unknown[]) => mockCreate(...a),
    delete: vi.fn(),
    favorite: vi.fn(),
  },
}));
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

const ts = { createdAt: '2026-10-01T10:00:00.000Z', updatedAt: '2026-10-01T10:00:00.000Z' };
const ADA: Contact = {
  id: 'c1',
  name: 'Ada Lovelace',
  email: 'ada@example.com',
  phone: '+1 555 0100',
  company: 'Acme',
  tags: [],
  isFavorite: false,
  ...ts,
};
const contact = (id: string, name: string): Contact => ({
  id,
  name,
  tags: [],
  isFavorite: false,
  ...ts,
});

let container: HTMLElement;

async function mount(): Promise<void> {
  container = render(
    createElement(
      MemoryRouter,
      { initialEntries: ['/contacts?tab=contacts'] },
      createElement(ContactsPage)
    )
  );
  await flushAsyncUpdates();
}

function setValue(el: Element, value: string): void {
  const proto =
    el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  act(() => {
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});
afterEach(cleanup);

describe('ContactsPage', () => {
  it('fetches contacts and renders them', async () => {
    mockList.mockResolvedValue([ADA]);
    await mount();
    expect(mockList).toHaveBeenCalledWith({});
    expect(hasText(container, 'Ada Lovelace')).toBe(true);
    expect(hasText(container, 'ada@example.com')).toBe(true);
  });

  it('renders the empty state', async () => {
    mockList.mockResolvedValue([]);
    await mount();
    expect(hasText(container, 'No contacts yet')).toBe(true);
  });

  it('survives a failing API', async () => {
    mockList.mockRejectedValue(new Error('gateway down'));
    await mount();
    expect(hasText(container, 'Failed to load contacts')).toBe(true);
    expect(hasText(container, 'gateway down')).toBe(true);
  });

  it('unsubscribes from data:changed on unmount', async () => {
    mockList.mockResolvedValue([]);
    await mount();
    expect(mockSubscribe).toHaveBeenCalledWith('data:changed', expect.any(Function));
    cleanup();
    expect(mockUnsubscribe).toHaveBeenCalled();
  });

  it('F1010: clearing phone and email in the edit dialog sends empty strings', async () => {
    mockList.mockResolvedValue([ADA]);
    mockUpdate.mockResolvedValue({});
    await mount();
    const open = Array.from(container.querySelectorAll('[role="button"]')).find((e) =>
      (e.textContent ?? '').includes('Ada Lovelace')
    ) as HTMLElement;
    act(() => open.click());
    setValue(container.querySelector('input[type="tel"]')!, '');
    setValue(container.querySelector('input[type="email"]')!, '   ');
    await act(async () => {
      container
        .querySelector('form')!
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await flushAsyncUpdates();
    const body = JSON.parse(JSON.stringify(mockUpdate.mock.calls[0]![1]));
    expect(mockUpdate.mock.calls[0]![0]).toBe('c1');
    // '' survives JSON (undefined would be dropped and the server keeps the old value);
    // untouched values are re-sent, never-set ones are not invented.
    expect(body).toEqual({
      name: 'Ada Lovelace',
      email: '',
      phone: '',
      company: 'Acme',
      isFavorite: false,
    });
  });

  it('F1015: an older search response landing last does not replace newer results', async () => {
    const pending = new Map<string, (v: Contact[]) => void>();
    mockList.mockImplementation(
      (p: Record<string, string>) =>
        new Promise((resolve) => pending.set(p.search ?? '', resolve as (v: Contact[]) => void))
    );
    await mount();
    await act(async () => pending.get('')!([contact('c1', 'Ada'), contact('c2', 'Alan')]));
    const input = container.querySelector('input[placeholder="Search contacts..."]')!;
    setValue(input, 'a');
    setValue(input, 'al');
    await flushAsyncUpdates();
    await act(async () => pending.get('al')!([contact('c2', 'Alan')]));
    await act(async () => pending.get('a')!([contact('c1', 'Ada'), contact('c2', 'Alan')]));
    await flushAsyncUpdates();
    expect(hasText(container, 'Alan')).toBe(true);
    expect(hasText(container, 'Ada')).toBe(false);
  });
});
