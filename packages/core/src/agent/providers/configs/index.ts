/**
 * Provider Configurations Index
 * Manages loading and querying AI provider configurations
 */

import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';
import { resolveClientPersonaHeaders } from '../client-personas.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/**
 * Resolve the provider data directory.
 * Works from both src/ (dev) and dist/ (production):
 *   src/agent/providers/configs/ → 4 levels up → packages/core/ → data/providers/
 *   dist/agent/providers/configs/ → 4 levels up → packages/core/ → data/providers/
 */
function getProviderDataDir(): string {
  const packageRoot = path.resolve(__dirname, '..', '..', '..', '..');
  return path.join(packageRoot, 'data', 'providers');
}

// Re-export all types from types.ts
export type {
  ModelCapability,
  ModelConfig,
  ProviderType,
  ProviderFeatures,
  ProviderConfig,
  ResolvedProviderConfig,
  ProviderSelectionCriteria,
  AuthMethod,
  ProviderAuthSupport,
  ProviderOAuthConfig,
  ResolvedAuth,
} from './types.js';
export { getAuthHeader, isAuthExpired } from './types.js';
export { CLIENT_PERSONAS, resolveClientPersonaHeaders } from '../client-personas.js';
export type { ClientPersonaId } from '../client-personas.js';

import type { ModelConfig, ProviderConfig, ResolvedProviderConfig } from './types.js';

// Cache for loaded configs
const configCache = new Map<string, ProviderConfig>();

// Cache for the directory listing (cleared by clearConfigCache)
let availableIdsCache: string[] | null = null;

/**
 * List every provider ID that has a JSON config file on disk.
 *
 * Replaces the previous hardcoded PROVIDER_IDS lookup for read paths. The
 * sync from models.dev writes one JSON per provider, so the directory is
 * the source of truth — a hardcoded list goes stale every time models.dev
 * adds a provider. The PROVIDER_IDS constant remains for the type union.
 */
function listAvailableProviderIds(): string[] {
  if (availableIdsCache) return availableIdsCache;
  try {
    const dir = getProviderDataDir();
    if (!fs.existsSync(dir)) {
      availableIdsCache = [];
      return availableIdsCache;
    }
    availableIdsCache = fs
      .readdirSync(dir)
      .filter((f) => f.endsWith('.json'))
      .map((f) => f.slice(0, -'.json'.length))
      .sort();
    return availableIdsCache;
  } catch {
    availableIdsCache = [];
    return availableIdsCache;
  }
}

/**
 * A provider id is a bare file stem in the provider data dir (models.dev ids:
 * `openai`, `google-vertex-anthropic`, `302ai`). Anything else — separators,
 * `..`-only stems, drive/stream colons — could resolve outside that dir, and
 * callers pass request-supplied ids (e.g. POST /costs/estimate `provider`).
 */
const PROVIDER_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

/**
 * Load a provider config by ID
 */
export function loadProviderConfig(id: string): ProviderConfig | null {
  if (configCache.has(id)) {
    return configCache.get(id)!;
  }
  if (typeof id !== 'string' || !PROVIDER_ID_PATTERN.test(id)) {
    return null;
  }

  try {
    const configPath = path.join(getProviderDataDir(), `${id}.json`);
    const config = JSON.parse(fs.readFileSync(configPath, 'utf-8')) as ProviderConfig;
    // Merge coding-agent persona headers beneath any inline `headers` so
    // gated endpoints (e.g. Kimi For Coding) present a whitelisted client.
    const personaHeaders = resolveClientPersonaHeaders(config.clientPersona);
    if (personaHeaders) {
      config.headers = { ...personaHeaders, ...config.headers };
    }
    configCache.set(id, config);
    return config;
  } catch {
    return null;
  }
}

/**
 * Get provider config by ID (returns undefined for null-safety compat)
 */
export function getProviderConfig(id: string): ProviderConfig | undefined {
  return loadProviderConfig(id) ?? undefined;
}

/**
 * Get the default model for a provider
 */
export function getDefaultModelForProvider(providerId: string): ModelConfig | null {
  const provider = loadProviderConfig(providerId);
  if (!provider || provider.models.length === 0) return null;
  const defaultModel = provider.models.find((m: ModelConfig) => m.default);
  return defaultModel ?? provider.models[0] ?? null;
}

/**
 * The catalog entry of a model. A dated or tagged version ("gpt-4o-2024-08-06",
 * "llama3:8b", "ft:gpt-4o:me") finds its model; "gpt-5.5-pro" never finds
 * "gpt-5", because a dot goes on with the name.
 */
export function findModelConfig(providerId: string, modelId: string): ModelConfig | null {
  const models = loadProviderConfig(providerId)?.models ?? [];
  const exact =
    models.find((model) => model.id === modelId) ??
    models.find((model) => model.aliases?.includes(modelId));
  if (exact) return exact;

  let best: ModelConfig | null = null;
  for (const model of models) {
    const start = modelId.indexOf(model.id);
    if (start < 0 || model.id.length <= (best?.id.length ?? 0)) continue;
    const before = modelId[start - 1];
    const after = modelId[start + model.id.length];
    if ((!before || ':/'.includes(before)) && (!after || '-:@'.includes(after))) best = model;
  }
  return best;
}

/**
 * Load all provider configs
 */
export function loadAllProviderConfigs(): ProviderConfig[] {
  return listAvailableProviderIds()
    .map((id) => loadProviderConfig(id))
    .filter((c): c is ProviderConfig => c !== null);
}

/**
 * Alias for loadAllProviderConfigs
 */
export function getAllProviderConfigs(): ProviderConfig[] {
  return loadAllProviderConfigs();
}

/**
 * Get available provider IDs
 */
export function getAvailableProviders(): string[] {
  return listAvailableProviderIds();
}

/**
 * Clear the config cache
 */
export function clearConfigCache(): void {
  configCache.clear();
  availableIdsCache = null;
}

/**
 * Resolve a provider config with API key from environment
 */
export function resolveProviderConfig(id: string): ResolvedProviderConfig | null {
  const config = loadProviderConfig(id);
  if (!config) return null;

  const apiKey = process.env[config.apiKeyEnv];
  if (!apiKey) return null;

  const { apiKeyEnv: _apiKeyEnv, ...rest } = config;
  return { ...rest, apiKey };
}

// =============================================================================
// Models.dev API Sync Functions
// =============================================================================

// Re-export all sync functions from sync.ts
export {
  fetchModelsDevApi,
  syncProvider,
  syncAllProviders,
  syncProviders,
  listModelsDevProviders,
} from './sync.js';
