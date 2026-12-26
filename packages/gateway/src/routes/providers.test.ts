/**
 * Providers Routes Tests
 *
 * Integration tests for the providers API endpoints.
 * Mocks core provider config, model configs repo, local providers repo, and settings.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Hono } from 'hono';
import { requestId } from '../middleware/request-id.js';
import { errorHandler } from '../middleware/error-handler.js';

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

const mockModelConfigsRepo = {
  listUserProviderConfigs: vi.fn(async () => []),
  getUserProviderConfig: vi.fn(async () => null),
  upsertUserProviderConfig: vi.fn(),
  deleteUserProviderConfig: vi.fn(async () => true),
  toggleUserProviderConfig: vi.fn(),
};

const mockLocalProvidersRepo = {
  listProviders: vi.fn(async () => []),
  listModels: vi.fn(async () => []),
};

vi.mock('../db/repositories/model-configs.js', () => ({
  modelConfigsRepo: mockModelConfigsRepo,
}));

vi.mock('../db/repositories/index.js', () => ({
  localProvidersRepo: mockLocalProvidersRepo,
}));

const mockInvalidateAgentCache = vi.hoisted(() => vi.fn());
vi.mock('../services/agent/cache.js', () => ({
  invalidateAgentCache: mockInvalidateAgentCache,
}));

vi.mock('./settings.js', () => ({
  getConfiguredProviderIds: vi.fn(async () => new Set<string>()),
}));

const mockDetectCliChatProviders = vi.fn((): unknown[] => []);
vi.mock('../services/cli/chat-provider.js', () => ({
  detectCliChatProviders: () => mockDetectCliChatProviders(),
}));

vi.mock('@ownpilot/core/agent', async (importOriginal) => {
  const original = await importOriginal<Record<string, unknown>>();
  return {
    ...original,
    loadProviderConfig: vi.fn((id: string) => {
      if (id === 'openai') {
        return {
          id: 'openai',
          name: 'OpenAI',
          type: 'openai',
          baseUrl: 'https://api.openai.com/v1',
          apiKeyEnv: 'OPENAI_API_KEY',
          docsUrl: 'https://platform.openai.com/docs',
          features: {
            streaming: true,
            toolUse: true,
            vision: true,
            jsonMode: true,
            systemMessage: true,
          },
          models: [
            { id: 'gpt-4', name: 'GPT-4', capabilities: ['chat'] },
            { id: 'gpt-3.5-turbo', name: 'GPT-3.5 Turbo', capabilities: ['chat'] },
          ],
        };
      }
      if (id === 'anthropic') {
        return {
          id: 'anthropic',
          name: 'Anthropic',
          type: 'anthropic',
          baseUrl: 'https://api.anthropic.com/v1',
          apiKeyEnv: 'ANTHROPIC_API_KEY',
          docsUrl: 'https://docs.anthropic.com',
          features: {
            streaming: true,
            toolUse: true,
            vision: true,
            jsonMode: false,
            systemMessage: true,
          },
          models: [{ id: 'claude-3-opus', name: 'Claude 3 Opus', capabilities: ['chat'] }],
        };
      }
      return null;
    }),
    PROVIDER_IDS: ['openai', 'anthropic'],
  };
});

// Import after mocks
const { providersRoutes } = await import('./providers.js');
const { getConfiguredProviderIds } = await import('./settings.js');
const { loadProviderConfig } = await import('@ownpilot/core/agent');

// ---------------------------------------------------------------------------
// App setup
// ---------------------------------------------------------------------------

function createApp() {
  const app = new Hono();
  app.use('*', requestId);
  app.route('/providers', providersRoutes);
  app.onError(errorHandler);
  return app;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('Providers Routes', () => {
  let app: Hono;

  beforeEach(() => {
    vi.clearAllMocks();
    app = createApp();
  });

  // ========================================================================
  // GET /providers
  // ========================================================================

  describe('GET /providers', () => {
    it('returns list of providers with categories', async () => {
      const res = await app.request('/providers');

      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.success).toBe(true);
      expect(json.data.providers).toBeDefined();
      expect(json.data.categories).toBeDefined();
      expect(json.data.total).toBeGreaterThanOrEqual(2);
    });

    it('includes configured status from API key source', async () => {
      vi.mocked(getConfiguredProviderIds).mockResolvedValueOnce(new Set(['openai']));

      const res = await app.request('/providers');
      const json = await res.json();
      const openai = json.data.providers.find((p: { id: string }) => p.id === 'openai');

      expect(openai.isConfigured).toBe(true);
      expect(openai.configSource).toBe('database');
    });

    it.each(['/providers/openai', '/providers/openai/models'])(
      '%s says whether the provider has credentials',
      async (path) => {
        expect((await (await app.request(path)).json()).data.isConfigured).toBe(false);
        vi.mocked(getConfiguredProviderIds).mockResolvedValueOnce(new Set(['openai']));
        expect((await (await app.request(path)).json()).data.isConfigured).toBe(true);
      }
    );

    it('includes local providers', async () => {
      mockLocalProvidersRepo.listProviders.mockResolvedValue([
        {
          id: 'ollama-local',
          name: 'Ollama',
          isEnabled: true,
          baseUrl: 'http://localhost:11434',
          providerType: 'ollama',
        },
      ]);
      mockLocalProvidersRepo.listModels.mockResolvedValue([
        {
          localProviderId: 'ollama-local',
          modelId: 'llama2',
          displayName: 'Llama 2',
          isEnabled: true,
        },
      ]);

      const res = await app.request('/providers');
      const json = await res.json();
      const ollama = json.data.providers.find((p: { id: string }) => p.id === 'ollama-local');

      expect(ollama).toBeDefined();
      expect(ollama.type).toBe('local');
      expect(ollama.modelCount).toBe(1);
    });

    it('includes user override data', async () => {
      mockModelConfigsRepo.listUserProviderConfigs.mockResolvedValue([
        {
          providerId: 'openai',
          baseUrl: 'https://custom.api/v1',
          isEnabled: true,
          providerType: 'openai',
        },
      ]);

      const res = await app.request('/providers');
      const json = await res.json();
      const openai = json.data.providers.find((p: { id: string }) => p.id === 'openai');

      expect(openai.hasOverride).toBe(true);
      expect(openai.baseUrl).toBe('https://custom.api/v1');
    });

    it('reports the stored enabled state and subscription billing of CLI providers (F1071)', async () => {
      const cli = (id: string) => ({
        id,
        displayName: id,
        binary: id.replace('cli-', ''),
        installed: true,
        authenticated: true,
        models: ['default'],
      });
      mockDetectCliChatProviders.mockReturnValueOnce([
        cli('cli-claude'),
        cli('cli-codex'),
        cli('cli-gemini'),
      ]);
      mockModelConfigsRepo.listUserProviderConfigs.mockResolvedValueOnce([
        { providerId: 'cli-claude', isEnabled: false, billingType: 'pay-per-use' },
        {
          providerId: 'cli-codex',
          isEnabled: true,
          billingType: 'subscription',
          subscriptionCostUsd: 20,
          subscriptionPlan: 'Plus',
        },
      ]);

      const res = await app.request('/providers');
      const json = await res.json();
      const byId = (id: string) => json.data.providers.find((p: { id: string }) => p.id === id);

      expect(byId('cli-claude')).toMatchObject({
        type: 'cli',
        isEnabled: false,
        hasOverride: true,
        billingType: 'free',
      });
      expect(byId('cli-codex')).toMatchObject({
        isEnabled: true,
        hasOverride: true,
        billingType: 'subscription',
        subscriptionCostUsd: 20,
        subscriptionPlan: 'Plus',
      });
      expect(byId('cli-gemini')).toMatchObject({
        isEnabled: true,
        hasOverride: false,
        billingType: 'free',
      });
    });
  });

  // ========================================================================
  // GET /providers/categories
  // ========================================================================

  describe('GET /providers/categories', () => {
    it('returns provider categories', async () => {
      const res = await app.request('/providers/categories');

      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.success).toBe(true);
      expect(json.data.categories).toBeDefined();
    });
  });

  // ========================================================================
  // GET /providers/:id
  // ========================================================================

  describe('GET /providers/:id', () => {
    it('returns provider config', async () => {
      const res = await app.request('/providers/openai');

      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.success).toBe(true);
      expect(json.data.id).toBe('openai');
      expect(json.data.name).toBe('OpenAI');
    });

    it('returns 404 for unknown provider', async () => {
      const res = await app.request('/providers/nonexistent');

      expect(res.status).toBe(404);
      const json = await res.json();
      expect(json.error.code).toBe('PROVIDER_NOT_FOUND');
    });

    // core loadProviderConfig path.joins `${id}.json` and Hono decodes %2F in
    // params: an undiscovered id must never reach it (F931).
    it('rejects a path-traversal id on every :id route without reading the file', async () => {
      const load = vi.mocked(loadProviderConfig);
      const original = load.getMockImplementation()!;
      // Emulate the real loader: any reachable *.json parses into a "config".
      load.mockImplementation((id: string) =>
        id.includes('..')
          ? ({ private_key: 'FAKE-SECRET', models: [] } as unknown as ReturnType<
              typeof loadProviderConfig
            >)
          : original(id)
      );
      try {
        const evil = '..%2F..%2F..%2Fsecrets%2Fservice-account';
        const responses = await Promise.all([
          app.request(`/providers/${evil}`),
          app.request(`/providers/${evil}/models`),
          app.request(`/providers/${evil}/config`),
          app.request(`/providers/${evil}/config`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ notes: 'x' }),
          }),
          app.request(`/providers/${evil}/toggle`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ enabled: false }),
          }),
        ]);
        for (const res of responses) {
          expect(res.status).toBe(404);
          expect(await res.text()).not.toContain('FAKE-SECRET');
        }
        expect(load).not.toHaveBeenCalledWith(expect.stringContaining('..'));
        expect(mockModelConfigsRepo.upsertUserProviderConfig).not.toHaveBeenCalled();
        expect(mockModelConfigsRepo.toggleUserProviderConfig).not.toHaveBeenCalled();
      } finally {
        load.mockImplementation(original);
      }
    });

    it('includes user override details', async () => {
      mockModelConfigsRepo.getUserProviderConfig.mockResolvedValue({
        baseUrl: 'https://custom.api/v1',
        providerType: 'openai',
        isEnabled: true,
        apiKeyEnv: 'CUSTOM_KEY',
        notes: 'Custom endpoint',
      });

      const res = await app.request('/providers/openai');
      const json = await res.json();

      expect(json.data.hasOverride).toBe(true);
      expect(json.data.userOverride).toBeDefined();
      expect(json.data.userOverride.baseUrl).toBe('https://custom.api/v1');
    });
  });

  // ========================================================================
  // GET /providers/:id/models
  // ========================================================================

  describe('GET /providers/:id/models', () => {
    it('returns models for a provider', async () => {
      const res = await app.request('/providers/openai/models');

      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.data.provider).toBe('openai');
      expect(json.data.models).toHaveLength(2);
    });

    it('returns 404 for unknown provider', async () => {
      const res = await app.request('/providers/nonexistent/models');

      expect(res.status).toBe(404);
    });
  });

  // ========================================================================
  // GET /providers/:id/config
  // ========================================================================

  describe('GET /providers/:id/config', () => {
    it('returns base and effective config', async () => {
      mockModelConfigsRepo.getUserProviderConfig.mockResolvedValue(null);

      const res = await app.request('/providers/openai/config');

      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.data.providerId).toBe('openai');
      expect(json.data.baseConfig).toBeDefined();
      expect(json.data.effectiveConfig).toBeDefined();
      expect(json.data.userOverride).toBeNull();
    });

    it('returns 404 for unknown provider', async () => {
      const res = await app.request('/providers/nonexistent/config');

      expect(res.status).toBe(404);
    });

    // Regression (F961): the edit form re-opened on 'pay-per-use' because
    // billing was never part of the override payload.
    it('returns the stored billing fields in userOverride', async () => {
      mockModelConfigsRepo.getUserProviderConfig.mockResolvedValue({
        providerId: 'openai',
        isEnabled: true,
        billingType: 'subscription',
        subscriptionCostUsd: 20,
        subscriptionPlan: 'Plus',
      });

      const res = await app.request('/providers/openai/config');

      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.data.userOverride).toMatchObject({
        billingType: 'subscription',
        subscriptionCostUsd: 20,
        subscriptionPlan: 'Plus',
      });
    });
  });

  // ========================================================================
  // PUT /providers/:id/config
  // ========================================================================

  describe('PUT /providers/:id/config', () => {
    const put = (body: unknown) =>
      app.request('/providers/openai/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });

    it('stores no copy of the catalog values, and rebuilds the agents', async () => {
      mockModelConfigsRepo.upsertUserProviderConfig.mockResolvedValueOnce({ providerId: 'openai' });
      const { loadProviderConfig } = await import('@ownpilot/core/agent');
      const catalog = loadProviderConfig('openai')!;

      await put({ baseUrl: catalog.baseUrl, providerType: catalog.type, notes: 'n' });

      expect(mockModelConfigsRepo.upsertUserProviderConfig).toHaveBeenCalledWith(
        expect.objectContaining({ baseUrl: null, providerType: null, notes: 'n' })
      );
      expect(mockInvalidateAgentCache).toHaveBeenCalled();
    });

    it('refuses an address that is no URL or is private', async () => {
      mockModelConfigsRepo.upsertUserProviderConfig.mockClear();
      vi.stubEnv('OWNPILOT_ALLOW_LOCAL_LLM_URL', '');
      expect((await put({ baseUrl: 'proxy.example' })).status).toBe(400);
      expect((await put({ baseUrl: 'http://127.0.0.1:4000' })).status).toBe(400);
      expect(mockModelConfigsRepo.upsertUserProviderConfig).not.toHaveBeenCalled();
      vi.unstubAllEnvs();
    });

    it('updates provider config override', async () => {
      mockModelConfigsRepo.upsertUserProviderConfig.mockResolvedValue({
        baseUrl: 'https://custom.api/v1',
        providerType: 'openai',
        isEnabled: true,
        apiKeyEnv: null,
        notes: null,
      });

      const res = await app.request('/providers/openai/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ baseUrl: 'https://custom.api/v1' }),
      });

      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.data.userOverride.baseUrl).toBe('https://custom.api/v1');
    });

    // Regression (F961): billing fields were validated, then silently dropped.
    it('forwards billing fields to the repository and echoes them back', async () => {
      mockModelConfigsRepo.upsertUserProviderConfig.mockImplementationOnce(
        async (input: Record<string, unknown>) => ({ isEnabled: true, ...input })
      );

      const res = await app.request('/providers/openai/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          billingType: 'subscription',
          subscriptionCostUsd: 20,
          subscriptionPlan: 'Plus',
        }),
      });

      expect(res.status).toBe(200);
      expect(mockModelConfigsRepo.upsertUserProviderConfig).toHaveBeenCalledWith(
        expect.objectContaining({
          providerId: 'openai',
          billingType: 'subscription',
          subscriptionCostUsd: 20,
          subscriptionPlan: 'Plus',
        })
      );
      const json = await res.json();
      expect(json.data.userOverride).toMatchObject({
        billingType: 'subscription',
        subscriptionCostUsd: 20,
        subscriptionPlan: 'Plus',
      });
    });

    it('rejects an unknown billing type without writing', async () => {
      const res = await app.request('/providers/openai/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ billingType: 'lifetime' }),
      });

      expect(res.status).toBe(400);
      expect(mockModelConfigsRepo.upsertUserProviderConfig).not.toHaveBeenCalled();
    });

    it('returns 404 for unknown provider', async () => {
      const res = await app.request('/providers/nonexistent/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ baseUrl: 'https://custom.api/v1' }),
      });

      expect(res.status).toBe(404);
    });
  });

  // ========================================================================
  // DELETE /providers/:id/config
  // ========================================================================

  describe('DELETE /providers/:id/config', () => {
    it('deletes provider config override', async () => {
      const res = await app.request('/providers/openai/config', { method: 'DELETE' });

      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.data.providerId).toBe('openai');
      expect(json.data.deleted).toBe(true);
    });
  });

  // ========================================================================
  // PATCH /providers/:id/toggle
  // ========================================================================

  describe('PATCH /providers/:id/toggle', () => {
    it('toggles provider enabled state', async () => {
      mockModelConfigsRepo.getUserProviderConfig.mockResolvedValue({ isEnabled: false });

      const res = await app.request('/providers/openai/toggle', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: false }),
      });

      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.data.isEnabled).toBe(false);
    });

    it('returns 404 for unknown provider', async () => {
      const res = await app.request('/providers/nonexistent/toggle', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: true }),
      });

      expect(res.status).toBe(404);
    });

    it('returns 400 for non-boolean enabled', async () => {
      const res = await app.request('/providers/openai/toggle', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: 'yes' }),
      });

      expect(res.status).toBe(400);
    });
  });

  // ========================================================================
  // GET /providers/overrides/all
  // ========================================================================

  describe('GET /providers/overrides/all', () => {
    it('returns all user overrides', async () => {
      mockModelConfigsRepo.listUserProviderConfigs.mockResolvedValue([
        { providerId: 'openai', baseUrl: 'https://custom/v1', isEnabled: true },
      ]);

      const res = await app.request('/providers/overrides/all');

      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.data.overrides).toHaveLength(1);
      expect(json.data.total).toBe(1);
    });
  });
});
