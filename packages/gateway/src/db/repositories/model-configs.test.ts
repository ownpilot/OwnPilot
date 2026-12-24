/**
 * Model Configs Repository Tests
 *
 * Unit tests for ModelConfigsRepository covering model configs CRUD,
 * custom providers CRUD, user provider configs CRUD, toggles, and resets.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createMockAdapter } from '../../test-helpers.js';

// ---------------------------------------------------------------------------
// Mock the database adapter
// ---------------------------------------------------------------------------

const mockAdapter = createMockAdapter();

vi.mock('../adapters/index.js', () => ({
  getAdapter: async () => mockAdapter,
  getAdapterSync: () => mockAdapter,
}));

import { ModelConfigsRepository } from './model-configs.js';

// ---------------------------------------------------------------------------
// Sample data helpers
// ---------------------------------------------------------------------------

const NOW = '2025-01-15T12:00:00.000Z';

function makeModelConfigRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'mc-1',
    user_id: 'default',
    provider_id: 'openai',
    model_id: 'gpt-4',
    display_name: 'GPT-4',
    capabilities: '["chat","code"]',
    pricing_input: 30,
    pricing_output: 60,
    context_window: 128000,
    max_output: 8192,
    is_enabled: true,
    is_custom: false,
    config: '{"temperature":0.7}',
    created_at: NOW,
    updated_at: NOW,
    ...overrides,
  };
}

function makeCustomProviderRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'cp-1',
    user_id: 'default',
    provider_id: 'together-ai',
    display_name: 'Together AI',
    api_base_url: 'https://api.together.xyz/v1',
    api_key_setting: 'TOGETHER_API_KEY',
    provider_type: 'openai_compatible',
    is_enabled: true,
    config: '{}',
    created_at: NOW,
    updated_at: NOW,
    ...overrides,
  };
}

function makeUserProviderConfigRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'upc-1',
    user_id: 'default',
    provider_id: 'openai',
    base_url: 'https://custom.openai.example.com',
    provider_type: 'openai_compatible',
    is_enabled: true,
    api_key_env: 'OPENAI_API_KEY',
    notes: 'Custom endpoint',
    config: '{"timeout":30}',
    created_at: NOW,
    updated_at: NOW,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('ModelConfigsRepository', () => {
  let repo: ModelConfigsRepository;

  beforeEach(() => {
    vi.clearAllMocks();
    repo = new ModelConfigsRepository();
  });

  // =========================================================================
  // Model Configs CRUD
  // =========================================================================

  describe('listModels', () => {
    it('should return all model configs for default user', async () => {
      const row = makeModelConfigRow();
      mockAdapter.query.mockResolvedValueOnce([row]);

      const result = await repo.listModels();

      expect(result).toHaveLength(1);
      expect(result[0].id).toBe('mc-1');
      expect(result[0].providerId).toBe('openai');
      expect(result[0].modelId).toBe('gpt-4');
      expect(result[0].capabilities).toEqual(['chat', 'code']);
      expect(result[0].config).toEqual({ temperature: 0.7 });
      const sql = mockAdapter.query.mock.calls[0]![0] as string;
      expect(sql).toContain('user_id = $1');
      expect(sql).toContain('ORDER BY provider_id, model_id');
    });

    it('should filter by providerId when given', async () => {
      mockAdapter.query.mockResolvedValueOnce([]);

      await repo.listModels('user-1', 'anthropic');

      const sql = mockAdapter.query.mock.calls[0]![0] as string;
      expect(sql).toContain('provider_id = $2');
      const params = mockAdapter.query.mock.calls[0]![1] as unknown[];
      expect(params).toEqual(['user-1', 'anthropic']);
    });

    it('should return empty array when no configs exist', async () => {
      mockAdapter.query.mockResolvedValueOnce([]);

      const result = await repo.listModels();

      expect(result).toEqual([]);
    });

    it('should use default userId when not provided', async () => {
      mockAdapter.query.mockResolvedValueOnce([]);

      await repo.listModels();

      const params = mockAdapter.query.mock.calls[0]![1] as unknown[];
      expect(params).toEqual(['default']);
    });

    it('should parse JSON capabilities and config from strings', async () => {
      const row = makeModelConfigRow({
        capabilities: '["vision","chat"]',
        config: '{"stream":true}',
      });
      mockAdapter.query.mockResolvedValueOnce([row]);

      const result = await repo.listModels();

      expect(result[0].capabilities).toEqual(['vision', 'chat']);
      expect(result[0].config).toEqual({ stream: true });
    });

    it('should handle already-parsed capabilities and config', async () => {
      const row = makeModelConfigRow({
        capabilities: ['vision', 'chat'],
        config: { stream: true },
      });
      mockAdapter.query.mockResolvedValueOnce([row]);

      const result = await repo.listModels();

      expect(result[0].capabilities).toEqual(['vision', 'chat']);
      expect(result[0].config).toEqual({ stream: true });
    });

    it('should parse dates as Date objects', async () => {
      mockAdapter.query.mockResolvedValueOnce([makeModelConfigRow()]);

      const result = await repo.listModels();

      expect(result[0].createdAt).toBeInstanceOf(Date);
      expect(result[0].updatedAt).toBeInstanceOf(Date);
    });

    it('should convert null optional fields to undefined', async () => {
      const row = makeModelConfigRow({
        display_name: null,
        pricing_input: null,
        pricing_output: null,
        context_window: null,
        max_output: null,
      });
      mockAdapter.query.mockResolvedValueOnce([row]);

      const result = await repo.listModels();

      expect(result[0].displayName).toBeUndefined();
      expect(result[0].pricingInput).toBeUndefined();
      expect(result[0].pricingOutput).toBeUndefined();
      expect(result[0].contextWindow).toBeUndefined();
      expect(result[0].maxOutput).toBeUndefined();
    });
  });

  describe('getModel', () => {
    it('should return a model config when found', async () => {
      mockAdapter.queryOne.mockResolvedValueOnce(makeModelConfigRow());

      const result = await repo.getModel('default', 'openai', 'gpt-4');

      expect(result).not.toBeNull();
      expect(result!.modelId).toBe('gpt-4');
      expect(result!.providerId).toBe('openai');
    });

    it('should return null when not found', async () => {
      mockAdapter.queryOne.mockResolvedValueOnce(null);

      const result = await repo.getModel('default', 'openai', 'nonexistent');

      expect(result).toBeNull();
    });

    it('should query with correct WHERE clause', async () => {
      mockAdapter.queryOne.mockResolvedValueOnce(null);

      await repo.getModel('user-1', 'anthropic', 'claude-3');

      const sql = mockAdapter.queryOne.mock.calls[0]![0] as string;
      expect(sql).toContain('user_id = $1');
      expect(sql).toContain('provider_id = $2');
      expect(sql).toContain('model_id = $3');
      const params = mockAdapter.queryOne.mock.calls[0]![1] as unknown[];
      expect(params).toEqual(['user-1', 'anthropic', 'claude-3']);
    });
  });

  describe('upsertModel', () => {
    it('should insert a new model config when none exists', async () => {
      // getModel returns null (no existing)
      mockAdapter.queryOne.mockResolvedValueOnce(null);
      // execute insert
      mockAdapter.execute.mockResolvedValueOnce({ changes: 1 });
      // getModel after insert
      mockAdapter.queryOne.mockResolvedValueOnce(makeModelConfigRow());

      const result = await repo.upsertModel({
        providerId: 'openai',
        modelId: 'gpt-4',
        displayName: 'GPT-4',
        capabilities: ['chat', 'code'],
        pricingInput: 30,
        pricingOutput: 60,
      });

      expect(result.modelId).toBe('gpt-4');
      expect(mockAdapter.execute).toHaveBeenCalledOnce();
      const sql = mockAdapter.execute.mock.calls[0]![0] as string;
      expect(sql).toContain('INSERT INTO user_model_configs');
    });

    it('should update an existing model config', async () => {
      // getModel returns existing
      mockAdapter.queryOne.mockResolvedValueOnce(makeModelConfigRow());
      // execute update
      mockAdapter.execute.mockResolvedValueOnce({ changes: 1 });
      // getModel after update
      mockAdapter.queryOne.mockResolvedValueOnce(
        makeModelConfigRow({ display_name: 'Updated GPT-4' })
      );

      const result = await repo.upsertModel({
        providerId: 'openai',
        modelId: 'gpt-4',
        displayName: 'Updated GPT-4',
      });

      expect(result.displayName).toBe('Updated GPT-4');
      const sql = mockAdapter.execute.mock.calls[0]![0] as string;
      expect(sql).toContain('UPDATE user_model_configs');
    });

    it('should use default userId when not provided', async () => {
      mockAdapter.queryOne.mockResolvedValueOnce(null);
      mockAdapter.execute.mockResolvedValueOnce({ changes: 1 });
      mockAdapter.queryOne.mockResolvedValueOnce(makeModelConfigRow());

      await repo.upsertModel({ providerId: 'openai', modelId: 'gpt-4' });

      const params = mockAdapter.execute.mock.calls[0]![1] as unknown[];
      expect(params[1]).toBe('default');
    });

    it('should throw when getModel returns null after insert', async () => {
      mockAdapter.queryOne.mockResolvedValueOnce(null); // no existing
      mockAdapter.execute.mockResolvedValueOnce({ changes: 1 }); // insert
      mockAdapter.queryOne.mockResolvedValueOnce(null); // getModel fails

      await expect(repo.upsertModel({ providerId: 'openai', modelId: 'gpt-4' })).rejects.toThrow(
        'Failed to upsert model config'
      );
    });

    it('should throw when getModel returns null after update', async () => {
      mockAdapter.queryOne.mockResolvedValueOnce(makeModelConfigRow()); // existing found
      mockAdapter.execute.mockResolvedValueOnce({ changes: 1 }); // update
      mockAdapter.queryOne.mockResolvedValueOnce(null); // getModel fails

      await expect(repo.upsertModel({ providerId: 'openai', modelId: 'gpt-4' })).rejects.toThrow(
        'Failed to upsert model config'
      );
    });

    it('should serialize capabilities and config as JSON', async () => {
      mockAdapter.queryOne.mockResolvedValueOnce(null);
      mockAdapter.execute.mockResolvedValueOnce({ changes: 1 });
      mockAdapter.queryOne.mockResolvedValueOnce(makeModelConfigRow());

      await repo.upsertModel({
        providerId: 'openai',
        modelId: 'gpt-4',
        capabilities: ['chat', 'vision'],
        config: { temperature: 0.5 },
      });

      const params = mockAdapter.execute.mock.calls[0]![1] as unknown[];
      expect(params[5]).toBe('["chat","vision"]');
      expect(params[12]).toBe('{"temperature":0.5}');
    });

    it('should default capabilities to empty array and config to empty object', async () => {
      mockAdapter.queryOne.mockResolvedValueOnce(null);
      mockAdapter.execute.mockResolvedValueOnce({ changes: 1 });
      mockAdapter.queryOne.mockResolvedValueOnce(
        makeModelConfigRow({ capabilities: '[]', config: '{}' })
      );

      await repo.upsertModel({ providerId: 'openai', modelId: 'gpt-4' });

      const params = mockAdapter.execute.mock.calls[0]![1] as unknown[];
      expect(params[5]).toBe('[]');
      expect(params[12]).toBe('{}');
    });

    it('should default isEnabled to true and isCustom to false', async () => {
      mockAdapter.queryOne.mockResolvedValueOnce(null);
      mockAdapter.execute.mockResolvedValueOnce({ changes: 1 });
      mockAdapter.queryOne.mockResolvedValueOnce(makeModelConfigRow());

      await repo.upsertModel({ providerId: 'openai', modelId: 'gpt-4' });

      const params = mockAdapter.execute.mock.calls[0]![1] as unknown[];
      // isEnabled !== false => true (index 10)
      expect(params[10]).toBe(true);
      // isCustom || false => false (index 11)
      expect(params[11]).toBe(false);
    });
  });

  describe('updateModel', () => {
    it('should update and return the updated model config', async () => {
      // getModel existing
      mockAdapter.queryOne.mockResolvedValueOnce(makeModelConfigRow());
      // execute
      mockAdapter.execute.mockResolvedValueOnce({ changes: 1 });
      // getModel after update
      mockAdapter.queryOne.mockResolvedValueOnce(makeModelConfigRow({ display_name: 'New Name' }));

      const result = await repo.updateModel('default', 'openai', 'gpt-4', {
        displayName: 'New Name',
      });

      expect(result).not.toBeNull();
      expect(result!.displayName).toBe('New Name');
    });

    it('should return null if model does not exist', async () => {
      mockAdapter.queryOne.mockResolvedValueOnce(null);

      const result = await repo.updateModel('default', 'openai', 'gpt-4', {
        displayName: 'x',
      });

      expect(result).toBeNull();
      expect(mockAdapter.execute).not.toHaveBeenCalled();
    });

    it('should pass COALESCE values for partial updates', async () => {
      mockAdapter.queryOne.mockResolvedValueOnce(makeModelConfigRow());
      mockAdapter.execute.mockResolvedValueOnce({ changes: 1 });
      mockAdapter.queryOne.mockResolvedValueOnce(makeModelConfigRow());

      await repo.updateModel('default', 'openai', 'gpt-4', {
        pricingInput: 50,
      });

      const sql = mockAdapter.execute.mock.calls[0]![0] as string;
      expect(sql).toContain('COALESCE');
      const params = mockAdapter.execute.mock.calls[0]![1] as unknown[];
      // pricingInput is at index 2
      expect(params[2]).toBe(50);
    });

    it('should serialize capabilities and config when provided', async () => {
      mockAdapter.queryOne.mockResolvedValueOnce(makeModelConfigRow());
      mockAdapter.execute.mockResolvedValueOnce({ changes: 1 });
      mockAdapter.queryOne.mockResolvedValueOnce(makeModelConfigRow());

      await repo.updateModel('default', 'openai', 'gpt-4', {
        capabilities: ['chat'],
        config: { k: 'v' },
      });

      const params = mockAdapter.execute.mock.calls[0]![1] as unknown[];
      expect(params[1]).toBe('["chat"]');
      expect(params[7]).toBe('{"k":"v"}');
    });
  });

  describe('deleteModel', () => {
    it('should return true when deletion succeeds', async () => {
      mockAdapter.execute.mockResolvedValueOnce({ changes: 1 });

      const result = await repo.deleteModel('default', 'openai', 'gpt-4');

      expect(result).toBe(true);
    });

    it('should return false when model not found', async () => {
      mockAdapter.execute.mockResolvedValueOnce({ changes: 0 });

      const result = await repo.deleteModel('default', 'openai', 'nonexistent');

      expect(result).toBe(false);
    });

    it('should use correct WHERE clause', async () => {
      mockAdapter.execute.mockResolvedValueOnce({ changes: 1 });

      await repo.deleteModel('user-1', 'anthropic', 'claude-3');

      const sql = mockAdapter.execute.mock.calls[0]![0] as string;
      expect(sql).toContain('DELETE FROM user_model_configs');
      expect(sql).toContain('user_id = $1');
      expect(sql).toContain('provider_id = $2');
      expect(sql).toContain('model_id = $3');
      const params = mockAdapter.execute.mock.calls[0]![1] as unknown[];
      expect(params).toEqual(['user-1', 'anthropic', 'claude-3']);
    });
  });

  describe('toggleModel', () => {
    it('should update is_enabled and return true', async () => {
      mockAdapter.execute.mockResolvedValueOnce({ changes: 1 });

      const result = await repo.toggleModel('default', 'openai', 'gpt-4', false);

      expect(result).toBe(true);
      const params = mockAdapter.execute.mock.calls[0]![1] as unknown[];
      expect(params[0]).toBe(false);
    });

    it('should return false when model not found', async () => {
      mockAdapter.execute.mockResolvedValueOnce({ changes: 0 });

      const result = await repo.toggleModel('default', 'openai', 'nonexistent', true);

      expect(result).toBe(false);
    });
  });

  describe('getEnabledModelIds', () => {
    it('should return a Set of "provider/model" strings', async () => {
      mockAdapter.query.mockResolvedValueOnce([
        { provider_id: 'openai', model_id: 'gpt-4' },
        { provider_id: 'anthropic', model_id: 'claude-3' },
      ]);

      const result = await repo.getEnabledModelIds();

      expect(result).toBeInstanceOf(Set);
      expect(result.has('openai/gpt-4')).toBe(true);
      expect(result.has('anthropic/claude-3')).toBe(true);
      expect(result.size).toBe(2);
    });

    it('should return empty Set when no enabled models', async () => {
      mockAdapter.query.mockResolvedValueOnce([]);

      const result = await repo.getEnabledModelIds();

      expect(result.size).toBe(0);
    });

    it('should filter by is_enabled = true', async () => {
      mockAdapter.query.mockResolvedValueOnce([]);

      await repo.getEnabledModelIds('user-1');

      const sql = mockAdapter.query.mock.calls[0]![0] as string;
      expect(sql).toContain('is_enabled = true');
      const params = mockAdapter.query.mock.calls[0]![1] as unknown[];
      expect(params).toEqual(['user-1']);
    });

    it('should use default userId', async () => {
      mockAdapter.query.mockResolvedValueOnce([]);

      await repo.getEnabledModelIds();

      const params = mockAdapter.query.mock.calls[0]![1] as unknown[];
      expect(params).toEqual(['default']);
    });
  });

  describe('getDisabledModelIds', () => {
    it('should return a Set of disabled model IDs', async () => {
      mockAdapter.query.mockResolvedValueOnce([{ provider_id: 'openai', model_id: 'gpt-3.5' }]);

      const result = await repo.getDisabledModelIds();

      expect(result.has('openai/gpt-3.5')).toBe(true);
    });

    it('should filter by is_enabled = false', async () => {
      mockAdapter.query.mockResolvedValueOnce([]);

      await repo.getDisabledModelIds();

      const sql = mockAdapter.query.mock.calls[0]![0] as string;
      expect(sql).toContain('is_enabled = false');
    });
  });

  describe('getCustomModels', () => {
    it('should return only custom models', async () => {
      const row = makeModelConfigRow({ is_custom: true });
      mockAdapter.query.mockResolvedValueOnce([row]);

      const result = await repo.getCustomModels();

      expect(result).toHaveLength(1);
      expect(result[0].isCustom).toBe(true);
    });

    it('should filter by is_custom = true', async () => {
      mockAdapter.query.mockResolvedValueOnce([]);

      await repo.getCustomModels();

      const sql = mockAdapter.query.mock.calls[0]![0] as string;
      expect(sql).toContain('is_custom = true');
    });

    it('should return empty array when no custom models', async () => {
      mockAdapter.query.mockResolvedValueOnce([]);

      const result = await repo.getCustomModels();

      expect(result).toEqual([]);
    });
  });

  // =========================================================================
  // Custom Providers CRUD
  // =========================================================================

  describe('listProviders', () => {
    it('should return all custom providers for default user', async () => {
      mockAdapter.query.mockResolvedValueOnce([makeCustomProviderRow()]);

      const result = await repo.listProviders();

      expect(result).toHaveLength(1);
      expect(result[0].providerId).toBe('together-ai');
      expect(result[0].displayName).toBe('Together AI');
      expect(result[0].providerType).toBe('openai_compatible');
    });

    it('should return empty array when no providers exist', async () => {
      mockAdapter.query.mockResolvedValueOnce([]);

      const result = await repo.listProviders();

      expect(result).toEqual([]);
    });

    it('should order by display_name', async () => {
      mockAdapter.query.mockResolvedValueOnce([]);

      await repo.listProviders();

      const sql = mockAdapter.query.mock.calls[0]![0] as string;
      expect(sql).toContain('ORDER BY display_name');
    });

    it('should parse JSON config field', async () => {
      const row = makeCustomProviderRow({ config: '{"rateLimit":100}' });
      mockAdapter.query.mockResolvedValueOnce([row]);

      const result = await repo.listProviders();

      expect(result[0].config).toEqual({ rateLimit: 100 });
    });

    it('should convert null optional fields to undefined', async () => {
      const row = makeCustomProviderRow({
        api_base_url: null,
        api_key_setting: null,
      });
      mockAdapter.query.mockResolvedValueOnce([row]);

      const result = await repo.listProviders();

      expect(result[0].apiBaseUrl).toBeUndefined();
      expect(result[0].apiKeySetting).toBeUndefined();
    });
  });

  describe('getProvider', () => {
    it('should return a provider when found', async () => {
      mockAdapter.queryOne.mockResolvedValueOnce(makeCustomProviderRow());

      const result = await repo.getProvider('default', 'together-ai');

      expect(result).not.toBeNull();
      expect(result!.providerId).toBe('together-ai');
    });

    it('should return null when not found', async () => {
      mockAdapter.queryOne.mockResolvedValueOnce(null);

      const result = await repo.getProvider('default', 'nonexistent');

      expect(result).toBeNull();
    });
  });

  describe('upsertProvider', () => {
    it('should insert a new provider when none exists', async () => {
      // getProvider returns null
      mockAdapter.queryOne.mockResolvedValueOnce(null);
      // execute insert
      mockAdapter.execute.mockResolvedValueOnce({ changes: 1 });
      // getProvider after insert
      mockAdapter.queryOne.mockResolvedValueOnce(makeCustomProviderRow());

      const result = await repo.upsertProvider({
        providerId: 'together-ai',
        displayName: 'Together AI',
        apiBaseUrl: 'https://api.together.xyz/v1',
      });

      expect(result.providerId).toBe('together-ai');
      const sql = mockAdapter.execute.mock.calls[0]![0] as string;
      expect(sql).toContain('INSERT INTO custom_providers');
    });

    it('should update an existing provider', async () => {
      // getProvider returns existing
      mockAdapter.queryOne.mockResolvedValueOnce(makeCustomProviderRow());
      // execute update
      mockAdapter.execute.mockResolvedValueOnce({ changes: 1 });
      // getProvider after update
      mockAdapter.queryOne.mockResolvedValueOnce(
        makeCustomProviderRow({ display_name: 'Updated' })
      );

      const result = await repo.upsertProvider({
        providerId: 'together-ai',
        displayName: 'Updated',
      });

      expect(result.displayName).toBe('Updated');
      const sql = mockAdapter.execute.mock.calls[0]![0] as string;
      expect(sql).toContain('UPDATE custom_providers');
    });

    it('should throw when getProvider returns null after insert', async () => {
      mockAdapter.queryOne.mockResolvedValueOnce(null); // no existing
      mockAdapter.execute.mockResolvedValueOnce({ changes: 1 }); // insert
      mockAdapter.queryOne.mockResolvedValueOnce(null); // getProvider fails

      await expect(repo.upsertProvider({ providerId: 'x', displayName: 'X' })).rejects.toThrow(
        'Failed to upsert provider'
      );
    });

    it('should default providerType to openai_compatible', async () => {
      mockAdapter.queryOne.mockResolvedValueOnce(null);
      mockAdapter.execute.mockResolvedValueOnce({ changes: 1 });
      mockAdapter.queryOne.mockResolvedValueOnce(makeCustomProviderRow());

      await repo.upsertProvider({ providerId: 'test', displayName: 'Test' });

      const params = mockAdapter.execute.mock.calls[0]![1] as unknown[];
      expect(params[6]).toBe('openai_compatible');
    });

    it('should default isEnabled to true', async () => {
      mockAdapter.queryOne.mockResolvedValueOnce(null);
      mockAdapter.execute.mockResolvedValueOnce({ changes: 1 });
      mockAdapter.queryOne.mockResolvedValueOnce(makeCustomProviderRow());

      await repo.upsertProvider({ providerId: 'test', displayName: 'Test' });

      const params = mockAdapter.execute.mock.calls[0]![1] as unknown[];
      expect(params[7]).toBe(true);
    });

    it('should serialize config as JSON', async () => {
      mockAdapter.queryOne.mockResolvedValueOnce(null);
      mockAdapter.execute.mockResolvedValueOnce({ changes: 1 });
      mockAdapter.queryOne.mockResolvedValueOnce(makeCustomProviderRow());

      await repo.upsertProvider({
        providerId: 'test',
        displayName: 'Test',
        config: { key: 'value' },
      });

      const params = mockAdapter.execute.mock.calls[0]![1] as unknown[];
      expect(params[12]).toBe('{"key":"value"}');
    });
  });

  describe('updateProvider', () => {
    it('should update and return the provider', async () => {
      mockAdapter.queryOne.mockResolvedValueOnce(makeCustomProviderRow());
      mockAdapter.execute.mockResolvedValueOnce({ changes: 1 });
      mockAdapter.queryOne.mockResolvedValueOnce(
        makeCustomProviderRow({ display_name: 'Renamed' })
      );

      const result = await repo.updateProvider('default', 'together-ai', {
        displayName: 'Renamed',
      });

      expect(result).not.toBeNull();
      expect(result!.displayName).toBe('Renamed');
    });

    it('should return null if provider does not exist', async () => {
      mockAdapter.queryOne.mockResolvedValueOnce(null);

      const result = await repo.updateProvider('default', 'missing', {
        displayName: 'x',
      });

      expect(result).toBeNull();
      expect(mockAdapter.execute).not.toHaveBeenCalled();
    });

    // Regression (F961): billing fields in the update input were silently dropped.
    it('should write billing fields', async () => {
      mockAdapter.queryOne.mockResolvedValueOnce(makeCustomProviderRow());
      mockAdapter.execute.mockResolvedValueOnce({ changes: 1 });
      mockAdapter.queryOne.mockResolvedValueOnce(makeCustomProviderRow());

      await repo.updateProvider('default', 'together-ai', {
        billingType: 'subscription',
        subscriptionCostUsd: 9,
        subscriptionPlan: 'Pro',
        billingNotes: 'n',
      });

      const [sql, params] = mockAdapter.execute.mock.calls[0]! as [string, unknown[]];
      expect(sql).toContain('billing_type = COALESCE($10, billing_type)');
      expect(sql).toContain('billing_notes = COALESCE($13, billing_notes)');
      expect(params.slice(9)).toEqual(['subscription', 9, 'Pro', 'n']);
    });
  });

  describe('deleteProvider', () => {
    it('should delete provider and its models', async () => {
      // Delete models first, then delete provider
      mockAdapter.execute.mockResolvedValueOnce({ changes: 2 }); // delete models
      mockAdapter.execute.mockResolvedValueOnce({ changes: 1 }); // delete provider

      const result = await repo.deleteProvider('default', 'together-ai');

      expect(result).toBe(true);
      expect(mockAdapter.execute).toHaveBeenCalledTimes(2);

      const sql1 = mockAdapter.execute.mock.calls[0]![0] as string;
      expect(sql1).toContain('DELETE FROM user_model_configs');

      const sql2 = mockAdapter.execute.mock.calls[1]![0] as string;
      expect(sql2).toContain('DELETE FROM custom_providers');
    });

    it('should return false when provider not found', async () => {
      mockAdapter.execute.mockResolvedValueOnce({ changes: 0 }); // delete models
      mockAdapter.execute.mockResolvedValueOnce({ changes: 0 }); // delete provider

      const result = await repo.deleteProvider('default', 'nonexistent');

      expect(result).toBe(false);
    });
  });

  describe('toggleProvider', () => {
    it('should toggle provider enabled status', async () => {
      mockAdapter.execute.mockResolvedValueOnce({ changes: 1 });

      const result = await repo.toggleProvider('default', 'together-ai', false);

      expect(result).toBe(true);
      const params = mockAdapter.execute.mock.calls[0]![1] as unknown[];
      expect(params[0]).toBe(false);
    });

    it('should return false when provider not found', async () => {
      mockAdapter.execute.mockResolvedValueOnce({ changes: 0 });

      const result = await repo.toggleProvider('default', 'missing', true);

      expect(result).toBe(false);
    });
  });

  describe('getEnabledProviderIds', () => {
    it('should return a Set of enabled provider IDs', async () => {
      mockAdapter.query.mockResolvedValueOnce([
        { provider_id: 'together-ai' },
        { provider_id: 'fal-ai' },
      ]);

      const result = await repo.getEnabledProviderIds();

      expect(result).toBeInstanceOf(Set);
      expect(result.has('together-ai')).toBe(true);
      expect(result.has('fal-ai')).toBe(true);
    });

    it('should return empty Set when none enabled', async () => {
      mockAdapter.query.mockResolvedValueOnce([]);

      const result = await repo.getEnabledProviderIds();

      expect(result.size).toBe(0);
    });
  });

  // =========================================================================
  // User Provider Configs CRUD
  // =========================================================================

  describe('listUserProviderConfigs', () => {
    it('should return all user provider configs', async () => {
      mockAdapter.query.mockResolvedValueOnce([makeUserProviderConfigRow()]);

      const result = await repo.listUserProviderConfigs();

      expect(result).toHaveLength(1);
      expect(result[0].providerId).toBe('openai');
      expect(result[0].baseUrl).toBe('https://custom.openai.example.com');
      expect(result[0].config).toEqual({ timeout: 30 });
    });

    it('should order by provider_id', async () => {
      mockAdapter.query.mockResolvedValueOnce([]);

      await repo.listUserProviderConfigs();

      const sql = mockAdapter.query.mock.calls[0]![0] as string;
      expect(sql).toContain('ORDER BY provider_id');
    });

    it('should convert null fields to undefined', async () => {
      const row = makeUserProviderConfigRow({
        base_url: null,
        provider_type: null,
        api_key_env: null,
        notes: null,
      });
      mockAdapter.query.mockResolvedValueOnce([row]);

      const result = await repo.listUserProviderConfigs();

      expect(result[0].baseUrl).toBeUndefined();
      expect(result[0].providerType).toBeUndefined();
      expect(result[0].apiKeyEnv).toBeUndefined();
      expect(result[0].notes).toBeUndefined();
    });
  });

  describe('getUserProviderConfig', () => {
    it('should return config when found', async () => {
      mockAdapter.queryOne.mockResolvedValueOnce(makeUserProviderConfigRow());

      const result = await repo.getUserProviderConfig('default', 'openai');

      expect(result).not.toBeNull();
      expect(result!.providerId).toBe('openai');
    });

    it('should return null when not found', async () => {
      mockAdapter.queryOne.mockResolvedValueOnce(null);

      const result = await repo.getUserProviderConfig('default', 'nonexistent');

      expect(result).toBeNull();
    });
  });

  describe('upsertUserProviderConfig', () => {
    it('should insert when no existing config', async () => {
      mockAdapter.queryOne.mockResolvedValueOnce(null); // no existing
      mockAdapter.execute.mockResolvedValueOnce({ changes: 1 });
      mockAdapter.queryOne.mockResolvedValueOnce(makeUserProviderConfigRow());

      const result = await repo.upsertUserProviderConfig({
        providerId: 'openai',
        baseUrl: 'https://custom.openai.example.com',
      });

      expect(result.providerId).toBe('openai');
      const sql = mockAdapter.execute.mock.calls[0]![0] as string;
      expect(sql).toContain('INSERT INTO user_provider_configs');
    });

    it('should update when existing config found', async () => {
      mockAdapter.queryOne.mockResolvedValueOnce(makeUserProviderConfigRow());
      mockAdapter.execute.mockResolvedValueOnce({ changes: 1 });
      mockAdapter.queryOne.mockResolvedValueOnce(
        makeUserProviderConfigRow({ base_url: 'https://new.url' })
      );

      const result = await repo.upsertUserProviderConfig({
        providerId: 'openai',
        baseUrl: 'https://new.url',
      });

      expect(result.baseUrl).toBe('https://new.url');
      const sql = mockAdapter.execute.mock.calls[0]![0] as string;
      expect(sql).toContain('UPDATE user_provider_configs');
    });

    it('should throw when config not found after upsert', async () => {
      mockAdapter.queryOne.mockResolvedValueOnce(null);
      mockAdapter.execute.mockResolvedValueOnce({ changes: 1 });
      mockAdapter.queryOne.mockResolvedValueOnce(null);

      await expect(repo.upsertUserProviderConfig({ providerId: 'openai' })).rejects.toThrow(
        'Failed to upsert user provider config'
      );
    });

    it('should default isEnabled to true', async () => {
      mockAdapter.queryOne.mockResolvedValueOnce(null);
      mockAdapter.execute.mockResolvedValueOnce({ changes: 1 });
      mockAdapter.queryOne.mockResolvedValueOnce(makeUserProviderConfigRow());

      await repo.upsertUserProviderConfig({ providerId: 'openai' });

      const params = mockAdapter.execute.mock.calls[0]![1] as unknown[];
      expect(params[5]).toBe(true); // isEnabled !== false
    });

    // Regression (F961): billing edits from PUT /providers/:id/config were never written.
    it('should write billing fields on insert (defaulting to pay-per-use)', async () => {
      mockAdapter.queryOne.mockResolvedValueOnce(null);
      mockAdapter.execute.mockResolvedValueOnce({ changes: 1 });
      mockAdapter.queryOne.mockResolvedValueOnce(makeUserProviderConfigRow());
      mockAdapter.queryOne.mockResolvedValueOnce(null);
      mockAdapter.execute.mockResolvedValueOnce({ changes: 1 });
      mockAdapter.queryOne.mockResolvedValueOnce(makeUserProviderConfigRow());

      await repo.upsertUserProviderConfig({
        providerId: 'openai',
        billingType: 'subscription',
        subscriptionCostUsd: 20,
        subscriptionPlan: 'Plus',
      });
      await repo.upsertUserProviderConfig({ providerId: 'anthropic' });

      const [sql, params] = mockAdapter.execute.mock.calls[0]! as [string, unknown[]];
      expect(sql).toContain('billing_type, subscription_cost_usd, subscription_plan');
      expect(params.slice(11)).toEqual(['subscription', 20, 'Plus']);
      const defaults = mockAdapter.execute.mock.calls[1]![1] as unknown[];
      expect(defaults.slice(11)).toEqual(['pay-per-use', null, null]);
    });

    it('should write billing fields on update and keep them when omitted', async () => {
      mockAdapter.queryOne.mockResolvedValueOnce(makeUserProviderConfigRow());
      mockAdapter.execute.mockResolvedValueOnce({ changes: 1 });
      mockAdapter.queryOne.mockResolvedValueOnce(makeUserProviderConfigRow());
      mockAdapter.queryOne.mockResolvedValueOnce(makeUserProviderConfigRow());
      mockAdapter.execute.mockResolvedValueOnce({ changes: 1 });
      mockAdapter.queryOne.mockResolvedValueOnce(makeUserProviderConfigRow());

      await repo.upsertUserProviderConfig({ providerId: 'openai', billingType: 'free' });
      await repo.upsertUserProviderConfig({ providerId: 'openai', notes: 'only notes' });

      const [sql, params] = mockAdapter.execute.mock.calls[0]! as [string, unknown[]];
      expect(sql).toContain('billing_type = COALESCE($10, billing_type)');
      expect(params.slice(9)).toEqual(['free', null, null]);
      const omitted = mockAdapter.execute.mock.calls[1]![1] as unknown[];
      expect(omitted.slice(9)).toEqual([null, null, null]);
    });
  });

  describe('updateUserProviderConfig', () => {
    it('should update and return the config', async () => {
      mockAdapter.queryOne.mockResolvedValueOnce(makeUserProviderConfigRow());
      mockAdapter.execute.mockResolvedValueOnce({ changes: 1 });
      mockAdapter.queryOne.mockResolvedValueOnce(
        makeUserProviderConfigRow({ notes: 'Updated notes' })
      );

      const result = await repo.updateUserProviderConfig('default', 'openai', {
        notes: 'Updated notes',
      });

      expect(result).not.toBeNull();
      expect(result!.notes).toBe('Updated notes');
    });

    it('should return null if config does not exist', async () => {
      mockAdapter.queryOne.mockResolvedValueOnce(null);

      const result = await repo.updateUserProviderConfig('default', 'missing', {
        notes: 'x',
      });

      expect(result).toBeNull();
      expect(mockAdapter.execute).not.toHaveBeenCalled();
    });

    // Regression (F961)
    it('should write billing fields', async () => {
      mockAdapter.queryOne.mockResolvedValueOnce(makeUserProviderConfigRow());
      mockAdapter.execute.mockResolvedValueOnce({ changes: 1 });
      mockAdapter.queryOne.mockResolvedValueOnce(makeUserProviderConfigRow());

      await repo.updateUserProviderConfig('default', 'openai', {
        billingType: 'subscription',
        subscriptionCostUsd: 12.5,
        subscriptionPlan: 'Team',
      });

      const [sql, params] = mockAdapter.execute.mock.calls[0]! as [string, unknown[]];
      expect(sql).toContain('subscription_plan = COALESCE($12, subscription_plan)');
      expect(params.slice(9)).toEqual(['subscription', 12.5, 'Team']);
    });
  });

  describe('deleteUserProviderConfig', () => {
    it('should return true when deletion succeeds', async () => {
      mockAdapter.execute.mockResolvedValueOnce({ changes: 1 });

      const result = await repo.deleteUserProviderConfig('default', 'openai');

      expect(result).toBe(true);
    });

    it('should return false when config not found', async () => {
      mockAdapter.execute.mockResolvedValueOnce({ changes: 0 });

      const result = await repo.deleteUserProviderConfig('default', 'missing');

      expect(result).toBe(false);
    });
  });

  describe('toggleUserProviderConfig', () => {
    it('should toggle existing config', async () => {
      // getUserProviderConfig returns existing
      mockAdapter.queryOne.mockResolvedValueOnce(makeUserProviderConfigRow());
      // execute update
      mockAdapter.execute.mockResolvedValueOnce({ changes: 1 });

      const result = await repo.toggleUserProviderConfig('default', 'openai', false);

      expect(result).toBe(true);
      const sql = mockAdapter.execute.mock.calls[0]![0] as string;
      expect(sql).toContain('UPDATE user_provider_configs');
    });

    it('should create config when not existing and toggle', async () => {
      // getUserProviderConfig returns null (no existing)
      mockAdapter.queryOne.mockResolvedValueOnce(null);
      // upsertUserProviderConfig: getUserProviderConfig again (inside upsert)
      mockAdapter.queryOne.mockResolvedValueOnce(null);
      // execute insert
      mockAdapter.execute.mockResolvedValueOnce({ changes: 1 });
      // getUserProviderConfig after insert
      mockAdapter.queryOne.mockResolvedValueOnce(makeUserProviderConfigRow({ is_enabled: false }));

      const result = await repo.toggleUserProviderConfig('default', 'openai', false);

      expect(result).toBe(true);
    });

    it('should return false when update changes nothing', async () => {
      mockAdapter.queryOne.mockResolvedValueOnce(makeUserProviderConfigRow());
      mockAdapter.execute.mockResolvedValueOnce({ changes: 0 });

      const result = await repo.toggleUserProviderConfig('default', 'openai', true);

      expect(result).toBe(false);
    });
  });

  describe('getDisabledBuiltinProviderIds', () => {
    it('should return disabled provider IDs as a Set', async () => {
      mockAdapter.query.mockResolvedValueOnce([
        { provider_id: 'google' },
        { provider_id: 'anthropic' },
      ]);

      const result = await repo.getDisabledBuiltinProviderIds();

      expect(result).toBeInstanceOf(Set);
      expect(result.has('google')).toBe(true);
      expect(result.has('anthropic')).toBe(true);
    });

    it('should filter by is_enabled = false', async () => {
      mockAdapter.query.mockResolvedValueOnce([]);

      await repo.getDisabledBuiltinProviderIds();

      const sql = mockAdapter.query.mock.calls[0]![0] as string;
      expect(sql).toContain('is_enabled = false');
    });
  });

  describe('getProviderOverride', () => {
    it('should return override when config exists', async () => {
      mockAdapter.queryOne.mockResolvedValueOnce(makeUserProviderConfigRow());

      const result = await repo.getProviderOverride('default', 'openai');

      expect(result).not.toBeNull();
      expect(result!.baseUrl).toBe('https://custom.openai.example.com');
      expect(result!.providerType).toBe('openai_compatible');
    });

    it('should return null when no config exists', async () => {
      mockAdapter.queryOne.mockResolvedValueOnce(null);

      const result = await repo.getProviderOverride('default', 'nonexistent');

      expect(result).toBeNull();
    });
  });

  // =========================================================================
  // Bulk delete / Reset
  // =========================================================================

  describe('deleteAllUserProviderConfigs', () => {
    it('should return count of deleted rows', async () => {
      mockAdapter.execute.mockResolvedValueOnce({ changes: 5 });

      const result = await repo.deleteAllUserProviderConfigs();

      expect(result).toBe(5);
      const sql = mockAdapter.execute.mock.calls[0]![0] as string;
      expect(sql).toContain('DELETE FROM user_provider_configs');
    });

    it('should return 0 when none deleted', async () => {
      mockAdapter.execute.mockResolvedValueOnce({ changes: 0 });

      const result = await repo.deleteAllUserProviderConfigs();

      expect(result).toBe(0);
    });

    it('should use default userId', async () => {
      mockAdapter.execute.mockResolvedValueOnce({ changes: 0 });

      await repo.deleteAllUserProviderConfigs();

      const params = mockAdapter.execute.mock.calls[0]![1] as unknown[];
      expect(params).toEqual(['default']);
    });
  });

  describe('deleteAllUserModelConfigs', () => {
    it('should return count of deleted rows', async () => {
      mockAdapter.execute.mockResolvedValueOnce({ changes: 10 });

      const result = await repo.deleteAllUserModelConfigs();

      expect(result).toBe(10);
      const sql = mockAdapter.execute.mock.calls[0]![0] as string;
      expect(sql).toContain('DELETE FROM user_model_configs');
    });
  });

  describe('deleteAllCustomProviders', () => {
    it('should return count of deleted rows', async () => {
      mockAdapter.execute.mockResolvedValueOnce({ changes: 3 });

      const result = await repo.deleteAllCustomProviders();

      expect(result).toBe(3);
      const sql = mockAdapter.execute.mock.calls[0]![0] as string;
      expect(sql).toContain('DELETE FROM custom_providers');
    });
  });

  describe('fullReset', () => {
    it('should delete all configs and return counts', async () => {
      mockAdapter.execute.mockResolvedValueOnce({ changes: 2 }); // provider configs
      mockAdapter.execute.mockResolvedValueOnce({ changes: 5 }); // model configs
      mockAdapter.execute.mockResolvedValueOnce({ changes: 1 }); // custom providers

      const result = await repo.fullReset();

      expect(result).toEqual({
        providerConfigs: 2,
        modelConfigs: 5,
        customProviders: 1,
      });
      expect(mockAdapter.execute).toHaveBeenCalledTimes(3);
    });

    it('should return zeros when nothing to delete', async () => {
      mockAdapter.execute.mockResolvedValueOnce({ changes: 0 });
      mockAdapter.execute.mockResolvedValueOnce({ changes: 0 });
      mockAdapter.execute.mockResolvedValueOnce({ changes: 0 });

      const result = await repo.fullReset();

      expect(result).toEqual({
        providerConfigs: 0,
        modelConfigs: 0,
        customProviders: 0,
      });
    });

    it('should use specified userId', async () => {
      mockAdapter.execute.mockResolvedValueOnce({ changes: 0 });
      mockAdapter.execute.mockResolvedValueOnce({ changes: 0 });
      mockAdapter.execute.mockResolvedValueOnce({ changes: 0 });

      await repo.fullReset('user-42');

      for (let i = 0; i < 3; i++) {
        const params = mockAdapter.execute.mock.calls[i]![1] as unknown[];
        expect(params).toEqual(['user-42']);
      }
    });
  });

  // =========================================================================
  // Factory
  // =========================================================================

  // =========================================================================
  // Runtime override snapshot (sync reads for the LLM router / cost calc)
  // =========================================================================

  describe('runtime override snapshot', () => {
    beforeEach(async () => {
      // Known baseline: gpt-4 has a full override, a toggle-only row has none,
      // PG NUMERIC prices may arrive as strings.
      mockAdapter.query.mockResolvedValueOnce([
        makeModelConfigRow({ max_output: 1024, context_window: 32000 }),
        makeModelConfigRow({
          model_id: 'toggle-only',
          pricing_input: null,
          pricing_output: null,
          context_window: null,
          max_output: null,
          is_enabled: false,
        }),
        makeModelConfigRow({
          model_id: 'numeric',
          pricing_input: '1.5',
          pricing_output: '0',
          context_window: null,
          max_output: 0,
        }),
      ]);
      await repo.loadRuntimeOverrides();
      vi.clearAllMocks();
    });

    it('loads overrides for the local owner and skips rows without values', () => {
      expect(repo.getRuntimeOverrideSync('openai', 'gpt-4')).toEqual({
        contextWindow: 32000,
        maxOutput: 1024,
        pricingInput: 30,
        pricingOutput: 60,
      });
      expect(repo.getRuntimeOverrideSync('openai', 'toggle-only')).toBeUndefined();
      // string prices coerced, a 0 max output is not a usable limit
      expect(repo.getRuntimeOverrideSync('openai', 'numeric')).toEqual({
        contextWindow: undefined,
        maxOutput: undefined,
        pricingInput: 1.5,
        pricingOutput: 0,
      });
      // fresh snapshot: reads do not hit the DB
      expect(mockAdapter.query).not.toHaveBeenCalled();
    });

    it('upsert/update write through; another user does not', async () => {
      mockAdapter.queryOne.mockResolvedValueOnce(null);
      mockAdapter.queryOne.mockResolvedValueOnce(
        makeModelConfigRow({ provider_id: 'anthropic', model_id: 'claude', max_output: 2048 })
      );
      await repo.upsertModel({ providerId: 'anthropic', modelId: 'claude', maxOutput: 2048 });
      expect(repo.getRuntimeOverrideSync('anthropic', 'claude')?.maxOutput).toBe(2048);

      mockAdapter.queryOne.mockResolvedValueOnce(makeModelConfigRow());
      mockAdapter.queryOne.mockResolvedValueOnce(makeModelConfigRow({ max_output: 4000 }));
      await repo.updateModel('default', 'openai', 'gpt-4', { maxOutput: 4000 });
      expect(repo.getRuntimeOverrideSync('openai', 'gpt-4')?.maxOutput).toBe(4000);

      mockAdapter.queryOne.mockResolvedValueOnce(null);
      mockAdapter.queryOne.mockResolvedValueOnce(
        makeModelConfigRow({ user_id: 'other', max_output: 1 })
      );
      await repo.upsertModel({
        userId: 'other',
        providerId: 'openai',
        modelId: 'gpt-4',
        maxOutput: 1,
      });
      expect(repo.getRuntimeOverrideSync('openai', 'gpt-4')?.maxOutput).toBe(4000);
    });

    it('delete, provider delete and full reset drop overrides', async () => {
      mockAdapter.queryOne.mockResolvedValueOnce(null);
      mockAdapter.queryOne.mockResolvedValueOnce(
        makeModelConfigRow({ provider_id: 'proxy', model_id: 'm', max_output: 10 })
      );
      await repo.upsertModel({ providerId: 'proxy', modelId: 'm', maxOutput: 10 });

      await repo.deleteModel('default', 'openai', 'gpt-4');
      expect(repo.getRuntimeOverrideSync('openai', 'gpt-4')).toBeUndefined();
      expect(repo.getRuntimeOverrideSync('openai', 'numeric')).toBeDefined();

      await repo.deleteProvider('default', 'proxy');
      expect(repo.getRuntimeOverrideSync('proxy', 'm')).toBeUndefined();
      expect(repo.getRuntimeOverrideSync('openai', 'numeric')).toBeDefined();

      await repo.fullReset('default');
      expect(repo.getRuntimeOverrideSync('openai', 'numeric')).toBeUndefined();
    });

    it('a delete that lands while a reload is in flight is not resurrected by the stale result', async () => {
      let releaseStale!: (rows: unknown[]) => void;
      mockAdapter.query
        .mockImplementationOnce(() => new Promise((resolve) => (releaseStale = resolve)))
        .mockResolvedValueOnce([]); // the retried SELECT sees the delete

      const loading = repo.loadRuntimeOverrides();
      await repo.deleteModel('default', 'openai', 'gpt-4');
      releaseStale([makeModelConfigRow({ max_output: 1024 })]); // read before the delete committed
      await loading;

      expect(repo.getRuntimeOverrideSync('openai', 'gpt-4')).toBeUndefined();
      expect(mockAdapter.query).toHaveBeenCalledTimes(2);
    });

    it('does not touch the DB while the adapter is not connected, and a failed load never throws', async () => {
      const connected = vi.spyOn(mockAdapter, 'isConnected').mockReturnValue(false);
      try {
        await repo.loadRuntimeOverrides();
        expect(mockAdapter.query).not.toHaveBeenCalled();
      } finally {
        connected.mockRestore();
      }
      mockAdapter.query.mockRejectedValueOnce(new Error('db down'));
      await expect(repo.loadRuntimeOverrides()).resolves.toBeUndefined();
      // the previous snapshot is kept
      expect(repo.getRuntimeOverrideSync('openai', 'gpt-4')?.maxOutput).toBe(1024);
    });
  });

  // =========================================================================
  // Provider billing snapshot (sync reads for core calculateCost)
  // =========================================================================

  describe('provider billing snapshot', () => {
    beforeEach(async () => {
      // user_provider_configs first, then custom_providers
      mockAdapter.query
        .mockResolvedValueOnce([
          makeUserProviderConfigRow({ billing_type: 'subscription' }),
          makeUserProviderConfigRow({ provider_id: 'google', billing_type: null }),
        ])
        .mockResolvedValueOnce([
          makeCustomProviderRow({ provider_id: 'together-ai', billing_type: 'free' }),
          makeCustomProviderRow({ provider_id: 'openai', billing_type: 'free' }),
          makeCustomProviderRow({ provider_id: 'odd', billing_type: 'bogus' }),
        ]);
      await repo.loadProviderBillingTypes();
      vi.clearAllMocks();
    });

    it('loads both tables; an override row wins over a custom row; unknown values bill per use', async () => {
      expect(repo.getProviderBillingTypeSync('openai')).toBe('subscription');
      expect(repo.getProviderBillingTypeSync('google')).toBe('pay-per-use');
      expect(repo.getProviderBillingTypeSync('together-ai')).toBe('free');
      expect(repo.getProviderBillingTypeSync('odd')).toBe('pay-per-use');
      expect(repo.getProviderBillingTypeSync('unknown')).toBeUndefined();
      await repo.ensureProviderBillingTypesLoaded();
      // fresh snapshot: reads do not hit the DB
      expect(mockAdapter.query).not.toHaveBeenCalled();
    });

    it('provider writes go through; another user does not', async () => {
      mockAdapter.queryOne.mockResolvedValueOnce(makeUserProviderConfigRow());
      mockAdapter.queryOne.mockResolvedValueOnce(
        makeUserProviderConfigRow({ billing_type: 'free' })
      );
      await repo.updateUserProviderConfig('default', 'openai', { billingType: 'free' });
      expect(repo.getProviderBillingTypeSync('openai')).toBe('free');

      await repo.deleteUserProviderConfig('default', 'openai');
      // falls back to the custom_providers row for the same id
      expect(repo.getProviderBillingTypeSync('openai')).toBe('free');

      mockAdapter.queryOne.mockResolvedValueOnce(makeCustomProviderRow());
      mockAdapter.queryOne.mockResolvedValueOnce(
        makeCustomProviderRow({ billing_type: 'pay-per-use' })
      );
      await repo.updateProvider('default', 'together-ai', { billingType: 'pay-per-use' });
      expect(repo.getProviderBillingTypeSync('together-ai')).toBe('pay-per-use');

      mockAdapter.queryOne.mockResolvedValueOnce(null);
      mockAdapter.queryOne.mockResolvedValueOnce(
        makeUserProviderConfigRow({ user_id: 'other', provider_id: 'google', billing_type: 'free' })
      );
      await repo.upsertUserProviderConfig({
        userId: 'other',
        providerId: 'google',
        billingType: 'free',
      });
      expect(repo.getProviderBillingTypeSync('google')).toBe('pay-per-use');

      await repo.deleteProvider('default', 'openai');
      expect(repo.getProviderBillingTypeSync('openai')).toBeUndefined();
      await repo.fullReset('default');
      expect(repo.getProviderBillingTypeSync('together-ai')).toBeUndefined();
      expect(repo.getProviderBillingTypeSync('google')).toBeUndefined();
    });

    it('a delete that lands while a reload is in flight is not resurrected by the stale result', async () => {
      let releaseStale!: (rows: unknown[]) => void;
      mockAdapter.query
        .mockImplementationOnce(() => new Promise((resolve) => (releaseStale = resolve)))
        .mockResolvedValueOnce([]) // stale custom_providers read
        .mockResolvedValueOnce([]) // retried reads see the delete
        .mockResolvedValueOnce([]);

      const loading = repo.loadProviderBillingTypes();
      await repo.deleteUserProviderConfig('default', 'openai');
      releaseStale([makeUserProviderConfigRow({ billing_type: 'subscription' })]);
      await loading;

      expect(repo.getProviderBillingTypeSync('openai')).toBeUndefined();
      expect(mockAdapter.query).toHaveBeenCalledTimes(4);
    });

    it('a failed load never throws and keeps the previous snapshot', async () => {
      mockAdapter.query.mockRejectedValueOnce(new Error('db down'));
      await expect(repo.loadProviderBillingTypes()).resolves.toBeUndefined();
      expect(repo.getProviderBillingTypeSync('openai')).toBe('subscription');
    });
  });

  describe('createModelConfigsRepository', () => {
    it('should be importable and return a ModelConfigsRepository', async () => {
      const { createModelConfigsRepository } = await import('./model-configs.js');
      const r = createModelConfigsRepository();
      expect(r).toBeInstanceOf(ModelConfigsRepository);
    });
  });
});
