/**
 * Providers routes
 *
 * Provides API for listing and managing AI providers
 * Provider configs are loaded from JSON files in the core package
 */

import { LOCAL_OWNER_ID } from '../config/defaults.js';
import { Hono } from 'hono';
import { loadProviderConfig, getAvailableProviders } from '@ownpilot/core/agent';
import { invalidateAgentCache } from '../services/agent/cache.js';
import { isBlockedUrl } from '../utils/ssrf.js';
import {
  apiResponse,
  apiError,
  ERROR_CODES,
  zodValidationError,
  getErrorMessage,
  parseJsonBody,
} from './helpers.js';
import { hasApiKey, getApiKeySource } from './settings.js';
import { modelConfigsRepo } from '../db/repositories/model-configs.js';
import { localProvidersRepo } from '../db/repositories/index.js';
import { detectCliChatProviders } from '../services/cli/chat-provider.js';

const app = new Hono();

// Provider UI metadata (colors, placeholders, etc.)
const PROVIDER_UI_METADATA: Record<string, { color: string; apiKeyPlaceholder?: string }> = {
  // Popular
  openai: { color: '#10a37f', apiKeyPlaceholder: 'sk-...' },
  anthropic: { color: '#d4a27f', apiKeyPlaceholder: 'sk-ant-...' },
  google: { color: '#4285f4', apiKeyPlaceholder: 'AIza...' },
  deepseek: { color: '#5b6cf9', apiKeyPlaceholder: 'sk-...' },
  groq: { color: '#f55036', apiKeyPlaceholder: 'gsk_...' },
  mistral: { color: '#ff7000', apiKeyPlaceholder: 'sk-...' },
  xai: { color: '#000000', apiKeyPlaceholder: 'xai-...' },
  // Cloud Platforms
  azure: { color: '#0078d4' },
  'amazon-bedrock': { color: '#ff9900' },
  'google-vertex': { color: '#4285f4' },
  'google-vertex-anthropic': { color: '#4285f4' },
  'cloudflare-workers-ai': { color: '#f38020' },
  'cloudflare-ai-gateway': { color: '#f38020' },
  scaleway: { color: '#4f0599' },
  ovhcloud: { color: '#0050d7' },
  vultr: { color: '#007bfc' },
  nvidia: { color: '#76b900' },
  'sap-ai-core': { color: '#0070f2' },
  // Inference Providers
  togetherai: { color: '#6366f1' },
  'fireworks-ai': { color: '#ff6b35' },
  deepinfra: { color: '#5436da' },
  cerebras: { color: '#00bfa5' },
  baseten: { color: '#6366f1' },
  friendli: { color: '#00b894' },
  inference: { color: '#6c5ce7' },
  'novita-ai': { color: '#ff4757' },
  siliconflow: { color: '#667eea' },
  'siliconflow-cn': { color: '#667eea' },
  // Search & Research
  perplexity: { color: '#22b8cf' },
  // Chinese Providers
  zhipuai: { color: '#2d5af0' },
  zhipu: { color: '#2d5af0' },
  alibaba: { color: '#ff6a00' },
  'alibaba-cn': { color: '#ff6a00' },
  moonshotai: { color: '#6c5ce7' },
  'moonshotai-cn': { color: '#6c5ce7' },
  minimax: { color: '#f8312f' },
  'minimax-cn': { color: '#f8312f' },
  xiaomi: { color: '#ff6900' },
  bailing: { color: '#667eea' },
  zai: { color: '#6c5ce7' },
  iflowcn: { color: '#00b894' },
  // Development Tools
  'github-copilot': { color: '#6e5494' },
  'github-models': { color: '#6e5494' },
  gitlab: { color: '#fc6d26' },
  v0: { color: '#000000' },
  lmstudio: { color: '#10a37f' },
  opencode: { color: '#6366f1' },
  'kimi-for-coding': { color: '#6c5ce7' },
  // Aggregators & Routers
  openrouter: { color: '#6366f1' },
  helicone: { color: '#0ea5e9' },
  fastrouter: { color: '#f97316' },
  zenmux: { color: '#8b5cf6' },
  aihubmix: { color: '#ec4899' },
  vercel: { color: '#000000' },
  morph: { color: '#14b8a6' },
  requesty: { color: '#3b82f6' },
  // Specialized
  cohere: { color: '#39594d' },
  upstage: { color: '#0066ff' },
  huggingface: { color: '#ffcc00' },
  'ollama-cloud': { color: '#ffffff' },
  llama: { color: '#0467df' },
  poe: { color: '#8b5cf6' },
  venice: { color: '#f59e0b' },
  synthetic: { color: '#6366f1' },
  'nano-gpt': { color: '#22c55e' },
  modelscope: { color: '#ff6a00' },
  // Enterprise
  wandb: { color: '#ffcc33' },
  inception: { color: '#6366f1' },
  cortecs: { color: '#3b82f6' },
  lucidquery: { color: '#8b5cf6' },
  firmware: { color: '#ef4444' },
  chutes: { color: '#22c55e' },
  vivgrid: { color: '#6366f1' },
  moark: { color: '#f97316' },
  submodel: { color: '#8b5cf6' },
  'io-net': { color: '#3b82f6' },
  // Other
  'privatemode-ai': { color: '#6366f1' },
  nebius: { color: '#0066ff' },
  abacus: { color: '#10b981' },
};

// Default UI metadata for unknown providers
const DEFAULT_UI_METADATA: { color: string; apiKeyPlaceholder?: string } = { color: '#666666' };

// Provider categories for UI organization
const PROVIDER_CATEGORIES: Record<string, string[]> = {
  Popular: ['openai', 'anthropic', 'google', 'deepseek', 'groq', 'mistral', 'xai'],
  'Cloud Platforms': [
    'azure',
    'amazon-bedrock',
    'google-vertex',
    'google-vertex-anthropic',
    'cloudflare-workers-ai',
    'cloudflare-ai-gateway',
    'scaleway',
    'ovhcloud',
    'vultr',
    'nvidia',
    'sap-ai-core',
  ],
  'Inference Providers': [
    'togetherai',
    'fireworks-ai',
    'deepinfra',
    'groq',
    'cerebras',
    'baseten',
    'friendli',
    'inference',
    'novita-ai',
    'siliconflow',
    'siliconflow-cn',
  ],
  'Search & Research': ['perplexity'],
  'Chinese Providers': [
    'zhipuai',
    'alibaba',
    'alibaba-cn',
    'moonshotai',
    'moonshotai-cn',
    'minimax',
    'minimax-cn',
    'xiaomi',
    'bailing',
    'zai',
    'iflowcn',
  ],
  'Development Tools': [
    'github-copilot',
    'github-models',
    'gitlab',
    'v0',
    'lmstudio',
    'opencode',
    'kimi-for-coding',
  ],
  'Aggregators & Routers': [
    'openrouter',
    'helicone',
    'fastrouter',
    'zenmux',
    'aihubmix',
    'vercel',
    'morph',
    'requesty',
  ],
  Specialized: [
    'cohere',
    'upstage',
    'huggingface',
    'ollama-cloud',
    'llama',
    'poe',
    'venice',
    'synthetic',
    'nano-gpt',
    'modelscope',
  ],
  Enterprise: [
    'azure-cognitive-services',
    'wandb',
    'inception',
    'cortecs',
    'lucidquery',
    'firmware',
    'chutes',
    'vivgrid',
    'moark',
    'submodel',
    'io-net',
  ],
  Other: ['privatemode-ai', 'nebius', 'abacus'],
};

/**
 * Get all available provider IDs (from core PROVIDER_IDS)
 */
function getProviderIds(): string[] {
  return getAvailableProviders();
}

/**
 * Load a built-in provider config for an id taken from the URL.
 * `loadProviderConfig` path.joins `${id}.json` onto the provider data dir and
 * Hono decodes `%2F` in path params, so only ids actually discovered in that
 * dir may reach it — otherwise `..%2F..` reads (and GET /:id echoes) any JSON
 * file the gateway can read.
 */
function loadKnownProviderConfig(id: string) {
  return getProviderIds().includes(id) ? loadProviderConfig(id) : null;
}

/**
 * GET /providers - List all available providers
 */
app.get('/', async (c) => {
  const userId = LOCAL_OWNER_ID;
  const providerIds = getProviderIds();

  // Get all user overrides at once for efficiency
  const userOverrides = await modelConfigsRepo.listUserProviderConfigs(userId);
  const overrideMap = new Map(userOverrides.map((o) => [o.providerId, o]));

  // Build provider list with async API key checks
  const providerPromises = providerIds.map(async (id) => {
    const config = loadProviderConfig(id);
    if (!config) return null;

    // Get UI metadata
    const uiMeta = PROVIDER_UI_METADATA[config.id] ?? DEFAULT_UI_METADATA;

    // Await the async function properly
    const configSource = await getApiKeySource(config.id);

    // Get user override if exists
    const override = overrideMap.get(id);

    return {
      id: config.id,
      name: config.name,
      // Effective type (user override > base config)
      type: override?.providerType || config.type,
      // Effective baseUrl (user override > base config)
      baseUrl: override?.baseUrl || config.baseUrl,
      apiKeyEnv: override?.apiKeyEnv || config.apiKeyEnv,
      docsUrl: config.docsUrl,
      features: config.features,
      modelCount: config.models.length,
      isConfigured: configSource !== null,
      // Is provider enabled (default: true, can be disabled by user)
      isEnabled: override?.isEnabled !== false,
      // Has user override
      hasOverride: !!override,
      // Billing
      billingType: override?.billingType ?? 'pay-per-use',
      subscriptionCostUsd: override?.subscriptionCostUsd,
      subscriptionPlan: override?.subscriptionPlan,
      // Configuration source: 'database' = set via UI, 'environment' = set via env var
      configSource,
      // UI metadata
      color: uiMeta.color,
      apiKeyPlaceholder: uiMeta.apiKeyPlaceholder,
    };
  });

  const providersWithNulls = await Promise.all(providerPromises);
  const providers = providersWithNulls.filter((p): p is NonNullable<typeof p> => p !== null);

  // Include local providers (LM Studio, Ollama, etc.)
  const localProviderColors: Record<string, string> = {
    lmstudio: '#10a37f',
    ollama: '#ffffff',
    localai: '#6366f1',
    vllm: '#f97316',
    custom: '#666666',
  };
  const dbLocalProviders = await localProvidersRepo.listProviders();
  for (const lp of dbLocalProviders) {
    if (!lp.isEnabled) continue;
    const localModels = await localProvidersRepo.listModels(undefined, lp.id);
    providers.push({
      id: lp.id,
      name: lp.name,
      type: 'local',
      baseUrl: lp.baseUrl,
      apiKeyEnv: '',
      docsUrl: undefined,
      features: {
        streaming: true,
        toolUse: true,
        vision: false,
        jsonMode: true,
        systemMessage: true,
      },
      modelCount: localModels.length,
      isConfigured: true,
      isEnabled: true,
      hasOverride: false,
      billingType: 'free' as const,
      subscriptionCostUsd: undefined,
      subscriptionPlan: undefined,
      configSource: 'database' as const,
      color: localProviderColors[lp.providerType] ?? '#10b981',
      apiKeyPlaceholder: undefined,
    });
  }

  // Include CLI chat providers (Claude CLI, Codex CLI, Gemini CLI)
  const cliChatProviders = detectCliChatProviders();
  const cliProviderColors: Record<string, string> = {
    'cli-claude': '#d4a27f',
    'cli-codex': '#10a37f',
    'cli-gemini': '#4285f4',
  };
  for (const cli of cliChatProviders) {
    if (!cli.installed) continue;
    // CLI providers take toggle / billing overrides too (PATCH toggle, PUT config).
    // A CLI is never billed per token here, so only a subscription override
    // changes its 'free' billing display.
    const override = overrideMap.get(cli.id);
    const subscription = override?.billingType === 'subscription';
    providers.push({
      id: cli.id,
      name: cli.displayName,
      type: 'cli',
      baseUrl: '',
      apiKeyEnv: '',
      docsUrl: undefined,
      features: {
        streaming: cli.binary === 'claude', // Only Claude CLI supports true streaming
        toolUse: true, // CLI providers call tools via MCP
        vision: false,
        jsonMode: false,
        systemMessage: true,
      },
      modelCount: cli.models.length,
      isConfigured: cli.authenticated,
      isEnabled: override?.isEnabled !== false,
      hasOverride: !!override,
      billingType: subscription ? ('subscription' as const) : ('free' as const),
      subscriptionCostUsd: subscription ? override.subscriptionCostUsd : undefined,
      subscriptionPlan: subscription ? override.subscriptionPlan : undefined,
      configSource: 'database' as const, // CLI providers are auto-detected
      color: cliProviderColors[cli.id] ?? '#666666',
      apiKeyPlaceholder: undefined,
    });
  }

  return apiResponse(c, {
    providers,
    categories: PROVIDER_CATEGORIES,
    total: providers.length,
  });
});

/**
 * GET /providers/categories - Get provider categories
 */
app.get('/categories', (c) => {
  // Find uncategorized providers
  const allCategorizedIds = new Set(Object.values(PROVIDER_CATEGORIES).flat());
  const allProviderIds = getProviderIds();
  const uncategorized = allProviderIds.filter((id) => !allCategorizedIds.has(id));

  return apiResponse(c, {
    categories: PROVIDER_CATEGORIES,
    uncategorized,
  });
});

/**
 * GET /providers/:id - Get full provider config
 */
app.get('/:id', async (c) => {
  const id = c.req.param('id');
  const userId = LOCAL_OWNER_ID;

  // Check CLI chat providers first (cli-claude, cli-codex, cli-gemini)
  const cliProviders = detectCliChatProviders();
  const cliProvider = cliProviders.find((p) => p.id === id);
  if (cliProvider) {
    const cliProviderColors: Record<string, string> = {
      'cli-claude': '#d4a27f',
      'cli-codex': '#10a37f',
      'cli-gemini': '#4285f4',
    };
    return apiResponse(c, {
      id: cliProvider.id,
      name: cliProvider.displayName,
      type: 'cli',
      baseUrl: '',
      apiKeyEnv: '',
      models: cliProvider.models.map((m) => ({ id: m, name: m })),
      isConfigured: cliProvider.authenticated,
      isEnabled: cliProvider.installed,
      hasOverride: false,
      color: cliProviderColors[cliProvider.id] ?? '#666666',
      features: {
        streaming: cliProvider.binary === 'claude',
        toolUse: true,
        vision: false,
        jsonMode: false,
        systemMessage: true,
      },
    });
  }

  const config = loadKnownProviderConfig(id);

  if (!config) {
    return apiError(
      c,
      { code: ERROR_CODES.PROVIDER_NOT_FOUND, message: `Provider '${id}' not found` },
      404
    );
  }

  // Get UI metadata
  const uiMeta = PROVIDER_UI_METADATA[config.id] ?? DEFAULT_UI_METADATA;

  // Get user override if exists
  const override = await modelConfigsRepo.getUserProviderConfig(userId, id);

  return apiResponse(c, {
    ...config,
    // Effective type (user override > base config)
    type: override?.providerType || config.type,
    // Effective baseUrl (user override > base config)
    baseUrl: override?.baseUrl || config.baseUrl,
    apiKeyEnv: override?.apiKeyEnv || config.apiKeyEnv,
    isConfigured: hasApiKey(config.id),
    isEnabled: override?.isEnabled !== false,
    hasOverride: !!override,
    // Include user override details if present
    billingType: override?.billingType ?? 'pay-per-use',
    subscriptionCostUsd: override?.subscriptionCostUsd,
    subscriptionPlan: override?.subscriptionPlan,
    userOverride: override
      ? {
          baseUrl: override.baseUrl,
          providerType: override.providerType,
          isEnabled: override.isEnabled,
          apiKeyEnv: override.apiKeyEnv,
          notes: override.notes,
          billingType: override.billingType,
          subscriptionCostUsd: override.subscriptionCostUsd,
          subscriptionPlan: override.subscriptionPlan,
        }
      : null,
    // UI metadata
    color: uiMeta.color,
    apiKeyPlaceholder: uiMeta.apiKeyPlaceholder,
  });
});

/**
 * GET /providers/:id/models - Get models for a provider
 */
app.get('/:id/models', (c) => {
  const id = c.req.param('id');

  // Check CLI chat providers first (cli-claude, cli-codex, cli-gemini)
  const cliProviders = detectCliChatProviders();
  const cliProvider = cliProviders.find((p) => p.id === id);
  if (cliProvider) {
    return apiResponse(c, {
      provider: cliProvider.id,
      providerName: cliProvider.displayName,
      models: cliProvider.models.map((m) => ({ id: m, name: m })),
      isConfigured: cliProvider.authenticated,
    });
  }

  const config = loadKnownProviderConfig(id);

  if (!config) {
    return apiError(
      c,
      { code: ERROR_CODES.PROVIDER_NOT_FOUND, message: `Provider '${id}' not found` },
      404
    );
  }

  return apiResponse(c, {
    provider: config.id,
    providerName: config.name,
    models: config.models,
    isConfigured: hasApiKey(config.id),
  });
});

/**
 * GET /providers/:id/config - Get user config overrides for a provider
 */
app.get('/:id/config', async (c) => {
  const id = c.req.param('id');
  const userId = LOCAL_OWNER_ID;

  // Handle CLI providers (cli-claude, cli-codex, cli-gemini)
  const cliProviders = detectCliChatProviders();
  const cliProvider = cliProviders.find((p) => p.id === id);
  if (cliProvider) {
    const userConfig = await modelConfigsRepo.getUserProviderConfig(userId, id);
    return apiResponse(c, {
      providerId: id,
      isCli: true,
      baseConfig: {
        type: 'cli',
        binary: cliProvider.binary,
        authenticated: cliProvider.authenticated,
      },
      userOverride: userConfig
        ? {
            baseUrl: userConfig.baseUrl,
            isEnabled: userConfig.isEnabled,
            notes: userConfig.notes,
            billingType: userConfig.billingType,
            subscriptionCostUsd: userConfig.subscriptionCostUsd,
            subscriptionPlan: userConfig.subscriptionPlan,
          }
        : null,
      effectiveConfig: {
        type: 'cli',
        binary: cliProvider.binary,
        isEnabled: userConfig?.isEnabled !== false,
        authenticated: cliProvider.authenticated,
      },
    });
  }

  const config = loadKnownProviderConfig(id);

  if (!config) {
    return apiError(
      c,
      { code: ERROR_CODES.PROVIDER_NOT_FOUND, message: `Provider '${id}' not found` },
      404
    );
  }

  // Get user override
  const userConfig = await modelConfigsRepo.getUserProviderConfig(userId, id);

  return apiResponse(c, {
    providerId: id,
    // Base config (from JSON)
    baseConfig: {
      type: config.type,
      baseUrl: config.baseUrl,
      apiKeyEnv: config.apiKeyEnv,
    },
    // User overrides (if any)
    userOverride: userConfig
      ? {
          baseUrl: userConfig.baseUrl,
          providerType: userConfig.providerType,
          isEnabled: userConfig.isEnabled,
          apiKeyEnv: userConfig.apiKeyEnv,
          notes: userConfig.notes,
          billingType: userConfig.billingType,
          subscriptionCostUsd: userConfig.subscriptionCostUsd,
          subscriptionPlan: userConfig.subscriptionPlan,
        }
      : null,
    // Effective config (merged)
    effectiveConfig: {
      type: userConfig?.providerType || config.type,
      baseUrl: userConfig?.baseUrl || config.baseUrl,
      apiKeyEnv: userConfig?.apiKeyEnv || config.apiKeyEnv,
      isEnabled: userConfig?.isEnabled !== false,
    },
  });
});

/**
 * PUT /providers/:id/config - Update user config override for a provider
 */
app.put('/:id/config', async (c) => {
  const id = c.req.param('id');
  const userId = LOCAL_OWNER_ID;

  // CLI providers and regular providers both support config overrides
  const config = loadKnownProviderConfig(id);
  const isCli = !config && detectCliChatProviders().some((p) => p.id === id);

  if (!config && !isCli) {
    return apiError(
      c,
      { code: ERROR_CODES.PROVIDER_NOT_FOUND, message: `Provider '${id}' not found` },
      404
    );
  }

  try {
    const body = await parseJsonBody(c);
    const { providerConfigSchema } = await import('../middleware/validation.js');
    const parsed = providerConfigSchema.safeParse(body);

    if (!parsed.success) {
      return zodValidationError(c, parsed.error.issues);
    }

    const { baseUrl, providerType, ...rest } = parsed.data;
    if (baseUrl && process.env.OWNPILOT_ALLOW_LOCAL_LLM_URL !== 'true' && isBlockedUrl(baseUrl)) {
      return apiError(
        c,
        {
          code: ERROR_CODES.INVALID_INPUT,
          message:
            'The base URL is a private address. Set OWNPILOT_ALLOW_LOCAL_LLM_URL=true to allow it.',
        },
        400
      );
    }

    const updated = await modelConfigsRepo.upsertUserProviderConfig({
      ...rest,
      userId,
      providerId: id,
      // The form sends what it shows; a catalog value is not a choice, and
      // storing it would keep it when the catalog changes.
      baseUrl: baseUrl === config?.baseUrl ? null : baseUrl,
      providerType: providerType === config?.type ? null : providerType,
    });
    // Agents keep the client they were built with.
    invalidateAgentCache();

    return apiResponse(c, {
      providerId: id,
      userOverride: {
        baseUrl: updated.baseUrl,
        providerType: updated.providerType,
        isEnabled: updated.isEnabled,
        apiKeyEnv: updated.apiKeyEnv,
        notes: updated.notes,
        billingType: updated.billingType,
        subscriptionCostUsd: updated.subscriptionCostUsd,
        subscriptionPlan: updated.subscriptionPlan,
      },
    });
  } catch (error) {
    return apiError(
      c,
      {
        code: ERROR_CODES.UPDATE_FAILED,
        message: getErrorMessage(error, 'Failed to update provider config'),
      },
      500
    );
  }
});

/**
 * DELETE /providers/:id/config - Delete user config override for a provider
 */
app.delete('/:id/config', async (c) => {
  const id = c.req.param('id');
  const userId = LOCAL_OWNER_ID;

  const deleted = await modelConfigsRepo.deleteUserProviderConfig(userId, id);
  invalidateAgentCache();

  return apiResponse(c, {
    providerId: id,
    deleted,
  });
});

/**
 * PATCH /providers/:id/toggle - Toggle provider enabled/disabled
 */
app.patch('/:id/toggle', async (c) => {
  const id = c.req.param('id');
  const userId = LOCAL_OWNER_ID;
  const config = loadKnownProviderConfig(id);
  const isCli = !config && detectCliChatProviders().some((p) => p.id === id);

  if (!config && !isCli) {
    return apiError(
      c,
      { code: ERROR_CODES.PROVIDER_NOT_FOUND, message: `Provider '${id}' not found` },
      404
    );
  }

  try {
    const body = await parseJsonBody(c);
    const { toggleEnabledSchema } = await import('../middleware/validation.js');
    const parsed = toggleEnabledSchema.safeParse(body);

    if (!parsed.success) {
      return zodValidationError(c, parsed.error.issues);
    }

    const { enabled } = parsed.data;

    await modelConfigsRepo.toggleUserProviderConfig(userId, id, enabled);
    const userConfig = await modelConfigsRepo.getUserProviderConfig(userId, id);

    return apiResponse(c, {
      providerId: id,
      isEnabled: userConfig?.isEnabled ?? true,
    });
  } catch (error) {
    return apiError(
      c,
      {
        code: ERROR_CODES.TOGGLE_FAILED,
        message: getErrorMessage(error, 'Failed to toggle provider'),
      },
      500
    );
  }
});

/**
 * GET /providers/overrides - Get all user provider overrides
 */
app.get('/overrides/all', async (c) => {
  const userId = LOCAL_OWNER_ID;
  const overrides = await modelConfigsRepo.listUserProviderConfigs(userId);

  return apiResponse(c, {
    overrides: overrides.map((o) => ({
      providerId: o.providerId,
      baseUrl: o.baseUrl,
      providerType: o.providerType,
      isEnabled: o.isEnabled,
      apiKeyEnv: o.apiKeyEnv,
      notes: o.notes,
    })),
    total: overrides.length,
  });
});

export const providersRoutes = app;
