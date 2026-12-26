/**
 * AI Model Configs Repository
 *
 * Manages user model configurations (overrides for models.dev data)
 * and custom providers (aggregators like fal.ai, together.ai, etc.)
 */

import { BaseRepository, parseJsonField } from './base.js';
import { randomUUID } from 'node:crypto';
import type { ModelCapability } from '@ownpilot/core/agent';
import { OwnerSnapshot } from './owner-snapshot.js';
import { LOCAL_OWNER_ID } from '../../config/defaults.js';

type BillingType = 'pay-per-use' | 'subscription' | 'free';

// ============================================================================
// Types
// ============================================================================

interface UserModelConfig {
  id: string;
  userId: string;
  providerId: string;
  modelId: string;
  displayName?: string;
  capabilities: ModelCapability[];
  pricingInput?: number;
  pricingOutput?: number;
  contextWindow?: number;
  maxOutput?: number;
  isEnabled: boolean;
  isCustom: boolean;
  config: Record<string, unknown>;
  createdAt: Date;
  updatedAt: Date;
}

interface CustomProvider {
  id: string;
  userId: string;
  providerId: string;
  displayName: string;
  apiBaseUrl?: string;
  apiKeySetting?: string;
  providerType: 'openai_compatible' | 'custom';
  isEnabled: boolean;
  billingType: BillingType;
  subscriptionCostUsd?: number;
  subscriptionPlan?: string;
  billingNotes?: string;
  config: Record<string, unknown>;
  createdAt: Date;
  updatedAt: Date;
}

/** In every input: an omitted field keeps its stored value, `null` clears it. */
export interface CreateModelConfigInput {
  userId?: string;
  providerId: string;
  modelId: string;
  displayName?: string | null;
  capabilities?: ModelCapability[];
  pricingInput?: number | null;
  pricingOutput?: number | null;
  contextWindow?: number | null;
  maxOutput?: number | null;
  isEnabled?: boolean;
  isCustom?: boolean;
  config?: Record<string, unknown>;
}

export type UpdateModelConfigInput = Omit<
  CreateModelConfigInput,
  'userId' | 'providerId' | 'modelId' | 'isCustom'
>;

export interface CreateProviderInput {
  userId?: string;
  providerId: string;
  displayName: string;
  apiBaseUrl?: string | null;
  apiKeySetting?: string | null;
  providerType?: 'openai_compatible' | 'custom';
  isEnabled?: boolean;
  billingType?: BillingType;
  subscriptionCostUsd?: number | null;
  subscriptionPlan?: string | null;
  billingNotes?: string | null;
  config?: Record<string, unknown>;
}

// User provider config (overrides for built-in providers)
interface UserProviderConfig {
  id: string;
  userId: string;
  providerId: string;
  baseUrl?: string;
  providerType?: string;
  isEnabled: boolean;
  apiKeyEnv?: string;
  notes?: string;
  billingType: BillingType;
  subscriptionCostUsd?: number;
  subscriptionPlan?: string;
  config: Record<string, unknown>;
  createdAt: Date;
  updatedAt: Date;
}

interface CreateUserProviderConfigInput {
  userId?: string;
  providerId: string;
  baseUrl?: string | null;
  providerType?: string | null;
  isEnabled?: boolean;
  apiKeyEnv?: string | null;
  notes?: string | null;
  billingType?: BillingType;
  subscriptionCostUsd?: number | null;
  subscriptionPlan?: string | null;
  config?: Record<string, unknown>;
}

export type UpdateProviderInput = Partial<Omit<CreateProviderInput, 'userId' | 'providerId'>>;

// ============================================================================
// Database Row Types
// ============================================================================

interface ModelConfigRow {
  [key: string]: unknown;
  id: string;
  user_id: string;
  provider_id: string;
  model_id: string;
  display_name: string | null;
  capabilities: string;
  pricing_input: number | null;
  pricing_output: number | null;
  context_window: number | null;
  max_output: number | null;
  is_enabled: boolean;
  is_custom: boolean;
  config: string;
  created_at: string;
  updated_at: string;
}

interface CustomProviderRow {
  [key: string]: unknown;
  id: string;
  user_id: string;
  provider_id: string;
  display_name: string;
  api_base_url: string | null;
  api_key_setting: string | null;
  provider_type: string;
  is_enabled: boolean;
  billing_type: string | null;
  subscription_cost_usd: number | null;
  subscription_plan: string | null;
  billing_notes: string | null;
  config: string;
  created_at: string;
  updated_at: string;
}

interface UserProviderConfigRow {
  [key: string]: unknown;
  id: string;
  user_id: string;
  provider_id: string;
  base_url: string | null;
  provider_type: string | null;
  is_enabled: boolean;
  api_key_env: string | null;
  notes: string | null;
  billing_type: string | null;
  subscription_cost_usd: number | null;
  subscription_plan: string | null;
  config: string;
  created_at: string;
  updated_at: string;
}

// ============================================================================
// Row Mapping
// ============================================================================

function rowToModelConfig(row: ModelConfigRow): UserModelConfig {
  return {
    id: row.id,
    userId: row.user_id,
    providerId: row.provider_id,
    modelId: row.model_id,
    displayName: row.display_name || undefined,
    capabilities: parseJsonField(row.capabilities, []) as ModelCapability[],
    pricingInput: row.pricing_input ?? undefined,
    pricingOutput: row.pricing_output ?? undefined,
    contextWindow: row.context_window ?? undefined,
    maxOutput: row.max_output ?? undefined,
    isEnabled: row.is_enabled,
    isCustom: row.is_custom,
    config: parseJsonField(row.config, {}),
    createdAt: new Date(row.created_at),
    updatedAt: new Date(row.updated_at),
  };
}

function rowToProvider(row: CustomProviderRow): CustomProvider {
  const billingType = row.billing_type as BillingType | null;
  return {
    id: row.id,
    userId: row.user_id,
    providerId: row.provider_id,
    displayName: row.display_name,
    apiBaseUrl: row.api_base_url || undefined,
    apiKeySetting: row.api_key_setting || undefined,
    providerType: row.provider_type as 'openai_compatible' | 'custom',
    isEnabled: row.is_enabled,
    billingType: billingType ?? 'pay-per-use',
    subscriptionCostUsd: row.subscription_cost_usd ?? undefined,
    subscriptionPlan: row.subscription_plan ?? undefined,
    billingNotes: row.billing_notes ?? undefined,
    config: parseJsonField(row.config, {}),
    createdAt: new Date(row.created_at),
    updatedAt: new Date(row.updated_at),
  };
}

function rowToUserProviderConfig(row: UserProviderConfigRow): UserProviderConfig {
  const billingType = row.billing_type as BillingType | null;
  return {
    id: row.id,
    userId: row.user_id,
    providerId: row.provider_id,
    baseUrl: row.base_url || undefined,
    providerType: row.provider_type || undefined,
    isEnabled: row.is_enabled,
    apiKeyEnv: row.api_key_env || undefined,
    notes: row.notes || undefined,
    billingType: billingType ?? 'pay-per-use',
    subscriptionCostUsd: row.subscription_cost_usd ?? undefined,
    subscriptionPlan: row.subscription_plan ?? undefined,
    config: parseJsonField(row.config, {}),
    createdAt: new Date(row.created_at),
    updatedAt: new Date(row.updated_at),
  };
}

// ============================================================================
// Column values of an input
// ============================================================================

/** undefined = not given, keep the stored value (or the column default on insert). */
type ColumnValues = Record<string, unknown>;

const json = (value: unknown): string | undefined => (value ? JSON.stringify(value) : undefined);

// `?? undefined` / `|| undefined`: these columns are NOT NULL, there is nothing to clear.

function modelColumns(input: UpdateModelConfigInput): ColumnValues {
  return {
    display_name: input.displayName,
    capabilities: json(input.capabilities),
    pricing_input: input.pricingInput,
    pricing_output: input.pricingOutput,
    context_window: input.contextWindow,
    max_output: input.maxOutput,
    is_enabled: input.isEnabled ?? undefined,
    config: json(input.config),
  };
}

function providerColumns(input: UpdateProviderInput): ColumnValues {
  return {
    display_name: input.displayName ?? undefined,
    api_base_url: input.apiBaseUrl,
    api_key_setting: input.apiKeySetting,
    provider_type: input.providerType || undefined,
    is_enabled: input.isEnabled ?? undefined,
    billing_type: input.billingType || undefined,
    subscription_cost_usd: input.subscriptionCostUsd,
    subscription_plan: input.subscriptionPlan,
    billing_notes: input.billingNotes,
    config: json(input.config),
  };
}

function userProviderColumns(input: CreateUserProviderConfigInput): ColumnValues {
  return {
    base_url: input.baseUrl,
    provider_type: input.providerType,
    is_enabled: input.isEnabled ?? undefined,
    api_key_env: input.apiKeyEnv,
    notes: input.notes,
    billing_type: input.billingType || undefined,
    subscription_cost_usd: input.subscriptionCostUsd,
    subscription_plan: input.subscriptionPlan,
    config: json(input.config),
  };
}

function given(values: ColumnValues): Array<[column: string, value: unknown]> {
  return Object.entries(values).filter(([, value]) => value !== undefined);
}

// ============================================================================
// Snapshots for synchronous reads
// ============================================================================

/** The per-model "Edit Model" values the LLM runtime honours (limits + pricing). */
export interface ModelRuntimeOverride {
  contextWindow?: number;
  maxOutput?: number;
  /** USD per 1M input tokens */
  pricingInput?: number;
  /** USD per 1M output tokens */
  pricingOutput?: number;
}

function finiteNumber(value: unknown, min: number): number | undefined {
  const n = typeof value === 'string' ? Number(value) : value;
  return typeof n === 'number' && Number.isFinite(n) && n >= min ? n : undefined;
}

function toRuntimeOverride(config: UserModelConfig): ModelRuntimeOverride | undefined {
  const override: ModelRuntimeOverride = {
    contextWindow: finiteNumber(config.contextWindow, 1),
    maxOutput: finiteNumber(config.maxOutput, 1),
    pricingInput: finiteNumber(config.pricingInput, 0),
    pricingOutput: finiteNumber(config.pricingOutput, 0),
  };
  return Object.values(override).some((v) => v !== undefined) ? override : undefined;
}

function toBillingType(value: unknown): BillingType {
  return value === 'subscription' || value === 'free' ? value : 'pay-per-use';
}

type OverrideMap = Map<string, ModelRuntimeOverride>;

function putOverride(map: OverrideMap, config: UserModelConfig): void {
  const key = `${config.providerId}/${config.modelId}`;
  const override = toRuntimeOverride(config);
  if (override) map.set(key, override);
  else map.delete(key);
}

/** Limits and prices per `provider/model`, for the LLM router and the cost calculation. */
const runtimeOverrides = new OwnerSnapshot<OverrideMap>('model runtime overrides', new Map());

/**
 * Billing type per provider, for the cost calculation. A built-in override row
 * (user_provider_configs, Settings → Providers) wins over a custom_providers
 * row for the same id, as in the provider lists.
 */
const billingTypes = new OwnerSnapshot('provider billing types', {
  override: new Map<string, BillingType>(),
  custom: new Map<string, BillingType>(),
});

// ============================================================================
// Repository
// ============================================================================

export class ModelConfigsRepository extends BaseRepository {
  // ==========================================================================
  // Synchronous reads (local owner only, from the snapshots)
  // ==========================================================================

  private readonly readRuntimeOverrides = async (): Promise<OverrideMap> => {
    const map: OverrideMap = new Map();
    for (const config of await this.listModels(LOCAL_OWNER_ID)) putOverride(map, config);
    return map;
  };

  private readonly readBillingTypes = async () => {
    const byProvider = (rows: Array<{ providerId: string; billingType: unknown }>) =>
      new Map(rows.map((row) => [row.providerId, toBillingType(row.billingType)]));
    return {
      override: byProvider(await this.listUserProviderConfigs(LOCAL_OWNER_ID)),
      custom: byProvider(await this.listProviders(LOCAL_OWNER_ID)),
    };
  };

  /** The runtime override of a model; undefined = none, or not loaded yet. */
  getRuntimeOverrideSync(providerId: string, modelId: string): ModelRuntimeOverride | undefined {
    return runtimeOverrides.get(this.readRuntimeOverrides).get(`${providerId}/${modelId}`);
  }

  /** Called at startup, so the first request already sees the overrides. Never rejects. */
  loadRuntimeOverrides(): Promise<void> {
    return runtimeOverrides.load(this.readRuntimeOverrides);
  }

  /** The billing type of a provider; undefined = no row, or not loaded yet. */
  getProviderBillingTypeSync(providerId: string): BillingType | undefined {
    const { override, custom } = billingTypes.get(this.readBillingTypes);
    return override.get(providerId) ?? custom.get(providerId);
  }

  /** Resolves once the billing types have loaded, or a load failed. Never rejects. */
  ensureProviderBillingTypesLoaded(): Promise<void> {
    return billingTypes.ensureLoaded(this.readBillingTypes);
  }

  loadProviderBillingTypes(): Promise<void> {
    return billingTypes.load(this.readBillingTypes);
  }

  // ==========================================================================
  // Writing a row
  // ==========================================================================

  /**
   * Insert a row, or update the one with the same key, in one statement.
   * Only given values are written: on insert the others get the column's
   * default, on update they keep what is stored. Table and column names come
   * from this file, never from a caller.
   */
  private async upsertRow<Row extends object>(
    table: string,
    key: Record<string, string>,
    values: ColumnValues,
    insertOnly: ColumnValues = {}
  ): Promise<Row> {
    const now = new Date().toISOString();
    const updates = given({ ...values, updated_at: now });
    const inserts = [
      ...Object.entries({ id: randomUUID(), ...key }),
      ...given({ ...insertOnly, created_at: now }),
      ...updates,
    ];
    const row = await this.queryOne<Row>(
      `INSERT INTO ${table} (${inserts.map(([column]) => column).join(', ')})
       VALUES (${inserts.map((_, i) => `$${i + 1}`).join(', ')})
       ON CONFLICT (${Object.keys(key).join(', ')}) DO UPDATE SET
         ${updates.map(([column]) => `${column} = EXCLUDED.${column}`).join(', ')}
       RETURNING *`,
      inserts.map(([, value]) => value)
    );
    if (!row) throw new Error(`Failed to save a row of ${table}`);
    return row;
  }

  // ==========================================================================
  // Model Configs CRUD
  // ==========================================================================

  /**
   * List all model configs for a user
   */
  async listModels(userId: string = 'default', providerId?: string): Promise<UserModelConfig[]> {
    const rows = await this.query<ModelConfigRow>(
      `SELECT * FROM user_model_configs
       WHERE user_id = $1${providerId ? ' AND provider_id = $2' : ''}
       ORDER BY provider_id, model_id`,
      providerId ? [userId, providerId] : [userId]
    );
    return rows.map(rowToModelConfig);
  }

  /**
   * Get a specific model config
   */
  async getModel(
    userId: string,
    providerId: string,
    modelId: string
  ): Promise<UserModelConfig | null> {
    const row = await this.queryOne<ModelConfigRow>(
      `SELECT * FROM user_model_configs
       WHERE user_id = $1 AND provider_id = $2 AND model_id = $3`,
      [userId, providerId, modelId]
    );
    return row ? rowToModelConfig(row) : null;
  }

  /**
   * Create or update a model config. `isCustom` counts only when it is created.
   */
  async upsertModel(input: CreateModelConfigInput): Promise<UserModelConfig> {
    const userId = input.userId || 'default';
    const row = await this.upsertRow<ModelConfigRow>(
      'user_model_configs',
      { user_id: userId, provider_id: input.providerId, model_id: input.modelId },
      modelColumns(input),
      { is_custom: input.isCustom ?? undefined }
    );
    const model = rowToModelConfig(row);
    runtimeOverrides.noteWrite(userId, (map) => putOverride(map, model));
    return model;
  }

  /**
   * Delete a model config
   */
  async deleteModel(userId: string, providerId: string, modelId: string): Promise<boolean> {
    const result = await this.execute(
      `DELETE FROM user_model_configs
       WHERE user_id = $1 AND provider_id = $2 AND model_id = $3`,
      [userId, providerId, modelId]
    );
    runtimeOverrides.noteWrite(userId, (map) => map.delete(`${providerId}/${modelId}`));
    return result.changes > 0;
  }

  /**
   * Get all disabled model IDs for a user
   */
  async getDisabledModelIds(userId: string = 'default'): Promise<Set<string>> {
    const rows = await this.query<{ provider_id: string; model_id: string }>(
      `SELECT provider_id, model_id FROM user_model_configs
       WHERE user_id = $1 AND is_enabled = false`,
      [userId]
    );
    return new Set(rows.map((r) => `${r.provider_id}/${r.model_id}`));
  }

  /**
   * Get custom models only
   */
  async getCustomModels(userId: string = 'default'): Promise<UserModelConfig[]> {
    const rows = await this.query<ModelConfigRow>(
      `SELECT * FROM user_model_configs
       WHERE user_id = $1 AND is_custom = true
       ORDER BY provider_id, model_id`,
      [userId]
    );
    return rows.map(rowToModelConfig);
  }

  // ==========================================================================
  // Custom Providers CRUD
  // ==========================================================================

  /**
   * List all custom providers for a user
   */
  async listProviders(userId: string = 'default'): Promise<CustomProvider[]> {
    const rows = await this.query<CustomProviderRow>(
      `SELECT * FROM custom_providers
       WHERE user_id = $1
       ORDER BY display_name`,
      [userId]
    );
    return rows.map(rowToProvider);
  }

  /**
   * Get a specific custom provider
   */
  async getProvider(userId: string, providerId: string): Promise<CustomProvider | null> {
    const row = await this.queryOne<CustomProviderRow>(
      `SELECT * FROM custom_providers
       WHERE user_id = $1 AND provider_id = $2`,
      [userId, providerId]
    );
    return row ? rowToProvider(row) : null;
  }

  /**
   * Create or update a custom provider
   */
  async upsertProvider(input: CreateProviderInput): Promise<CustomProvider> {
    const userId = input.userId || 'default';
    const row = await this.upsertRow<CustomProviderRow>(
      'custom_providers',
      { user_id: userId, provider_id: input.providerId },
      providerColumns(input)
    );
    return this.noteProvider(row);
  }

  /**
   * Update a custom provider; null when there is none
   */
  async updateProvider(
    userId: string,
    providerId: string,
    input: UpdateProviderInput
  ): Promise<CustomProvider | null> {
    const updates = given({ ...providerColumns(input), updated_at: new Date().toISOString() });
    const row = await this.queryOne<CustomProviderRow>(
      `UPDATE custom_providers SET
         ${updates.map(([column], i) => `${column} = $${i + 3}`).join(', ')}
       WHERE user_id = $1 AND provider_id = $2
       RETURNING *`,
      [userId, providerId, ...updates.map(([, value]) => value)]
    );
    return row && this.noteProvider(row);
  }

  private noteProvider(row: CustomProviderRow): CustomProvider {
    const provider = rowToProvider(row);
    billingTypes.noteWrite(provider.userId, ({ custom }) =>
      custom.set(provider.providerId, toBillingType(provider.billingType))
    );
    return provider;
  }

  /**
   * Delete a custom provider and its models
   */
  async deleteProvider(userId: string, providerId: string): Promise<boolean> {
    const deleted = await this.transaction(async () => {
      await this.execute(
        `DELETE FROM user_model_configs
         WHERE user_id = $1 AND provider_id = $2`,
        [userId, providerId]
      );
      const result = await this.execute(
        `DELETE FROM custom_providers
         WHERE user_id = $1 AND provider_id = $2`,
        [userId, providerId]
      );
      return result.changes > 0;
    });
    runtimeOverrides.noteWrite(userId, (map) => {
      for (const key of map.keys()) if (key.startsWith(`${providerId}/`)) map.delete(key);
    });
    billingTypes.noteWrite(userId, ({ custom }) => custom.delete(providerId));
    return deleted;
  }

  /**
   * Toggle provider enabled status
   */
  async toggleProvider(userId: string, providerId: string, enabled: boolean): Promise<boolean> {
    return (await this.updateProvider(userId, providerId, { isEnabled: enabled })) !== null;
  }

  // ==========================================================================
  // User Provider Configs CRUD (built-in provider overrides)
  // ==========================================================================

  /**
   * List all user provider configs for a user
   */
  async listUserProviderConfigs(userId: string = 'default'): Promise<UserProviderConfig[]> {
    const rows = await this.query<UserProviderConfigRow>(
      `SELECT * FROM user_provider_configs
       WHERE user_id = $1
       ORDER BY provider_id`,
      [userId]
    );
    return rows.map(rowToUserProviderConfig);
  }

  /**
   * Get a specific user provider config
   */
  async getUserProviderConfig(
    userId: string,
    providerId: string
  ): Promise<UserProviderConfig | null> {
    const row = await this.queryOne<UserProviderConfigRow>(
      `SELECT * FROM user_provider_configs
       WHERE user_id = $1 AND provider_id = $2`,
      [userId, providerId]
    );
    return row ? rowToUserProviderConfig(row) : null;
  }

  /**
   * Create or update a user provider config
   */
  async upsertUserProviderConfig(
    input: CreateUserProviderConfigInput
  ): Promise<UserProviderConfig> {
    const userId = input.userId || 'default';
    const row = await this.upsertRow<UserProviderConfigRow>(
      'user_provider_configs',
      { user_id: userId, provider_id: input.providerId },
      userProviderColumns(input)
    );
    const config = rowToUserProviderConfig(row);
    billingTypes.noteWrite(userId, ({ override }) =>
      override.set(config.providerId, toBillingType(config.billingType))
    );
    return config;
  }

  /**
   * Delete a user provider config
   */
  async deleteUserProviderConfig(userId: string, providerId: string): Promise<boolean> {
    const result = await this.execute(
      `DELETE FROM user_provider_configs
       WHERE user_id = $1 AND provider_id = $2`,
      [userId, providerId]
    );
    billingTypes.noteWrite(userId, ({ override }) => override.delete(providerId));
    return result.changes > 0;
  }

  /**
   * Turn a built-in provider on or off
   */
  async toggleUserProviderConfig(
    userId: string,
    providerId: string,
    enabled: boolean
  ): Promise<void> {
    await this.upsertUserProviderConfig({ userId, providerId, isEnabled: enabled });
  }

  /**
   * Full reset - delete all user model data
   */
  async fullReset(
    userId: string = 'default'
  ): Promise<{ providerConfigs: number; modelConfigs: number; customProviders: number }> {
    const deleteAll = async (table: string) =>
      (await this.execute(`DELETE FROM ${table} WHERE user_id = $1`, [userId])).changes;

    const deleted = await this.transaction(async () => ({
      providerConfigs: await deleteAll('user_provider_configs'),
      modelConfigs: await deleteAll('user_model_configs'),
      customProviders: await deleteAll('custom_providers'),
    }));
    runtimeOverrides.noteWrite(userId, (map) => map.clear());
    billingTypes.noteWrite(userId, ({ override, custom }) => {
      override.clear();
      custom.clear();
    });
    return deleted;
  }
}

// Singleton instance
export const modelConfigsRepo = new ModelConfigsRepository();
