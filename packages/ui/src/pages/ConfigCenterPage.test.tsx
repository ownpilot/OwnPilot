// @vitest-environment happy-dom

/**
 * ConfigCenterPage smoke test + regressions.
 *
 * Mounts on the Configuration tab, fires its data calls, renders populated and
 * empty states, survives a failing list request. Guards the masked-secret
 * invariant (an untouched secret is never sent back on update). Regression:
 * a save that settles after the user closed or switched the modal must not
 * re-open it or swap it back to the saved service (F1003).
 */

import { act } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, flushAsyncUpdates, hasText, render } from '../test-harness';
import type { ConfigServiceStats, ConfigServiceView } from '../api';
import { ConfigCenterPage } from './ConfigCenterPage';

// ─── Mocks ────────────────────────────────────────────────────────────────

const mockList = vi.fn();
const mockStats = vi.fn();
const mockCategories = vi.fn();
const mockUpdateEntry = vi.fn();

vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api')>();
  return {
    ...actual,
    configServicesApi: {
      ...actual.configServicesApi,
      list: (...a: unknown[]) => mockList(...a),
      stats: (...a: unknown[]) => mockStats(...a),
      categories: (...a: unknown[]) => mockCategories(...a),
      updateEntry: (...a: unknown[]) => mockUpdateEntry(...a),
    },
  };
});

vi.mock('../hooks/useSkipHome', () => ({
  useSkipHome: () => ({ skipHome: false, onSkipHomeChange: () => {} }),
}));

const mockToast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
vi.mock('../components/ToastProvider', () => ({ useToast: () => mockToast }));

vi.mock('../components/ConfirmDialog', () => ({
  useDialog: () => ({
    confirm: vi.fn().mockResolvedValue(true),
    alert: vi.fn(),
    prompt: vi.fn(),
  }),
}));

vi.mock('../components/icons', async () => {
  const { createIconStubs } = await import('../test-harness');
  return createIconStubs();
});

// ─── Fixtures ─────────────────────────────────────────────────────────────

function service(
  name: string,
  displayName: string,
  configSchema: ConfigServiceView['configSchema'],
  entry: { id: string; data: Record<string, unknown>; secretFields: string[] }
): ConfigServiceView {
  return {
    name,
    displayName,
    category: name,
    description: null,
    docsUrl: null,
    configSchema,
    multiEntry: false,
    requiredBy: [],
    isActive: true,
    isConfigured: true,
    entryCount: 1,
    configuredEntryCount: 1,
    entries: [
      {
        id: entry.id,
        serviceName: name,
        label: 'Default',
        data: entry.data,
        isDefault: true,
        isActive: true,
        hasSecrets: entry.secretFields.length > 0,
        secretFields: entry.secretFields,
      },
    ],
  };
}

// The gateway masks secret fields in every response (`abcd...wxyz`).
const smtp = service(
  'smtp',
  'SMTP Mail',
  [
    { name: 'host', label: 'Host', type: 'string' },
    { name: 'password', label: 'Password', type: 'secret' },
  ],
  {
    id: 'e-smtp',
    data: { host: 'smtp.example.com', password: 'abcd...wxyz' },
    secretFields: ['password'],
  }
);
const weather = service('weather', 'Weather', [{ name: 'city', label: 'City', type: 'string' }], {
  id: 'e-weather',
  data: { city: 'Paris' },
  secretFields: [],
});

const stats: ConfigServiceStats = {
  total: 2,
  configured: 2,
  active: 2,
  categories: ['smtp', 'weather'],
  neededByTools: 0,
  neededButUnconfigured: 0,
};

function deferred<T = unknown>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

// ─── Helpers ──────────────────────────────────────────────────────────────

async function mount() {
  const container = render(
    <MemoryRouter initialEntries={['/?tab=config']}>
      <ConfigCenterPage />
    </MemoryRouter>
  );
  await flushAsyncUpdates();
  return container;
}

const modal = () => document.querySelector<HTMLElement>('.fixed.inset-0');
const modalTitle = () => modal()?.querySelector('h3')?.textContent ?? null;

async function click(el: Element | null | undefined) {
  if (!el) throw new Error('element not found');
  await act(async () => (el as HTMLElement).click());
}

function configureButton(c: HTMLElement, displayName: string) {
  const card = Array.from(c.querySelectorAll('h3')).find((h) => h.textContent === displayName)!
    .parentElement!.parentElement!;
  return Array.from(card.querySelectorAll('button')).find((b) =>
    b.textContent?.includes('Configure')
  );
}

const modalButton = (text: string) =>
  Array.from(modal()?.querySelectorAll('button') ?? []).find((b) => b.textContent?.trim() === text);
const closeButton = () => modal()?.querySelector('button[aria-label="Close"]');

const setInputValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
async function type(input: HTMLInputElement, value: string) {
  await act(async () => {
    setInputValue.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

// ─── Tests ────────────────────────────────────────────────────────────────

beforeEach(() => {
  vi.clearAllMocks();
  mockList.mockResolvedValue({ services: [smtp, weather], count: 2 });
  mockStats.mockResolvedValue(stats);
  mockCategories.mockResolvedValue({ categories: ['smtp', 'weather'] });
  mockUpdateEntry.mockResolvedValue({ ...smtp.entries[0] });
});

afterEach(cleanup);

describe('ConfigCenterPage', () => {
  it('fires its data calls and renders the services', async () => {
    const c = await mount();
    expect(mockList).toHaveBeenCalledTimes(1);
    expect(mockStats).toHaveBeenCalledTimes(1);
    expect(mockCategories).toHaveBeenCalledTimes(1);
    expect(hasText(c, 'SMTP Mail')).toBe(true);
    expect(hasText(c, 'Weather')).toBe(true);
    expect(hasText(c, 'Total Services')).toBe(true);
  });

  it('gives every service in the list a key', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    await mount();
    expect(logged.mock.calls.filter(([text]) => String(text).includes('unique "key"'))).toEqual([]);
    logged.mockRestore();
  });

  it('renders the empty state when there are no services', async () => {
    mockList.mockResolvedValue({ services: [], count: 0 });
    const c = await mount();
    expect(hasText(c, 'No services found')).toBe(true);
  });

  it('survives a failing list request', async () => {
    mockList.mockRejectedValue(new Error('gateway unreachable'));
    const c = await mount();
    expect(hasText(c, 'gateway unreachable')).toBe(true);
  });

  it('never sends an untouched masked secret back on update', async () => {
    const c = await mount();
    await click(configureButton(c, 'SMTP Mail'));
    await type(modal()!.querySelector<HTMLInputElement>('#field-host')!, 'mail.example.com');
    await click(modalButton('Save'));
    await flushAsyncUpdates();

    expect(mockUpdateEntry).toHaveBeenCalledWith('smtp', 'e-smtp', {
      data: { host: 'mail.example.com' },
      isActive: true,
    });
    expect(modalTitle()).toBe('SMTP Mail');
  });

  describe('save settling after the modal changed (F1003)', () => {
    it('does not re-open a modal closed while the save was in flight', async () => {
      const pending = deferred();
      mockUpdateEntry.mockReturnValue(pending.promise);
      const c = await mount();
      await click(configureButton(c, 'SMTP Mail'));
      await click(modalButton('Save'));
      await click(closeButton());
      await act(async () => pending.resolve({ ...smtp.entries[0] }));
      await flushAsyncUpdates();

      expect(modalTitle()).toBeNull();
      expect(mockToast.success).toHaveBeenCalledWith('Entry updated');
    });

    it('keeps another service opened meanwhile, with what the user typed', async () => {
      const pending = deferred();
      mockUpdateEntry.mockReturnValue(pending.promise);
      const c = await mount();
      await click(configureButton(c, 'SMTP Mail'));
      await click(modalButton('Save'));
      await click(closeButton());
      await click(configureButton(c, 'Weather'));
      await type(modal()!.querySelector<HTMLInputElement>('#field-city')!, 'Berlin');
      await act(async () => pending.resolve({ ...smtp.entries[0] }));
      await flushAsyncUpdates();

      expect(modalTitle()).toBe('Weather');
      expect(modal()!.querySelector<HTMLInputElement>('#field-city')!.value).toBe('Berlin');
    });

    it('surfaces a failure as a toast once its modal is gone', async () => {
      const pending = deferred();
      mockUpdateEntry.mockReturnValue(pending.promise);
      const c = await mount();
      await click(configureButton(c, 'SMTP Mail'));
      await click(modalButton('Save'));
      await click(closeButton());
      await act(async () => pending.reject(new Error('Invalid fields: host')));
      await flushAsyncUpdates();

      expect(modalTitle()).toBeNull();
      expect(mockToast.error).toHaveBeenCalledWith('Invalid fields: host');
    });
  });
});
