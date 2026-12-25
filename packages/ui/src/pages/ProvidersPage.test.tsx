// @vitest-environment happy-dom

/**
 * ProvidersPage smoke test + regressions.
 *
 * Mounts, fires its list call, renders populated and empty states, survives a failing
 * list request. Regressions:
 * - clearing Base URL / Notes / Plan Name in Edit Provider must send '' — an omitted key
 *   is ignored by the server (COALESCE), so the old value silently survived (F1051);
 * - local-provider cards (type 'local') must not offer the toggle/Edit controls, whose
 *   /providers/:id routes 404 for local ids (F1053).
 */

import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, flushAsyncUpdates, hasText, render } from '../test-harness';
import { ProvidersPage } from './ProvidersPage';

// ─── Mocks ────────────────────────────────────────────────────────────────

const mockList = vi.fn();
const mockGetConfig = vi.fn();
const mockUpdateConfig = vi.fn();
const mockToggle = vi.fn();

vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api')>();
  return {
    ...actual,
    providersApi: {
      ...actual.providersApi,
      list: (...a: unknown[]) => mockList(...a),
      getConfig: (...a: unknown[]) => mockGetConfig(...a),
      updateConfig: (...a: unknown[]) => mockUpdateConfig(...a),
      toggle: (...a: unknown[]) => mockToggle(...a),
    },
  };
});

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

// ─── Fixtures (shapes from gateway routes/providers.ts GET / and GET /:id/config) ──

const FEATURES = {
  streaming: true,
  toolUse: true,
  vision: true,
  jsonMode: true,
  systemMessage: true,
};

const OPENAI = {
  id: 'openai',
  name: 'OpenAI',
  type: 'openai',
  baseUrl: 'https://proxy.example/v1',
  apiKeyEnv: 'OPENAI_API_KEY',
  docsUrl: 'https://platform.openai.com/docs',
  features: FEATURES,
  modelCount: 3,
  isConfigured: true,
  isEnabled: true,
  hasOverride: true,
  billingType: 'subscription',
  subscriptionCostUsd: 20,
  subscriptionPlan: 'Plus',
  configSource: 'database',
  color: '#10a37f',
};

const OLLAMA = {
  id: 'lp-ollama',
  name: 'Ollama',
  type: 'local',
  baseUrl: 'http://localhost:11434',
  apiKeyEnv: '',
  features: { ...FEATURES, vision: false },
  modelCount: 2,
  isConfigured: true,
  isEnabled: true,
  hasOverride: false,
  billingType: 'free',
  configSource: 'database',
  color: '#ffffff',
};

const OPENAI_CONFIG = {
  providerId: 'openai',
  baseConfig: {
    type: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    apiKeyEnv: 'OPENAI_API_KEY',
  },
  userOverride: {
    baseUrl: 'https://proxy.example/v1',
    providerType: 'openai',
    isEnabled: true,
    notes: 'route via corp proxy',
    billingType: 'subscription',
    subscriptionCostUsd: 20,
    subscriptionPlan: 'Plus',
  },
  effectiveConfig: {
    type: 'openai',
    baseUrl: 'https://proxy.example/v1',
    apiKeyEnv: 'OPENAI_API_KEY',
    isEnabled: true,
  },
};

function card(container: HTMLElement, name: string): HTMLElement {
  const h4 = Array.from(container.querySelectorAll('h4')).find((h) => h.textContent === name);
  if (!h4) throw new Error(`card ${name} not rendered`);
  return h4.closest('.rounded-lg.border') as HTMLElement;
}

async function click(el: Element | null | undefined) {
  if (!el) throw new Error('element to click not found');
  await act(async () => {
    (el as HTMLElement).click();
  });
  await flushAsyncUpdates();
  await flushAsyncUpdates();
}

function setValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto =
    el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  act(() => {
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

// ─── Tests ────────────────────────────────────────────────────────────────

describe('ProvidersPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockList.mockResolvedValue({ providers: [OPENAI, OLLAMA], categories: {}, total: 2 });
    mockGetConfig.mockResolvedValue(OPENAI_CONFIG);
    mockUpdateConfig.mockResolvedValue({});
    mockToggle.mockResolvedValue({});
  });

  afterEach(cleanup);

  it('mounts, fires its list call and renders providers', async () => {
    const container = render(<ProvidersPage />);
    await flushAsyncUpdates();

    expect(mockList).toHaveBeenCalledTimes(1);
    expect(hasText(container, 'OpenAI')).toBe(true);
    expect(hasText(container, 'Ollama')).toBe(true);
    expect(container.textContent).toContain('Configured Providers (2)');
    expect(hasText(card(container, 'OpenAI'), 'Subscription')).toBe(true);
  });

  it('renders the empty state', async () => {
    mockList.mockResolvedValue({ providers: [], categories: {}, total: 0 });
    const container = render(<ProvidersPage />);
    await flushAsyncUpdates();

    expect(hasText(container, 'No providers match your search.')).toBe(true);
  });

  it('survives a failing list request', async () => {
    mockList.mockRejectedValue(new Error('boom'));
    const container = render(<ProvidersPage />);
    await flushAsyncUpdates();

    expect(hasText(container, 'Failed to load providers')).toBe(true);
  });

  it('sends cleared Base URL / Notes / Plan Name as empty strings (F1051)', async () => {
    const container = render(<ProvidersPage />);
    await flushAsyncUpdates();
    await click(card(container, 'OpenAI').querySelector('button[title="Edit provider settings"]'));

    setValue(
      container.querySelector(
        'input[placeholder="https://api.example.com/v1"]'
      ) as HTMLInputElement,
      ''
    );
    setValue(container.querySelector('textarea') as HTMLTextAreaElement, '');
    setValue(
      container.querySelector('input[placeholder="e.g. ChatGPT Plus"]') as HTMLInputElement,
      ''
    );
    await click(
      Array.from(container.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('Save Changes')
      )
    );

    expect(mockUpdateConfig).toHaveBeenCalledTimes(1);
    expect(mockUpdateConfig).toHaveBeenCalledWith(
      'openai',
      expect.objectContaining({
        baseUrl: '',
        notes: '',
        subscriptionPlan: '',
        billingType: 'subscription',
        subscriptionCostUsd: 20,
      })
    );
  });

  it('saving untouched fields sends the stored values back unchanged (F1051)', async () => {
    const container = render(<ProvidersPage />);
    await flushAsyncUpdates();
    await click(card(container, 'OpenAI').querySelector('button[title="Edit provider settings"]'));
    await click(
      Array.from(container.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('Save Changes')
      )
    );

    expect(mockUpdateConfig).toHaveBeenCalledWith(
      'openai',
      expect.objectContaining({
        baseUrl: 'https://proxy.example/v1',
        notes: 'route via corp proxy',
        subscriptionPlan: 'Plus',
      })
    );
  });

  it('local-provider cards offer no /providers toggle or Edit (F1053)', async () => {
    const container = render(<ProvidersPage />);
    await flushAsyncUpdates();
    const local = card(container, 'Ollama');

    expect(local.querySelector('button[title^="Enabled"]')).toBeNull();
    expect(local.querySelector('button[title="Edit provider settings"]')).toBeNull();
    expect(hasText(local, 'Managed in AI Models')).toBe(true);

    const builtin = card(container, 'OpenAI');
    await click(builtin.querySelector('button[title^="Enabled"]'));
    expect(mockToggle).toHaveBeenCalledWith('openai', false);
    expect(mockToggle).not.toHaveBeenCalledWith('lp-ollama', expect.anything());
  });
});
