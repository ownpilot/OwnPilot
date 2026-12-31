// @vitest-environment happy-dom

/**
 * ApiKeysPage smoke test + regressions.
 *
 * Mounts on the API Keys tab, fires its data calls, renders populated and empty
 * states, survives a failing load. Regressions: a superseded default-provider
 * change must not persist its model after the newer one, and a failed change
 * rolls the select back (F1000); pasted keys are trimmed before saving (F1001);
 * a save reconciles only the keys it actually persisted (F1002).
 */

import { act } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, flushAsyncUpdates, hasText, render } from '../test-harness';
import type { ModelsData, SettingsData } from '../types';
import { ApiKeysPage } from './ApiKeysPage';

// ─── Mocks ────────────────────────────────────────────────────────────────

const mockSettingsGet = vi.fn();
const mockSaveApiKey = vi.fn();
const mockSetDefaultProvider = vi.fn();
const mockSetDefaultModel = vi.fn();
const mockProvidersList = vi.fn();
const mockCategories = vi.fn();
const mockModelsList = vi.fn();

vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api')>();
  return {
    ...actual,
    settingsApi: {
      ...actual.settingsApi,
      get: (...a: unknown[]) => mockSettingsGet(...a),
      saveApiKey: (...a: unknown[]) => mockSaveApiKey(...a),
      setDefaultProvider: (...a: unknown[]) => mockSetDefaultProvider(...a),
      setDefaultModel: (...a: unknown[]) => mockSetDefaultModel(...a),
      deleteApiKey: vi.fn().mockResolvedValue(undefined),
    },
    providersApi: {
      ...actual.providersApi,
      list: (...a: unknown[]) => mockProvidersList(...a),
      categories: (...a: unknown[]) => mockCategories(...a),
    },
    modelsApi: { ...actual.modelsApi, list: (...a: unknown[]) => mockModelsList(...a) },
  };
});

vi.mock('./auth/ProviderAuthPanel', () => ({
  ProviderAuthPanel: () => <div>Provider sign-in options</div>,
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

function settings(overrides: Partial<SettingsData> = {}): SettingsData {
  return {
    configuredProviders: ['openai', 'anthropic', 'google'],
    localProviders: [],
    demoMode: false,
    availableProviders: [],
    defaultProvider: 'openai',
    defaultModel: 'gpt-4o',
    ...overrides,
  };
}

const providers = {
  providers: [
    { id: 'openai', name: 'OpenAI', apiKeyEnv: 'OPENAI_API_KEY' },
    { id: 'anthropic', name: 'Anthropic', apiKeyEnv: 'ANTHROPIC_API_KEY' },
    { id: 'google', name: 'Google', apiKeyEnv: 'GOOGLE_API_KEY' },
  ],
  total: 3,
};

const models: ModelsData = {
  models: [
    { id: 'gpt-4o', name: 'GPT-4o', provider: 'openai' },
    { id: 'claude-x', name: 'Claude X', provider: 'anthropic' },
    { id: 'gemini-x', name: 'Gemini X', provider: 'google' },
  ],
  configuredProviders: ['openai', 'anthropic', 'google'],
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

async function mount(entry = '/?tab=keys') {
  const container = render(
    <MemoryRouter initialEntries={[entry]}>
      <ApiKeysPage />
    </MemoryRouter>
  );
  await flushAsyncUpdates();
  return container;
}

const selects = (c: HTMLElement) => Array.from(c.querySelectorAll('select'));
const keyInputs = (c: HTMLElement) =>
  Array.from(c.querySelectorAll<HTMLInputElement>('input[type="password"]'));

async function changeSelect(select: HTMLSelectElement, value: string) {
  await act(async () => {
    select.value = value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

const setInputValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
async function type(input: HTMLInputElement, value: string) {
  await act(async () => {
    setInputValue.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function clickSave(c: HTMLElement) {
  const button = Array.from(c.querySelectorAll('button')).find((b) =>
    b.textContent?.includes('Save API Keys')
  )!;
  await act(async () => button.click());
}

// ─── Tests ────────────────────────────────────────────────────────────────

beforeEach(() => {
  vi.clearAllMocks();
  mockSettingsGet.mockResolvedValue(settings());
  mockProvidersList.mockResolvedValue(providers);
  mockCategories.mockResolvedValue({
    categories: { Popular: ['openai', 'anthropic', 'google'] },
    uncategorized: [],
  });
  mockModelsList.mockResolvedValue(models);
  mockSaveApiKey.mockResolvedValue(undefined);
  mockSetDefaultProvider.mockResolvedValue(undefined);
  mockSetDefaultModel.mockResolvedValue(undefined);
});

afterEach(cleanup);

describe('ApiKeysPage', () => {
  it.each(['/settings/api-keys', '/settings/api-keys?tab=home', '/settings/api-keys?tab=unknown'])(
    'opens API key configuration directly at %s',
    async (entry) => {
      const c = await mount(entry);
      expect(hasText(c, 'Default AI Settings')).toBe(true);
      expect(
        Array.from(c.querySelectorAll('button')).some((button) => button.textContent === 'Home')
      ).toBe(false);
    }
  );

  it('keeps OAuth sign-in accessible by link and tab navigation', async () => {
    const c = await mount('/settings/api-keys?tab=oauth');
    expect(hasText(c, 'Provider sign-in options')).toBe(true);
    const keysTab = Array.from(c.querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === 'API Keys'
    )!;
    await act(async () => keysTab.click());
    await flushAsyncUpdates();
    expect(hasText(c, 'Default AI Settings')).toBe(true);
    expect(hasText(c, 'Provider sign-in options')).toBe(false);
  });

  it('fires its data calls and renders configured providers', async () => {
    const c = await mount();
    expect(mockSettingsGet).toHaveBeenCalledTimes(1);
    expect(mockProvidersList).toHaveBeenCalledTimes(1);
    expect(mockCategories).toHaveBeenCalledTimes(1);
    expect(mockModelsList).toHaveBeenCalledTimes(1);
    expect(c.textContent).toContain('3 providers configured:');
    expect(hasText(c, 'Default AI Settings')).toBe(true);
    expect(selects(c)[0]!.value).toBe('openai');
    expect(selects(c)[1]!.value).toBe('gpt-4o');
  });

  it('says what to do when no keys are configured', async () => {
    mockSettingsGet.mockResolvedValue(
      settings({ configuredProviders: [], defaultProvider: null, defaultModel: null })
    );
    const c = await mount();
    expect(hasText(c, 'No provider yet:')).toBe(true);
    expect(hasText(c, 'Default AI Settings')).toBe(false);
  });

  it('lists a model of a local provider once', async () => {
    mockSettingsGet.mockResolvedValue(
      settings({
        configuredProviders: ['home'],
        localProviders: [{ id: 'home', name: 'Home', type: 'local' }],
        defaultProvider: 'home',
        defaultModel: 'llama',
      })
    );
    mockModelsList.mockResolvedValue({
      models: [{ id: 'llama', name: 'Llama', provider: 'home' }],
      configuredProviders: ['home'],
    });
    const [, model] = selects(await mount());
    expect(Array.from(model!.options, (option) => option.value)).toEqual(['llama']);
  });

  it('survives a failing load', async () => {
    mockSettingsGet.mockRejectedValue(new Error('network down'));
    const c = await mount();
    expect(hasText(c, 'Failed to load provider list. Using defaults.')).toBe(true);
  });

  describe('default provider/model (F1000)', () => {
    it('a superseded provider change completing last does not persist its model', async () => {
      const anthropic = deferred();
      const google = deferred();
      mockSetDefaultProvider.mockImplementation((p: string) =>
        p === 'anthropic' ? anthropic.promise : google.promise
      );
      const c = await mount();
      const [provider, model] = selects(c);
      await changeSelect(provider!, 'anthropic');
      await changeSelect(provider!, 'google');
      await act(async () => google.resolve(undefined));
      await flushAsyncUpdates();
      await act(async () => anthropic.resolve(undefined));
      await flushAsyncUpdates();

      expect(mockSetDefaultModel.mock.calls.map((call) => call[0])).toEqual(['gemini-x']);
      expect(provider!.value).toBe('google');
      expect(model!.value).toBe('gemini-x');
    });

    it('a failed provider save rolls the select back to the saved provider', async () => {
      mockSetDefaultProvider.mockRejectedValue(new Error('500'));
      const c = await mount();
      const [provider] = selects(c);
      await changeSelect(provider!, 'anthropic');
      await flushAsyncUpdates();

      expect(provider!.value).toBe('openai');
      expect(mockSetDefaultModel).not.toHaveBeenCalled();
      expect(mockToast.error).toHaveBeenCalledWith('Failed to save default provider');
    });
  });

  describe('saving keys', () => {
    it('trims a pasted key before saving it (F1001)', async () => {
      const c = await mount();
      await type(keyInputs(c)[0]!, '  sk-pasted-456\t ');
      await clickSave(c);
      await flushAsyncUpdates();
      expect(mockSaveApiKey).toHaveBeenCalledWith('openai', 'sk-pasted-456');
    });

    it('keeps keys saved before a failing one marked configured (F1002)', async () => {
      mockSettingsGet.mockResolvedValue(
        settings({ configuredProviders: [], defaultProvider: null, defaultModel: null })
      );
      mockSaveApiKey.mockImplementation((p: string) =>
        p === 'anthropic' ? Promise.reject(new Error('boom')) : Promise.resolve(undefined)
      );
      const c = await mount();
      const [openai, anthropic] = keyInputs(c);
      await type(openai!, 'sk-openai-1');
      await type(anthropic!, 'sk-ant-1');
      await clickSave(c);
      await flushAsyncUpdates();

      expect(c.textContent).toContain('1 provider configured: openai');
      expect(keyInputs(c).map((i) => i.value)).toEqual(['', 'sk-ant-1', '']);
      expect(mockToast.error).toHaveBeenCalledWith('boom');
    });

    it('does not wipe a key typed while a save is in flight (F1002)', async () => {
      const pending = deferred();
      mockSaveApiKey.mockImplementation(() => pending.promise);
      const c = await mount();
      const [openai, anthropic] = keyInputs(c);
      await type(openai!, 'sk-openai-1');
      await clickSave(c);
      await type(anthropic!, 'sk-ant-typed');
      await act(async () => pending.resolve(undefined));
      await flushAsyncUpdates();

      expect(mockSaveApiKey.mock.calls).toEqual([['openai', 'sk-openai-1']]);
      expect(keyInputs(c).map((i) => i.value)).toEqual(['', 'sk-ant-typed', '']);
    });
  });
});
