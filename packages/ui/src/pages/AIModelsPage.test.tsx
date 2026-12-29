// @vitest-environment happy-dom

/**
 * AIModelsPage smoke test + regressions.
 *
 * Mounts, fires its five data calls, renders populated and empty states, survives a
 * failing list request. Regression: the Local AI Providers Power button must send the
 * `{ enabled }` body the PATCH /local-providers/:id/toggle route validates — it used to
 * send no body, so every toggle was rejected with 400 (F1050).
 */

import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, flushAsyncUpdates, hasText, render } from '../test-harness';
import type { CapabilityDef, LocalProvider, MergedModel } from '../api';
import { AIModelsPage } from './AIModelsPage';

// ─── Mocks ────────────────────────────────────────────────────────────────

const mockModelsList = vi.fn();
const mockAvailableProviders = vi.fn();
const mockCapabilities = vi.fn();
const mockLocalList = vi.fn();
const mockLocalTemplates = vi.fn();
const mockPatch = vi.fn();

vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api')>();
  return {
    ...actual,
    apiClient: {
      ...actual.apiClient,
      patch: (...a: unknown[]) => mockPatch(...a),
    },
    modelConfigsApi: {
      ...actual.modelConfigsApi,
      list: (...a: unknown[]) => mockModelsList(...a),
      availableProviders: (...a: unknown[]) => mockAvailableProviders(...a),
      capabilities: (...a: unknown[]) => mockCapabilities(...a),
    },
    localProvidersApi: {
      ...actual.localProvidersApi,
      list: (...a: unknown[]) => mockLocalList(...a),
      templates: (...a: unknown[]) => mockLocalTemplates(...a),
    },
  };
});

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

// ─── Fixtures (shapes from routes/model-configs/shared.ts + routes/local-providers.ts) ──

const MODEL: MergedModel = {
  providerId: 'openai',
  providerName: 'OpenAI',
  modelId: 'gpt-4o',
  displayName: 'GPT-4o',
  capabilities: ['chat', 'vision'],
  pricingInput: 2.5,
  pricingOutput: 10,
  contextWindow: 128000,
  maxOutput: 16384,
  isEnabled: true,
  isCustom: false,
  hasOverride: false,
  isConfigured: true,
  source: 'builtin',
};

const CAPS: CapabilityDef[] = [
  { id: 'chat', name: 'Chat', description: 'Conversational' },
  { id: 'vision', name: 'Vision', description: 'Image input' },
];

function localProvider(isEnabled: boolean): LocalProvider {
  return {
    id: 'lp-ollama',
    name: 'Ollama',
    providerType: 'ollama',
    baseUrl: 'http://localhost:11434',
    isEnabled,
    isDefault: false,
    modelCount: 2,
  };
}

function localCard(container: HTMLElement, name: string): HTMLElement {
  const h5 = Array.from(container.querySelectorAll('h5')).find((h) => h.textContent === name);
  if (!h5) throw new Error(`local provider card ${name} not rendered`);
  return h5.closest('.card-elevated') as HTMLElement;
}

async function click(el: Element | null | undefined) {
  if (!el) throw new Error('element to click not found');
  await act(async () => {
    (el as HTMLElement).click();
  });
  await flushAsyncUpdates();
  await flushAsyncUpdates();
}

// ─── Tests ────────────────────────────────────────────────────────────────

describe('AIModelsPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockModelsList.mockResolvedValue([MODEL]);
    mockAvailableProviders.mockResolvedValue([]);
    mockCapabilities.mockResolvedValue(CAPS);
    mockLocalList.mockResolvedValue([localProvider(true)]);
    mockLocalTemplates.mockResolvedValue([]);
  });

  afterEach(cleanup);

  it('mounts, fires its data calls and renders models + local providers', async () => {
    const container = render(<AIModelsPage />);
    await flushAsyncUpdates();

    expect(mockModelsList).toHaveBeenCalledTimes(1);
    expect(mockAvailableProviders).toHaveBeenCalledTimes(1);
    expect(mockCapabilities).toHaveBeenCalledTimes(1);
    expect(mockLocalList).toHaveBeenCalledTimes(1);
    expect(mockLocalTemplates).toHaveBeenCalledTimes(1);
    expect(hasText(container, 'GPT-4o')).toBe(true);
    expect(container.textContent).toContain('128K ctx');
    expect(hasText(container, 'Ollama')).toBe(true);
  });

  it('has no button inside another button', async () => {
    const container = render(<AIModelsPage />);
    await flushAsyncUpdates();
    expect(container.querySelectorAll('button').length).toBeGreaterThan(0);
    expect(container.querySelectorAll('button button')).toHaveLength(0);
  });

  it('renders the empty states', async () => {
    mockModelsList.mockResolvedValue([]);
    mockLocalList.mockResolvedValue([]);
    const container = render(<AIModelsPage />);
    await flushAsyncUpdates();

    expect(hasText(container, 'No local providers configured')).toBe(true);
    expect(hasText(container, 'No models available')).toBe(true);
  });

  it('survives a failing list request', async () => {
    mockModelsList.mockRejectedValue(new Error('boom'));
    const container = render(<AIModelsPage />);
    await flushAsyncUpdates();

    expect(hasText(container, 'Failed to load model configurations')).toBe(true);
  });

  describe('local provider Power toggle (F1050)', () => {
    it('sends { enabled } in both directions', async () => {
      mockPatch.mockResolvedValue({});
      const container = render(<AIModelsPage />);
      await flushAsyncUpdates();

      // After the disable, the reload returns the provider as disabled.
      mockLocalList.mockResolvedValue([localProvider(false)]);
      await click(localCard(container, 'Ollama').querySelector('button[title="Disable"]'));
      expect(mockPatch).toHaveBeenLastCalledWith('/local-providers/lp-ollama/toggle', {
        enabled: false,
      });

      mockLocalList.mockResolvedValue([localProvider(true)]);
      await click(localCard(container, 'Ollama').querySelector('button[title="Enable"]'));
      expect(mockPatch).toHaveBeenLastCalledWith('/local-providers/lp-ollama/toggle', {
        enabled: true,
      });
      expect(hasText(container, 'Failed to toggle provider')).toBe(false);
    });

    it('shows the error and keeps the provider state when the request fails', async () => {
      mockPatch.mockRejectedValue(new Error('500'));
      const container = render(<AIModelsPage />);
      await flushAsyncUpdates();

      await click(localCard(container, 'Ollama').querySelector('button[title="Disable"]'));
      expect(mockPatch).toHaveBeenCalledWith('/local-providers/lp-ollama/toggle', {
        enabled: false,
      });
      expect(hasText(container, 'Failed to toggle provider')).toBe(true);
      expect(
        localCard(container, 'Ollama').querySelector('button[title="Disable"]')
      ).not.toBeNull();
    });
  });
});
