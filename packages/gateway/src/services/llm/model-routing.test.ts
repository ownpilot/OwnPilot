/**
 * Model Routing Service Tests
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

// ---------------------------------------------------------------------------
// Mocks — vi.hoisted lets the vi.mock factory below reference these vars
// without the temporal-dead-zone problem hoisting normally creates.
// ---------------------------------------------------------------------------

const { mockSettingsRepo } = vi.hoisted(() => ({
  mockSettingsRepo: {
    get: vi.fn((_: string) => null as string | null),
    set: vi.fn(async () => {}),
    delete: vi.fn(async () => true),
    deleteByPrefix: vi.fn(async () => 0),
  },
}));

vi.mock('../../db/repositories/index.js', () => ({
  settingsRepo: mockSettingsRepo,
}));

const mockGetDefaultProvider = vi.fn(async () => 'openai' as string | null);
const mockGetDefaultModel = vi.fn(async (_provider?: string) => 'gpt-4o' as string | null);

vi.mock('../app-settings.js', () => ({
  getDefaultProvider: () => mockGetDefaultProvider(),
  getDefaultModel: (provider?: string) => mockGetDefaultModel(provider),
}));

vi.mock('../log.js', () => ({
  getLog: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  }),
}));

import { pricingByExactKey } from '@ownpilot/core/costs';
import { getDefaultModelForProvider } from '@ownpilot/core/agent';
import {
  getProcessRouting,
  getAllRouting,
  resolveForProcess,
  setProcessRouting,
  setChannelScopedRouting,
  clearProcessRouting,
  clearChannelScopedRouting,
  isValidProcess,
  VALID_PROCESSES,
  getChannelRouting,
  getChannelScopedRouting,
  resolveForChannel,
  inferProviderForModel,
} from './model-routing.js';

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('model-routing', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetDefaultProvider.mockResolvedValue('openai');
    mockGetDefaultModel.mockResolvedValue('gpt-4o');
  });

  // ── isValidProcess ──────────────────────────────────────────────────

  describe('isValidProcess', () => {
    it('returns true for valid processes', () => {
      expect(isValidProcess('chat')).toBe(true);
      expect(isValidProcess('channel')).toBe(true);
      expect(isValidProcess('channel_media')).toBe(true);
      expect(isValidProcess('pulse')).toBe(true);
    });

    it('returns false for invalid processes', () => {
      expect(isValidProcess('scheduler')).toBe(false);
      expect(isValidProcess('')).toBe(false);
      expect(isValidProcess('invalid')).toBe(false);
    });
  });

  describe('VALID_PROCESSES', () => {
    it('contains exactly 4 processes', () => {
      expect(VALID_PROCESSES).toEqual(['chat', 'channel', 'channel_media', 'pulse']);
    });
  });

  // ── inferProviderForModel ───────────────────────────────────────────
  // Uses the real pricing catalog (not mocked) — fixtures are derived from
  // a live entry so the test stays valid as models.dev data changes.

  describe('inferProviderForModel', () => {
    const [sampleKey, samplePricing] = [...pricingByExactKey.entries()][0]!;
    const sampleProvider = sampleKey.split(':')[0]!;
    const sampleModel = samplePricing.modelId;

    it('returns null for an empty model', () => {
      expect(inferProviderForModel('')).toBeNull();
      expect(inferProviderForModel('', sampleProvider)).toBeNull();
    });

    it('returns null for an unknown model', () => {
      expect(inferProviderForModel('definitely-not-a-real-model-zzz')).toBeNull();
    });

    it('keeps the preferred provider when it owns the model', () => {
      expect(inferProviderForModel(sampleModel, sampleProvider)).toBe(sampleProvider);
    });

    it('infers the owning provider from the catalog when no preference is given', () => {
      const expected = [...pricingByExactKey.values()].find(
        (p) => p.modelId === sampleModel
      )?.provider;
      expect(inferProviderForModel(sampleModel)).toBe(expected);
    });

    it('ignores a preferred provider that does not serve the model', () => {
      const result = inferProviderForModel(sampleModel, 'nonexistent-provider-xyz');
      expect(result).not.toBe('nonexistent-provider-xyz');
      expect(result).toBeTruthy();
    });
  });

  // ── getProcessRouting ───────────────────────────────────────────────

  describe('getProcessRouting', () => {
    it('returns nulls when no keys are set', () => {
      mockSettingsRepo.get.mockReturnValue(null);
      const result = getProcessRouting('chat');
      expect(result).toEqual({
        provider: null,
        model: null,
        fallbackProvider: null,
        fallbackModel: null,
      });
    });

    it('returns correct values when keys are set', () => {
      mockSettingsRepo.get.mockImplementation((key: string) => {
        const map: Record<string, string> = {
          'model_routing:chat:provider': 'anthropic',
          'model_routing:chat:model': 'claude-sonnet-4-20250514',
          'model_routing:chat:fallback_provider': 'openai',
          'model_routing:chat:fallback_model': 'gpt-4o',
        };
        return map[key] ?? null;
      });

      const result = getProcessRouting('chat');
      expect(result).toEqual({
        provider: 'anthropic',
        model: 'claude-sonnet-4-20250514',
        fallbackProvider: 'openai',
        fallbackModel: 'gpt-4o',
      });
    });

    it('reads the correct keys for each process', () => {
      mockSettingsRepo.get.mockReturnValue(null);
      getProcessRouting('channel');
      expect(mockSettingsRepo.get).toHaveBeenCalledWith('model_routing:channel:provider');
      expect(mockSettingsRepo.get).toHaveBeenCalledWith('model_routing:channel:model');
      expect(mockSettingsRepo.get).toHaveBeenCalledWith('model_routing:channel:fallback_provider');
      expect(mockSettingsRepo.get).toHaveBeenCalledWith('model_routing:channel:fallback_model');
    });
  });

  // ── getAllRouting ───────────────────────────────────────────────────

  describe('getAllRouting', () => {
    it('returns routing for all 3 processes', () => {
      mockSettingsRepo.get.mockReturnValue(null);
      const result = getAllRouting();
      expect(result).toHaveProperty('chat');
      expect(result).toHaveProperty('channel');
      expect(result).toHaveProperty('channel_media');
      expect(result).toHaveProperty('pulse');
    });
  });

  // ── resolveForProcess ──────────────────────────────────────────────

  describe('resolveForProcess', () => {
    it('returns process config with source=process when provider is set', async () => {
      mockSettingsRepo.get.mockImplementation((key: string) => {
        if (key === 'model_routing:chat:provider') return 'anthropic';
        if (key === 'model_routing:chat:model') return 'claude-sonnet-4-20250514';
        return null;
      });

      const result = await resolveForProcess('chat');
      expect(result.provider).toBe('anthropic');
      expect(result.model).toBe('claude-sonnet-4-20250514');
      expect(result.source).toBe('process');
    });

    it('falls back to global default with source=global when no process config', async () => {
      mockSettingsRepo.get.mockReturnValue(null);
      mockGetDefaultProvider.mockResolvedValue('openai');
      mockGetDefaultModel.mockResolvedValue('gpt-4o');

      const result = await resolveForProcess('chat');
      expect(result.provider).toBe('openai');
      expect(result.model).toBe('gpt-4o');
      expect(result.source).toBe('global');
    });

    it('returns source=first-configured when no global default', async () => {
      mockSettingsRepo.get.mockReturnValue(null);
      mockGetDefaultProvider.mockImplementation(async () => null);
      mockGetDefaultModel.mockImplementation(async () => null);

      const result = await resolveForProcess('chat');
      expect(result.provider).toBeNull();
      expect(result.source).toBe('first-configured');
    });

    it('resolves model from provider default when only provider is set', async () => {
      mockSettingsRepo.get.mockImplementation((key: string) => {
        if (key === 'model_routing:pulse:provider') return 'anthropic';
        return null;
      });
      // Same provider as the global default -> the saved global model applies.
      mockGetDefaultProvider.mockResolvedValue('anthropic');
      mockGetDefaultModel.mockResolvedValue('claude-sonnet-4-20250514');

      const result = await resolveForProcess('pulse');
      expect(result.provider).toBe('anthropic');
      expect(result.model).toBe('claude-sonnet-4-20250514');
      expect(result.source).toBe('process');
      expect(mockGetDefaultModel).toHaveBeenCalledWith('anthropic');
    });

    it('never pairs a process provider with the global default model of another provider', async () => {
      mockSettingsRepo.get.mockImplementation((key: string) => {
        if (key === 'model_routing:pulse:provider') return 'anthropic';
        return null;
      });
      // Global default is openai/gpt-4o (beforeEach) — gpt-4o is not an anthropic model.
      const result = await resolveForProcess('pulse');
      expect(result.provider).toBe('anthropic');
      expect(result.model).toBe(getDefaultModelForProvider('anthropic')?.id);
      expect(result.model).not.toBe('gpt-4o');
      expect(mockGetDefaultModel).not.toHaveBeenCalled();
    });

    it('falls back to the global model lookup for a provider without a catalog entry', async () => {
      mockSettingsRepo.get.mockImplementation((key: string) => {
        if (key === 'model_routing:pulse:provider') return 'my-local-lmstudio';
        return null;
      });
      const result = await resolveForProcess('pulse');
      expect(result).toMatchObject({ provider: 'my-local-lmstudio', model: 'gpt-4o' });
      expect(mockGetDefaultModel).toHaveBeenCalledWith('my-local-lmstudio');
    });

    it('passes through fallback fields independently', async () => {
      mockSettingsRepo.get.mockImplementation((key: string) => {
        if (key === 'model_routing:channel:fallback_provider') return 'openai';
        if (key === 'model_routing:channel:fallback_model') return 'gpt-4o-mini';
        return null;
      });

      const result = await resolveForProcess('channel');
      expect(result.fallbackProvider).toBe('openai');
      expect(result.fallbackModel).toBe('gpt-4o-mini');
      // Primary still falls to global
      expect(result.source).toBe('global');
    });
  });

  // ── setProcessRouting ──────────────────────────────────────────────

  describe('setProcessRouting', () => {
    it('writes correct keys for provider and model', async () => {
      await setProcessRouting('chat', { provider: 'anthropic', model: 'claude-3' });
      expect(mockSettingsRepo.set).toHaveBeenCalledWith('model_routing:chat:provider', 'anthropic');
      expect(mockSettingsRepo.set).toHaveBeenCalledWith('model_routing:chat:model', 'claude-3');
    });

    it('deletes key when value is null', async () => {
      await setProcessRouting('chat', { provider: null });
      expect(mockSettingsRepo.delete).toHaveBeenCalledWith('model_routing:chat:provider');
    });

    it('deletes key when value is empty string', async () => {
      await setProcessRouting('chat', { model: '' });
      expect(mockSettingsRepo.delete).toHaveBeenCalledWith('model_routing:chat:model');
    });

    it('writes fallback fields correctly', async () => {
      await setProcessRouting('pulse', {
        fallbackProvider: 'openai',
        fallbackModel: 'gpt-4o-mini',
      });
      expect(mockSettingsRepo.set).toHaveBeenCalledWith(
        'model_routing:pulse:fallback_provider',
        'openai'
      );
      expect(mockSettingsRepo.set).toHaveBeenCalledWith(
        'model_routing:pulse:fallback_model',
        'gpt-4o-mini'
      );
    });

    it('skips undefined fields', async () => {
      await setProcessRouting('chat', { provider: 'openai' });
      // Only provider should be set, not model/fallback
      expect(mockSettingsRepo.set).toHaveBeenCalledTimes(1);
      expect(mockSettingsRepo.delete).not.toHaveBeenCalled();
    });
  });

  // ── clearProcessRouting ────────────────────────────────────────────

  describe('clearProcessRouting', () => {
    it('calls deleteByPrefix with correct prefix', async () => {
      await clearProcessRouting('channel');
      expect(mockSettingsRepo.deleteByPrefix).toHaveBeenCalledWith('model_routing:channel:');
    });

    it('uses the right prefix for each process', async () => {
      await clearProcessRouting('chat');
      expect(mockSettingsRepo.deleteByPrefix).toHaveBeenCalledWith('model_routing:chat:');

      await clearProcessRouting('pulse');
      expect(mockSettingsRepo.deleteByPrefix).toHaveBeenCalledWith('model_routing:pulse:');
    });
  });

  // ── getChannelRouting ──────────────────────────────────────────────

  describe('getChannelRouting', () => {
    it('returns channel config when channel provider is set', () => {
      mockSettingsRepo.get.mockImplementation((key: string) => {
        if (key === 'model_routing:channel:provider') return 'anthropic';
        if (key === 'model_routing:channel:model') return 'claude-3';
        return null;
      });

      const result = getChannelRouting();
      expect(result.provider).toBe('anthropic');
      expect(result.model).toBe('claude-3');
    });

    it('falls back to legacy telegram keys when no channel config (lines 99-100)', () => {
      // channel config: all null; legacy telegram keys have values
      mockSettingsRepo.get.mockImplementation((key: string) => {
        if (key === 'model_routing:telegram:provider') return 'openai';
        if (key === 'model_routing:telegram:model') return 'gpt-4o';
        if (key === 'model_routing:telegram:fallback_provider') return 'anthropic';
        if (key === 'model_routing:telegram:fallback_model') return 'claude-3';
        return null; // all channel: keys return null
      });

      const result = getChannelRouting();
      expect(result.provider).toBe('openai');
      expect(result.model).toBe('gpt-4o');
      expect(result.fallbackProvider).toBe('anthropic');
      expect(result.fallbackModel).toBe('claude-3');
    });
  });

  describe('channel-scoped routing', () => {
    it('reads plugin-scoped channel routing keys', () => {
      mockSettingsRepo.get.mockImplementation((key: string) => {
        if (key === 'model_routing:channel_plugin:channel.telegram:provider') return 'openai';
        if (key === 'model_routing:channel_plugin:channel.telegram:model') return 'gpt-4o';
        return null;
      });

      const result = getChannelScopedRouting('channel.telegram');
      expect(result.provider).toBe('openai');
      expect(result.model).toBe('gpt-4o');
    });

    it('writes and clears plugin-scoped media routing keys', async () => {
      await setChannelScopedRouting(
        'channel.whatsapp',
        { provider: 'google', model: 'gemini-2.5-flash' },
        'media'
      );
      expect(mockSettingsRepo.set).toHaveBeenCalledWith(
        'model_routing:channel_plugin_media:channel.whatsapp:provider',
        'google'
      );
      expect(mockSettingsRepo.set).toHaveBeenCalledWith(
        'model_routing:channel_plugin_media:channel.whatsapp:model',
        'gemini-2.5-flash'
      );

      await clearChannelScopedRouting('channel.whatsapp', 'media');
      expect(mockSettingsRepo.deleteByPrefix).toHaveBeenCalledWith(
        'model_routing:channel_plugin_media:channel.whatsapp:'
      );
    });

    it('prefers channel-specific routing over shared channel routing', async () => {
      mockSettingsRepo.get.mockImplementation((key: string) => {
        if (key === 'model_routing:channel:provider') return 'anthropic';
        if (key === 'model_routing:channel:model') return 'claude-shared';
        if (key === 'model_routing:channel_plugin:channel.telegram:provider') return 'openai';
        if (key === 'model_routing:channel_plugin:channel.telegram:model') return 'gpt-4o';
        return null;
      });

      const result = await resolveForChannel('channel.telegram');
      expect(result.provider).toBe('openai');
      expect(result.model).toBe('gpt-4o');
      expect(result.source).toBe('channel');
    });

    it('uses channel_media routing for attachment-heavy messages', async () => {
      mockSettingsRepo.get.mockImplementation((key: string) => {
        if (key === 'model_routing:channel:provider') return 'anthropic';
        if (key === 'model_routing:channel:model') return 'claude-text';
        if (key === 'model_routing:channel_media:provider') return 'google';
        if (key === 'model_routing:channel_media:model') return 'gemini-2.5-flash';
        return null;
      });

      const result = await resolveForChannel('channel.whatsapp', { hasMedia: true });
      expect(result.provider).toBe('google');
      expect(result.model).toBe('gemini-2.5-flash');
      expect(result.source).toBe('process');
    });
  });
});
