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

/** The columns the last INSERT … ON CONFLICT wrote, and the ones it updates on conflict. */
function lastUpsert() {
  const [sql, params] = mockAdapter.queryOne.mock.calls.at(-1)! as unknown as [string, unknown[]];
  const [, table, columns] = /INSERT INTO (\w+) \(([^)]*)\)/.exec(sql)!;
  return {
    table,
    key: /ON CONFLICT \(([^)]*)\)/.exec(sql)![1],
    values: Object.fromEntries(columns!.split(', ').map((column, i) => [column, params[i]])),
    updated: [...sql.matchAll(/(\w+) = EXCLUDED\.\1/g)].map((m) => m[1]),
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
    it('writes the given values in one statement and returns the row', async () => {
      mockAdapter.queryOne.mockResolvedValueOnce(makeModelConfigRow());

      const result = await repo.upsertModel({
        providerId: 'openai',
        modelId: 'gpt-4',
        displayName: 'GPT-4',
        capabilities: ['chat', 'code'],
        pricingInput: 0,
        isEnabled: false,
        config: { temperature: 0.5 },
      });

      expect(result.modelId).toBe('gpt-4');
      expect(mockAdapter.queryOne).toHaveBeenCalledOnce();
      const { table, key, values } = lastUpsert();
      expect(table).toBe('user_model_configs');
      expect(key).toBe('user_id, provider_id, model_id');
      expect(values).toMatchObject({
        user_id: 'default',
        provider_id: 'openai',
        model_id: 'gpt-4',
        display_name: 'GPT-4',
        capabilities: '["chat","code"]',
        pricing_input: 0,
        is_enabled: false,
        config: '{"temperature":0.5}',
      });
    });

    it('leaves an omitted value alone and clears one that is null', async () => {
      mockAdapter.queryOne.mockResolvedValueOnce(makeModelConfigRow());

      await repo.upsertModel({ providerId: 'openai', modelId: 'gpt-4', contextWindow: null });

      const { values, updated } = lastUpsert();
      expect(updated).toEqual(['context_window', 'updated_at']);
      expect(values.context_window).toBeNull();
      expect(values).not.toHaveProperty('max_output');
      // the column defaults apply on insert
      expect(values).not.toHaveProperty('capabilities');
      expect(values).not.toHaveProperty('is_enabled');
    });

    it('sets id, creation time and isCustom only when the row is created', async () => {
      mockAdapter.queryOne.mockResolvedValueOnce(makeModelConfigRow());

      await repo.upsertModel({ providerId: 'openai', modelId: 'gpt-4', isCustom: true });

      const { values, updated } = lastUpsert();
      expect(values).toMatchObject({ id: expect.any(String), is_custom: true });
      expect(updated).toEqual(['updated_at']);
    });

    it('throws when no row comes back', async () => {
      mockAdapter.queryOne.mockResolvedValueOnce(null);
      await expect(repo.upsertModel({ providerId: 'openai', modelId: 'gpt-4' })).rejects.toThrow(
        'Failed to save'
      );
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
    it('writes the given values in one statement and returns the row', async () => {
      mockAdapter.queryOne.mockResolvedValueOnce(makeCustomProviderRow());

      const result = await repo.upsertProvider({
        providerId: 'together-ai',
        displayName: 'Together AI',
        apiBaseUrl: 'https://api.together.xyz/v1',
        config: { key: 'value' },
      });

      expect(result.providerId).toBe('together-ai');
      expect(mockAdapter.queryOne).toHaveBeenCalledOnce();
      const { table, key, values, updated } = lastUpsert();
      expect(table).toBe('custom_providers');
      expect(key).toBe('user_id, provider_id');
      expect(values).toMatchObject({
        user_id: 'default',
        display_name: 'Together AI',
        api_base_url: 'https://api.together.xyz/v1',
        config: '{"key":"value"}',
      });
      expect(updated).toEqual(['display_name', 'api_base_url', 'config', 'updated_at']);
    });

    it('never writes an empty value to a column that needs one', async () => {
      mockAdapter.queryOne.mockResolvedValueOnce(makeCustomProviderRow());

      await repo.upsertProvider({
        providerId: 'test',
        displayName: 'Test',
        providerType: '' as never,
        billingType: null as never,
        isEnabled: null as never,
      });

      expect(lastUpsert().updated).toEqual(['display_name', 'updated_at']);
    });
  });

  describe('updateProvider', () => {
    it('updates only the given values and returns the provider', async () => {
      mockAdapter.queryOne.mockResolvedValueOnce(
        makeCustomProviderRow({ display_name: 'Renamed' })
      );

      const result = await repo.updateProvider('default', 'together-ai', {
        displayName: 'Renamed',
        billingType: 'subscription',
        subscriptionCostUsd: 9,
        billingNotes: null,
      });

      expect(result!.displayName).toBe('Renamed');
      const [sql, params] = mockAdapter.queryOne.mock.calls[0]! as unknown as [string, unknown[]];
      expect(sql).toContain('UPDATE custom_providers SET');
      expect(sql).toContain(
        'display_name = $3, billing_type = $4, subscription_cost_usd = $5, billing_notes = $6, updated_at = $7'
      );
      expect(params).toEqual([
        'default',
        'together-ai',
        'Renamed',
        'subscription',
        9,
        null,
        expect.any(String),
      ]);
    });

    it('returns null if the provider does not exist', async () => {
      mockAdapter.queryOne.mockResolvedValueOnce(null);
      expect(await repo.updateProvider('default', 'missing', { displayName: 'x' })).toBeNull();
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
    it('reports whether there was a provider to switch', async () => {
      mockAdapter.queryOne.mockResolvedValueOnce(makeCustomProviderRow({ is_enabled: false }));
      expect(await repo.toggleProvider('default', 'together-ai', false)).toBe(true);
      const [sql, params] = mockAdapter.queryOne.mock.calls[0]! as unknown as [string, unknown[]];
      expect(sql).toContain('is_enabled = $3');
      expect(params[2]).toBe(false);

      mockAdapter.queryOne.mockResolvedValueOnce(null);
      expect(await repo.toggleProvider('default', 'missing', true)).toBe(false);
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
    // Regression (F961): billing edits from PUT /providers/:id/config were never written.
    it('writes the given values in one statement and returns the row', async () => {
      mockAdapter.queryOne.mockResolvedValueOnce(makeUserProviderConfigRow());

      const result = await repo.upsertUserProviderConfig({
        providerId: 'openai',
        baseUrl: '',
        billingType: 'subscription',
        subscriptionCostUsd: null,
        subscriptionPlan: 'Plus',
      });

      expect(result.providerId).toBe('openai');
      expect(mockAdapter.queryOne).toHaveBeenCalledOnce();
      const { table, key, values, updated } = lastUpsert();
      expect(table).toBe('user_provider_configs');
      expect(key).toBe('user_id, provider_id');
      expect(values).toMatchObject({
        user_id: 'default',
        base_url: '',
        billing_type: 'subscription',
        subscription_cost_usd: null,
        subscription_plan: 'Plus',
      });
      expect(updated).not.toContain('notes');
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
    it('writes the state and nothing else, with or without a row', async () => {
      mockAdapter.queryOne.mockResolvedValueOnce(makeUserProviderConfigRow({ is_enabled: false }));

      await repo.toggleUserProviderConfig('default', 'openai', false);

      const { values, updated } = lastUpsert();
      expect(values.is_enabled).toBe(false);
      expect(updated).toEqual(['is_enabled', 'updated_at']);
    });
  });

  // =========================================================================
  // Bulk delete / Reset
  // =========================================================================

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

    it('writes go through; another user does not', async () => {
      mockAdapter.queryOne.mockResolvedValueOnce(
        makeModelConfigRow({ provider_id: 'anthropic', model_id: 'claude', max_output: 2048 })
      );
      await repo.upsertModel({ providerId: 'anthropic', modelId: 'claude', maxOutput: 2048 });
      expect(repo.getRuntimeOverrideSync('anthropic', 'claude')?.maxOutput).toBe(2048);

      mockAdapter.queryOne.mockResolvedValueOnce(makeModelConfigRow({ max_output: 4000 }));
      await repo.upsertModel({ providerId: 'openai', modelId: 'gpt-4', maxOutput: 4000 });
      expect(repo.getRuntimeOverrideSync('openai', 'gpt-4')?.maxOutput).toBe(4000);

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

    it('does not ask a database that is down again on every read', async () => {
      vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 6 * 60_000 });
      try {
        mockAdapter.query.mockRejectedValue(new Error('db down'));
        for (let i = 0; i < 3; i++) {
          repo.getRuntimeOverrideSync('openai', 'gpt-4');
          await new Promise((resolve) => setTimeout(resolve, 0));
        }
        expect(mockAdapter.query).toHaveBeenCalledTimes(1);

        vi.setSystemTime(Date.now() + 31_000);
        repo.getRuntimeOverrideSync('openai', 'gpt-4');
        await repo.loadRuntimeOverrides();
        expect(mockAdapter.query).toHaveBeenCalledTimes(2);
      } finally {
        mockAdapter.query.mockReset().mockResolvedValue([]);
        vi.useRealTimers();
      }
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
      mockAdapter.queryOne.mockResolvedValueOnce(
        makeUserProviderConfigRow({ billing_type: 'free' })
      );
      await repo.upsertUserProviderConfig({ providerId: 'openai', billingType: 'free' });
      expect(repo.getProviderBillingTypeSync('openai')).toBe('free');

      await repo.deleteUserProviderConfig('default', 'openai');
      // falls back to the custom_providers row for the same id
      expect(repo.getProviderBillingTypeSync('openai')).toBe('free');

      mockAdapter.queryOne.mockResolvedValueOnce(
        makeCustomProviderRow({ billing_type: 'pay-per-use' })
      );
      await repo.updateProvider('default', 'together-ai', { billingType: 'pay-per-use' });
      expect(repo.getProviderBillingTypeSync('together-ai')).toBe('pay-per-use');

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
});
