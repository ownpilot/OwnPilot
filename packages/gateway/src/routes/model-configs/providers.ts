/**
 * Provider configuration endpoints
 *
 * Handles listing, creating, updating, deleting, and toggling providers.
 * Includes model discovery from provider /v1/models endpoints.
 */

import { LOCAL_OWNER_ID } from '../../config/defaults.js';
import { Hono } from 'hono';
import {
  modelConfigsRepo,
  type CreateProviderInput,
  type UpdateProviderInput,
} from '../../db/repositories/index.js';
import {
  getProviderConfig,
  getAggregatorProvider,
  isAggregatorProvider,
  type ModelCapability,
} from '@ownpilot/core/agent';
import { getApiKey } from '../settings.js';
import { getProviderEndpoint } from '../../services/provider/connection.js';
import { safeFetch } from '../../utils/safe-fetch.js';
import { getLog } from '../../services/log.js';
import {
  apiResponse,
  apiError,
  ERROR_CODES,
  sanitizeId,
  validateQueryEnum,
  getErrorMessage,
  notFoundError,
} from '../helpers.js';
import { wsGateway } from '../../ws/server.js';
import { getMergedModels, getMergedProviders } from './shared.js';

const log = getLog('ModelConfigs');

export const providerRoutes = new Hono();

// =============================================================================
// Provider Routes
// =============================================================================

/**
 * GET /api/v1/providers - List all providers (merged view)
 */
providerRoutes.get('/providers/list', async (c) => {
  const userId = LOCAL_OWNER_ID;
  const type = validateQueryEnum(c.req.query('type'), ['builtin', 'aggregator', 'custom'] as const);

  let providers = await getMergedProviders(userId);

  if (type) {
    providers = providers.filter((p) => p.type === type);
  }

  return apiResponse(c, providers);
});

/**
 * GET /api/v1/providers/available - List all providers available to enable/add
 * Includes both models.dev providers and aggregators, with isConfigured flag
 */
providerRoutes.get('/providers/available', async (c) => {
  const userId = LOCAL_OWNER_ID;
  const available = (await getMergedProviders(userId))
    .filter((p) => p.type === 'builtin' || p.type === 'aggregator')
    .sort(
      (a, b) =>
        Number(b.isConfigured) - Number(a.isConfigured) || Number(b.isEnabled) - Number(a.isEnabled)
    );

  return apiResponse(c, available);
});

/**
 * GET /api/v1/providers/:id - Get single provider
 */
providerRoutes.get('/providers/:id', async (c) => {
  const userId = LOCAL_OWNER_ID;
  const providerId = c.req.param('id');

  const provider = (await getMergedProviders(userId)).find((p) => p.id === providerId);

  if (!provider) {
    return notFoundError(c, 'Provider', providerId);
  }

  // Get models for this provider
  const models = (await getMergedModels(userId)).filter((m) => m.providerId === providerId);

  return apiResponse(c, {
    ...provider,
    models,
  });
});

/**
 * POST /api/v1/providers - Create/enable custom provider
 */
providerRoutes.post('/providers', async (c) => {
  const userId = LOCAL_OWNER_ID;

  const body = await c.req.json<CreateProviderInput>().catch(() => null);
  if (!body) {
    return apiError(c, { code: ERROR_CODES.VALIDATION_ERROR, message: 'Invalid JSON body' }, 400);
  }

  try {
    if (!body.providerId || !body.displayName) {
      return apiError(
        c,
        { code: ERROR_CODES.INVALID_INPUT, message: 'Provider ID and display name are required' },
        400
      );
    }

    const provider = await modelConfigsRepo.upsertProvider({
      ...body,
      userId,
    });

    wsGateway.broadcast('data:changed', {
      entity: 'model_provider',
      action: 'created',
      id: provider.id,
    });
    return apiResponse(c, { message: 'Provider created', data: provider });
  } catch (error) {
    log.error('Failed to create provider:', error);
    return apiError(
      c,
      { code: ERROR_CODES.CREATE_FAILED, message: 'Failed to create provider' },
      500
    );
  }
});

/**
 * PUT /api/v1/providers/:id - Update provider
 */
providerRoutes.put('/providers/:id', async (c) => {
  const userId = LOCAL_OWNER_ID;
  const providerId = c.req.param('id');

  const body = await c.req.json<UpdateProviderInput>().catch(() => null);
  if (!body) {
    return apiError(c, { code: ERROR_CODES.VALIDATION_ERROR, message: 'Invalid JSON body' }, 400);
  }

  try {
    const existing = await modelConfigsRepo.getProvider(userId, providerId);
    if (!existing) {
      // Create new entry for aggregator
      if (isAggregatorProvider(providerId)) {
        const agg = getAggregatorProvider(providerId)!;
        const provider = await modelConfigsRepo.upsertProvider({
          userId,
          providerId,
          displayName: body.displayName || agg.name,
          apiBaseUrl: body.apiBaseUrl || agg.apiBase,
          apiKeySetting: body.apiKeySetting,
          providerType: agg.type,
          isEnabled: body.isEnabled ?? true,
          config: body.config,
        });

        wsGateway.broadcast('data:changed', {
          entity: 'model_provider',
          action: 'updated',
          id: providerId,
        });
        return apiResponse(c, { message: 'Provider configured', data: provider });
      }

      return notFoundError(c, 'Provider', providerId);
    }

    const provider = await modelConfigsRepo.updateProvider(userId, providerId, body);

    wsGateway.broadcast('data:changed', {
      entity: 'model_provider',
      action: 'updated',
      id: providerId,
    });
    return apiResponse(c, { message: 'Provider updated', data: provider });
  } catch (error) {
    log.error('Failed to update provider:', error);
    return apiError(
      c,
      { code: ERROR_CODES.UPDATE_FAILED, message: 'Failed to update provider' },
      500
    );
  }
});

/**
 * DELETE /api/v1/providers/:id - Delete custom provider
 */
providerRoutes.delete('/providers/:id', async (c) => {
  const userId = LOCAL_OWNER_ID;
  const providerId = c.req.param('id');

  // Can't delete built-in providers
  const builtinProvider = getProviderConfig(providerId);
  if (builtinProvider) {
    return apiError(
      c,
      { code: ERROR_CODES.INVALID_REQUEST, message: 'Cannot delete built-in provider' },
      400
    );
  }

  const deleted = await modelConfigsRepo.deleteProvider(userId, providerId);

  if (!deleted) {
    return notFoundError(c, 'Provider', providerId);
  }

  wsGateway.broadcast('data:changed', {
    entity: 'model_provider',
    action: 'deleted',
    id: providerId,
  });
  return apiResponse(c, { message: 'Provider deleted' });
});

/**
 * PATCH /api/v1/providers/:id/toggle - Toggle provider enabled
 * Works for both builtin (models.dev) and aggregator providers
 */
providerRoutes.patch('/providers/:id/toggle', async (c) => {
  const userId = LOCAL_OWNER_ID;
  const providerId = c.req.param('id');

  const body = await c.req.json<{ enabled: boolean }>().catch(() => null);
  if (!body) {
    return apiError(c, { code: ERROR_CODES.VALIDATION_ERROR, message: 'Invalid JSON body' }, 400);
  }

  try {
    if (typeof body.enabled !== 'boolean') {
      return apiError(
        c,
        { code: ERROR_CODES.INVALID_INPUT, message: 'enabled field required (boolean)' },
        400
      );
    }

    // An aggregator can be in the catalog too; then both lists follow.
    const inCatalog = Boolean(getProviderConfig(providerId));
    if (inCatalog) {
      await modelConfigsRepo.toggleUserProviderConfig(userId, providerId, body.enabled);
    }
    if (isAggregatorProvider(providerId)) {
      const agg = getAggregatorProvider(providerId)!;
      await modelConfigsRepo.upsertProvider({
        userId,
        providerId,
        displayName: agg.name,
        apiBaseUrl: agg.apiBase,
        providerType: agg.type,
        isEnabled: body.enabled,
      });
    } else if (!inCatalog) {
      const toggled = await modelConfigsRepo.toggleProvider(userId, providerId, body.enabled);
      if (!toggled) {
        return notFoundError(c, 'Provider', providerId);
      }
    }

    wsGateway.broadcast('data:changed', {
      entity: 'model_provider',
      action: 'updated',
      id: providerId,
    });
    return apiResponse(c, {
      message: `Provider ${body.enabled ? 'enabled' : 'disabled'}`,
      enabled: body.enabled,
    });
  } catch (error) {
    log.error('Failed to toggle provider:', error);
    return apiError(
      c,
      { code: ERROR_CODES.TOGGLE_FAILED, message: 'Failed to toggle provider' },
      500
    );
  }
});

// =============================================================================
// Provider Model Discovery (fetch /v1/models from local or remote provider)
// =============================================================================

const DISCOVERY_TIMEOUT_MS = 8000;

/**
 * POST /api/v1/providers/:id/discover-models
 * Fetches models from the provider's OpenAI-compatible /v1/models endpoint
 * and saves them as custom models in the database.
 */
providerRoutes.post('/providers/:id/discover-models', async (c) => {
  const userId = LOCAL_OWNER_ID;
  const providerId = c.req.param('id');

  if (providerId === 'chatgpt') {
    const { settingsRepo } = await import('../../db/repositories/index.js');
    if ((await settingsRepo.get<boolean>('chatgpt_connected')) !== true)
      return apiError(
        c,
        { code: ERROR_CODES.INVALID_REQUEST, message: 'Sign in with ChatGPT first.' },
        400
      );
    const { chatGptModels } = await import('../../services/provider/chatgpt-models.js');
    const before = new Set(getProviderConfig(providerId)?.models.map((m) => m.id));
    const models = (await chatGptModels(true))
      .filter((m) => m.chatGpt)
      .map((m) => ({ modelId: m.id, displayName: m.name, isNew: !before.has(m.id) }));
    if (!models.length)
      return apiError(
        c,
        { code: ERROR_CODES.UPDATE_FAILED, message: 'Codex did not return any visible models.' },
        502
      );
    const newModels = models.filter((m) => m.isNew).length;
    return apiResponse(c, {
      message: 'Refreshed ChatGPT models',
      data: {
        provider: providerId,
        providerName: 'ChatGPT',
        sourceUrl: 'Codex model/list',
        models,
        newModels,
        existingModels: models.length - newModels,
      },
    });
  }

  // The key goes to this address, so it must be the one that chats use too.
  let baseUrl: string | undefined;
  let providerName = providerId;

  const builtin = getProviderConfig(providerId);
  if (builtin) {
    baseUrl = (await getProviderEndpoint(providerId)).baseUrl;
    providerName = builtin.name;
  } else {
    const userProvider = await modelConfigsRepo.getProvider(userId, providerId);
    baseUrl = userProvider?.apiBaseUrl;
    providerName = userProvider?.displayName || providerId;
  }

  // Fall back to aggregator config
  if (!baseUrl && isAggregatorProvider(providerId)) {
    const agg = getAggregatorProvider(providerId);
    if (agg) {
      baseUrl = agg.apiBase;
      providerName = agg.name;
    }
  }

  if (!baseUrl) {
    return apiError(
      c,
      {
        code: ERROR_CODES.INVALID_REQUEST,
        message: `Provider "${sanitizeId(providerId)}" has no base URL configured. Set a base URL first.`,
      },
      400
    );
  }

  // Resolve API key for authentication (some local providers require it)
  const apiKey = await getApiKey(providerId);
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (apiKey) {
    headers['Authorization'] = `Bearer ${apiKey}`;
  }

  // The key must not reach a private address, also not through a redirect. A
  // local server without a key, such as LM Studio, stays reachable.
  const guarded = Boolean(apiKey) && process.env.OWNPILOT_ALLOW_LOCAL_LLM_URL !== 'true';

  // Build candidate URLs — different providers use different path patterns
  const origin = baseUrl.replace(/\/v\d+\/?$/, '').replace(/\/+$/, '');
  const candidateUrls = [`${origin}/v1/models`, `${origin}/api/v1/models`, `${origin}/models`];

  // Try each URL pattern until we get a valid model list
  type ModelEntry = { id: string; object?: string; owned_by?: string };
  let modelList: ModelEntry[] | null = null;
  let usedUrl = '';
  let lastError = '';

  for (const url of candidateUrls) {
    try {
      const response = guarded
        ? await safeFetch(url, { headers, timeoutMs: DISCOVERY_TIMEOUT_MS })
        : await fetch(url, { headers, signal: AbortSignal.timeout(DISCOVERY_TIMEOUT_MS) });

      if (!response.ok) {
        lastError = `HTTP ${response.status} from ${url}`;
        continue;
      }

      // Read as text first to handle non-JSON responses gracefully
      const text = await response.text();
      if (!text.trim()) {
        lastError = `Empty response from ${url}`;
        continue;
      }

      let json: unknown;
      try {
        json = JSON.parse(text);
      } catch {
        lastError = `Non-JSON response from ${url}`;
        continue;
      }

      // OpenAI format: { data: [...] } — some providers return a flat array
      const asObj = json as Record<string, unknown>;
      let candidates: ModelEntry[] = [];
      if (Array.isArray(asObj.data)) {
        candidates = asObj.data as ModelEntry[];
      } else if (Array.isArray(json)) {
        candidates = json as ModelEntry[];
      }

      if (candidates.length > 0) {
        modelList = candidates;
        usedUrl = url;
        break;
      }

      lastError = `No models in response from ${url}`;
    } catch (err) {
      const msg = getErrorMessage(err);
      lastError = /abort|timed? ?out/i.test(msg)
        ? `Timeout connecting to ${url}`
        : `Fetch error for ${url}: ${msg}`;
    }
  }

  if (!modelList || modelList.length === 0) {
    return apiError(
      c,
      {
        code: ERROR_CODES.FETCH_ERROR,
        message: `Could not discover models from ${providerName}. ${lastError}`,
      },
      502
    );
  }

  // Save each discovered model as a custom model
  try {
    const discovered: Array<{ modelId: string; displayName: string; isNew: boolean }> = [];
    // Models that are already known keep their limits, prices and on/off state:
    // the values below are only a guess for a model nobody has described yet.
    const known = new Set([
      ...(await modelConfigsRepo.listModels(userId, providerId)).map((m) => m.modelId),
      ...(getProviderConfig(providerId)?.models ?? []).map((m) => m.id),
      ...(getAggregatorProvider(providerId)?.defaultModels ?? []).map((m) => m.id),
    ]);

    for (const model of modelList) {
      if (!model || typeof model.id !== 'string' || !model.id) continue;
      const isNew = !known.has(model.id);

      // Create a readable display name from model ID
      const displayName = model.id
        .replace(/^.*\//, '') // strip org prefix
        .replace(/-/g, ' ')
        .replace(/\b\w/g, (ch: string) => ch.toUpperCase());

      if (isNew) {
        await modelConfigsRepo.upsertModel({
          userId,
          providerId,
          modelId: model.id,
          displayName,
          capabilities: ['chat', 'streaming'] as ModelCapability[],
          contextWindow: 32768,
          maxOutput: 4096,
          pricingInput: 0,
          pricingOutput: 0,
          isEnabled: true,
          isCustom: true,
        });
      }

      discovered.push({ modelId: model.id, displayName, isNew });
    }

    return apiResponse(c, {
      message: `Discovered ${discovered.length} models from ${providerName}`,
      data: {
        provider: providerId,
        providerName,
        sourceUrl: usedUrl,
        models: discovered,
        newModels: discovered.filter((m) => m.isNew).length,
        existingModels: discovered.filter((m) => !m.isNew).length,
      },
    });
  } catch (error) {
    return apiError(
      c,
      {
        code: ERROR_CODES.UPDATE_FAILED,
        message: `Models fetched but failed to save: ${getErrorMessage(error)}`,
      },
      500
    );
  }
});
