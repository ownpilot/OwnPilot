/**
 * Local Providers Routes
 *
 * API endpoints for managing local AI providers (LM Studio, Ollama, LocalAI, vLLM, etc.)
 * Supports full CRUD, model discovery, enable/disable toggle, and default selection.
 */

import { LOCAL_OWNER_ID } from '../config/defaults.js';
import { Hono } from 'hono';
import { localProvidersRepo } from '../db/repositories/local-providers.js';
import { discoverModels } from '../services/local-discovery.js';
import { getLog } from '../services/log.js';
import {
  apiResponse,
  apiError,
  ERROR_CODES,
  zodValidationError,
  getErrorMessage,
  notFoundError,
  parseJsonBody,
} from './helpers.js';
import { wsGateway } from '../ws/server.js';

const log = getLog('LocalProviders');

/**
 * Validate a baseUrl for local provider (SSRF prevention).
 * Allows http/https only, blocks cloud metadata endpoints.
 */
function isValidBaseUrl(raw: unknown): raw is string {
  if (typeof raw !== 'string' || raw.length > 2048) return false;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  // Block cloud metadata endpoints (AWS, GCP, Azure link-local)
  // URL.hostname keeps IPv6 brackets ("[fd00:ec2::254]") — strip them so the
  // IPv6 metadata check below can match.
  const host = parsed.hostname.replace(/^\[|\]$/g, '');
  if (host === '169.254.169.254' || host === 'metadata.google.internal') return false;
  if (host.startsWith('fd00:')) return false;
  return true;
}

/**
 * discoveryEndpoint is resolved against baseUrl at discovery time, so an
 * absolute or protocol-relative value replaces the vetted baseUrl origin.
 * Resolve it the same way and apply the baseUrl checks to the result.
 */
function isValidDiscoveryEndpoint(raw: string | undefined): boolean {
  if (raw === undefined || raw === '') return true;
  try {
    return isValidBaseUrl(new URL(raw, 'http://localhost').href);
  } catch {
    return false;
  }
}

export const localProvidersRoutes = new Hono();

// =============================================================================
// Templates
// =============================================================================

const LOCAL_PROVIDER_TEMPLATES = [
  {
    id: 'lmstudio',
    name: 'LM Studio',
    providerType: 'lmstudio' as const,
    baseUrl: 'http://localhost:1234',
    discoveryEndpoint: '/v1/models',
    description: 'Run models locally with LM Studio',
  },
  {
    id: 'ollama',
    name: 'Ollama',
    providerType: 'ollama' as const,
    baseUrl: 'http://localhost:11434',
    discoveryEndpoint: '/api/tags',
    description: 'Run Llama, Gemma, Qwen and more locally',
  },
  {
    id: 'localai',
    name: 'LocalAI',
    providerType: 'localai' as const,
    baseUrl: 'http://localhost:8080',
    discoveryEndpoint: '/v1/models',
    description: 'OpenAI-compatible local AI server',
  },
  {
    id: 'vllm',
    name: 'vLLM',
    providerType: 'vllm' as const,
    baseUrl: 'http://localhost:8000',
    discoveryEndpoint: '/v1/models',
    description: 'High-throughput LLM serving engine',
  },
  {
    id: 'custom',
    name: 'Custom Local Server',
    providerType: 'custom' as const,
    baseUrl: 'http://localhost:8080',
    discoveryEndpoint: '/v1/models',
    description: 'Any OpenAI-compatible local server',
  },
];

// =============================================================================
// Static Routes (MUST be before parameterized /:id routes)
// =============================================================================

/**
 * GET /templates - Get available local provider templates
 */
localProvidersRoutes.get('/templates', (c) => {
  return apiResponse(c, LOCAL_PROVIDER_TEMPLATES);
});

/**
 * GET / - List all local providers with model counts
 */
localProvidersRoutes.get('/', async (c) => {
  const userId = LOCAL_OWNER_ID;

  try {
    const providers = await localProvidersRepo.listProviders(userId);

    const providersWithCounts = await Promise.all(
      providers.map(async (provider) => {
        const models = await localProvidersRepo.listModels(userId, provider.id);
        return {
          ...provider,
          modelCount: models.length,
        };
      })
    );

    return apiResponse(c, providersWithCounts);
  } catch (error) {
    log.error('Failed to list local providers:', error);
    return apiError(
      c,
      {
        code: ERROR_CODES.LIST_FAILED,
        message: getErrorMessage(error, 'Failed to list local providers'),
      },
      500
    );
  }
});

/**
 * POST / - Create a new local provider
 */
localProvidersRoutes.post('/', async (c) => {
  const userId = LOCAL_OWNER_ID;

  try {
    const body = await parseJsonBody(c);
    const { createLocalProviderSchema } = await import('../middleware/validation.js');
    const parsed = createLocalProviderSchema.safeParse(body);

    if (!parsed.success) {
      return zodValidationError(c, parsed.error.issues);
    }

    const { name, providerType, baseUrl, apiKey, discoveryEndpoint } = parsed.data;

    if (!isValidBaseUrl(baseUrl)) {
      return apiError(
        c,
        { code: ERROR_CODES.INVALID_INPUT, message: 'baseUrl must be a valid http/https URL' },
        400
      );
    }
    if (!isValidDiscoveryEndpoint(discoveryEndpoint)) {
      return apiError(
        c,
        { code: ERROR_CODES.INVALID_INPUT, message: 'discoveryEndpoint is not an allowed URL' },
        400
      );
    }

    const provider = await localProvidersRepo.createProvider({
      userId,
      name,
      providerType,
      baseUrl,
      apiKey,
      discoveryEndpoint,
    });

    wsGateway.broadcast('data:changed', {
      entity: 'local_provider',
      action: 'created',
      id: provider.id,
    });
    return apiResponse(c, provider, 201);
  } catch (error) {
    log.error('Failed to create local provider:', error);
    return apiError(
      c,
      {
        code: ERROR_CODES.CREATE_FAILED,
        message: getErrorMessage(error, 'Failed to create local provider'),
      },
      500
    );
  }
});

// =============================================================================
// Parameterized Routes (/:id and sub-resources)
// =============================================================================

/**
 * GET /:id - Get a single local provider with its models
 */
localProvidersRoutes.get('/:id', async (c) => {
  const userId = LOCAL_OWNER_ID;
  const id = c.req.param('id');

  try {
    const provider = await localProvidersRepo.getProvider(id);

    if (!provider || provider.userId !== userId) {
      return notFoundError(c, 'Local provider', id);
    }

    const models = await localProvidersRepo.listModels(userId, id);

    return apiResponse(c, {
      ...provider,
      models,
    });
  } catch (error) {
    log.error('Failed to get local provider:', error);
    return apiError(
      c,
      {
        code: ERROR_CODES.FETCH_FAILED,
        message: getErrorMessage(error, 'Failed to get local provider'),
      },
      500
    );
  }
});

/**
 * PUT /:id - Update a local provider
 */
localProvidersRoutes.put('/:id', async (c) => {
  const userId = LOCAL_OWNER_ID;
  const id = c.req.param('id');

  try {
    const existing = await localProvidersRepo.getProvider(id);
    if (!existing || existing.userId !== userId) {
      return notFoundError(c, 'Local provider', id);
    }

    const body = await parseJsonBody(c);
    const { updateLocalProviderSchema } = await import('../middleware/validation.js');
    const parsed = updateLocalProviderSchema.safeParse(body);

    if (!parsed.success) {
      return zodValidationError(c, parsed.error.issues);
    }

    const { name, baseUrl, apiKey, discoveryEndpoint, isEnabled } = parsed.data;

    if (baseUrl !== undefined && !isValidBaseUrl(baseUrl)) {
      return apiError(
        c,
        { code: ERROR_CODES.INVALID_INPUT, message: 'baseUrl must be a valid http/https URL' },
        400
      );
    }
    if (!isValidDiscoveryEndpoint(discoveryEndpoint)) {
      return apiError(
        c,
        { code: ERROR_CODES.INVALID_INPUT, message: 'discoveryEndpoint is not an allowed URL' },
        400
      );
    }

    const updated = await localProvidersRepo.updateProvider(id, {
      name,
      baseUrl,
      apiKey,
      discoveryEndpoint,
      isEnabled,
    });

    if (!updated) {
      return notFoundError(c, 'Local provider', id);
    }

    wsGateway.broadcast('data:changed', { entity: 'local_provider', action: 'updated', id });
    return apiResponse(c, updated);
  } catch (error) {
    log.error('Failed to update local provider:', error);
    return apiError(
      c,
      {
        code: ERROR_CODES.UPDATE_FAILED,
        message: getErrorMessage(error, 'Failed to update local provider'),
      },
      500
    );
  }
});

/**
 * DELETE /:id - Delete a local provider (CASCADE deletes its models)
 */
localProvidersRoutes.delete('/:id', async (c) => {
  const userId = LOCAL_OWNER_ID;
  const id = c.req.param('id');

  try {
    const existing = await localProvidersRepo.getProvider(id);
    if (!existing || existing.userId !== userId) {
      return notFoundError(c, 'Local provider', id);
    }

    const deleted = await localProvidersRepo.deleteProvider(id);

    if (!deleted) {
      return notFoundError(c, 'Local provider', id);
    }

    wsGateway.broadcast('data:changed', { entity: 'local_provider', action: 'deleted', id });
    return apiResponse(c, { message: 'Local provider deleted' });
  } catch (error) {
    log.error('Failed to delete local provider:', error);
    return apiError(
      c,
      {
        code: ERROR_CODES.DELETE_FAILED,
        message: getErrorMessage(error, 'Failed to delete local provider'),
      },
      500
    );
  }
});

/**
 * PATCH /:id/toggle - Toggle provider enabled/disabled
 */
localProvidersRoutes.patch('/:id/toggle', async (c) => {
  const userId = LOCAL_OWNER_ID;
  const id = c.req.param('id');

  try {
    const body = await parseJsonBody(c);
    const { toggleEnabledSchema } = await import('../middleware/validation.js');
    const parsed = toggleEnabledSchema.safeParse(body);

    if (!parsed.success) {
      return zodValidationError(c, parsed.error.issues);
    }

    const { enabled } = parsed.data;

    const existing = await localProvidersRepo.getProvider(id);
    if (!existing || existing.userId !== userId) {
      return notFoundError(c, 'Local provider', id);
    }

    const updated = await localProvidersRepo.updateProvider(id, { isEnabled: enabled });

    if (!updated) {
      return notFoundError(c, 'Local provider', id);
    }

    wsGateway.broadcast('data:changed', { entity: 'local_provider', action: 'updated', id });
    return apiResponse(c, updated);
  } catch (error) {
    log.error('Failed to toggle local provider:', error);
    return apiError(
      c,
      {
        code: ERROR_CODES.TOGGLE_FAILED,
        message: getErrorMessage(error, 'Failed to toggle local provider'),
      },
      500
    );
  }
});

/**
 * PATCH /:id/set-default - Set as the default local provider
 */
localProvidersRoutes.patch('/:id/set-default', async (c) => {
  const userId = LOCAL_OWNER_ID;
  const id = c.req.param('id');

  try {
    const existing = await localProvidersRepo.getProvider(id);
    if (!existing || existing.userId !== userId) {
      return notFoundError(c, 'Local provider', id);
    }

    await localProvidersRepo.setDefault(userId, id);

    wsGateway.broadcast('data:changed', { entity: 'local_provider', action: 'updated', id });
    return apiResponse(c, { message: 'Default local provider updated' });
  } catch (error) {
    log.error('Failed to set default local provider:', error);
    return apiError(
      c,
      {
        code: ERROR_CODES.UPDATE_FAILED,
        message: getErrorMessage(error, 'Failed to set default local provider'),
      },
      500
    );
  }
});

/**
 * POST /:id/discover - Discover models from a local provider
 *
 * Contacts the provider's discovery endpoint, upserts discovered models,
 * and tracks new vs existing models.
 */
localProvidersRoutes.post('/:id/discover', async (c) => {
  const userId = LOCAL_OWNER_ID;
  const id = c.req.param('id');

  try {
    const provider = await localProvidersRepo.getProvider(id);

    if (!provider || provider.userId !== userId) {
      return notFoundError(c, 'Local provider', id);
    }

    const result = await discoverModels(provider);

    // If discovery returned an error and no models, report upstream failure
    if (result.error && (!result.models || result.models.length === 0)) {
      return apiError(c, { code: ERROR_CODES.FETCH_ERROR, message: result.error }, 502);
    }

    const discovered = result.models || [];

    // Get existing models before upserting so we can track new vs existing
    const existingModels = await localProvidersRepo.listModels(userId, id);
    const existingModelIds = new Set(existingModels.map((m) => m.modelId));

    let newCount = 0;
    let existingCount = 0;

    for (const model of discovered) {
      const isNew = !existingModelIds.has(model.modelId);

      await localProvidersRepo.upsertModel({
        localProviderId: id,
        modelId: model.modelId,
        displayName: model.displayName,
        metadata: model.metadata,
      });

      if (isNew) {
        newCount++;
      } else {
        existingCount++;
      }
    }

    // Update the provider's last discovery timestamp
    await localProvidersRepo.updateDiscoveredAt(id);

    return apiResponse(c, {
      sourceUrl: result.sourceUrl,
      totalModels: discovered.length,
      newModels: newCount,
      existingModels: existingCount,
      models: discovered,
    });
  } catch (error) {
    log.error('Failed to discover models:', error);
    return apiError(
      c,
      {
        code: ERROR_CODES.FETCH_FAILED,
        message: getErrorMessage(error, 'Failed to discover models'),
      },
      500
    );
  }
});

/**
 * GET /:id/models - List models for a local provider
 */
localProvidersRoutes.get('/:id/models', async (c) => {
  const userId = LOCAL_OWNER_ID;
  const id = c.req.param('id');

  try {
    const models = await localProvidersRepo.listModels(userId, id);

    return apiResponse(c, models);
  } catch (error) {
    log.error('Failed to list local provider models:', error);
    return apiError(
      c,
      { code: ERROR_CODES.LIST_FAILED, message: getErrorMessage(error, 'Failed to list models') },
      500
    );
  }
});

/**
 * PATCH /:id/models/:modelId/toggle - Toggle a model enabled/disabled
 *
 * The modelId path parameter is URI-encoded since model IDs can contain slashes.
 * We look up the model by its logical modelId within the provider, then use
 * the database record's id to perform the toggle.
 */
localProvidersRoutes.patch('/:id/models/:modelId/toggle', async (c) => {
  const id = c.req.param('id');
  let modelId: string;
  try {
    modelId = decodeURIComponent(c.req.param('modelId'));
  } catch {
    return apiError(
      c,
      { code: ERROR_CODES.INVALID_INPUT, message: 'Invalid model ID encoding' },
      400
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

    // Find the model by provider ID + logical modelId to get its DB record id
    const userId = LOCAL_OWNER_ID;
    const models = await localProvidersRepo.listModels(userId, id);
    const model = models.find((m) => m.modelId === modelId);

    if (!model) {
      return notFoundError(c, 'Model', modelId);
    }

    await localProvidersRepo.toggleModel(model.id, enabled);

    wsGateway.broadcast('data:changed', { entity: 'local_provider', action: 'updated', id });
    return apiResponse(c, { message: `Model ${enabled ? 'enabled' : 'disabled'}`, enabled });
  } catch (error) {
    log.error('Failed to toggle model:', error);
    return apiError(
      c,
      {
        code: ERROR_CODES.TOGGLE_FAILED,
        message: getErrorMessage(error, 'Failed to toggle model'),
      },
      500
    );
  }
});
