/** Exercises real provider-auth routes, catalog, orchestration and app-settings.
 * The session, repository and provider HTTP transport are the only fixtures.
 */
import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
import type { MiddlewareHandler } from 'hono';
import { getAvailableProviders } from '@ownpilot/core/agent';
import { providerAuthRoutes } from '../../routes/auth.js';
import {
  getResolvedAuth,
  getProviderOAuthOverride,
  AUTH_PREFIX,
  API_KEY_PREFIX,
  PROVIDER_OAUTH_CONFIG_PREFIX,
} from '../app-settings.js';
import {
  _clearPendingDeviceFlowsForTest,
  getProviderOAuthConfig,
  resolveAuthForRequest,
} from './oauth-flow.js';

const db = vi.hoisted(() => ({
  values: new Map<string, string>(),
  get: vi.fn(),
  set: vi.fn(),
  delete: vi.fn(),
}));
vi.mock('../../db/repositories/index.js', () => ({
  settingsRepo: { get: db.get, set: db.set, delete: db.delete },
  localProvidersRepo: {},
}));
vi.mock('../../middleware/ui-session.js', () => ({
  uiSessionMiddleware: (async (_c, next) => {
    await next();
  }) satisfies MiddlewareHandler,
}));

const provider = 'github-models';
const legacy = 'GITHUBMODELS';
const config = {
  deviceCodeUrl: 'https://oauth.example.test/device',
  tokenUrl: 'https://oauth.example.test/token',
  clientId: 'review-app',
  scopes: ['profile'],
};
const auth = { method: 'oauth2_device_code', value: 'synthetic-token' };
const request = (path: string, method = 'GET', body?: unknown) =>
  providerAuthRoutes.request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const saveConfig = (id = provider) => request(`/config/${id}`, 'PUT', config);
const blob = (prefix: string, id: string, value: unknown) =>
  db.values.set(`${prefix}${id}`, JSON.stringify(value));

beforeEach(() => {
  _clearPendingDeviceFlowsForTest();
  db.values.clear();
  db.get.mockReset().mockImplementation((key: string) => db.values.get(key) ?? null);
  db.set.mockReset().mockImplementation(async (key: string, value: string) => {
    db.values.set(key, value);
  });
  db.delete.mockReset().mockImplementation(async (key: string) => db.values.delete(key));
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request) => {
      if (input === config.deviceCodeUrl)
        return Response.json({
          device_code: 'private-device',
          user_code: 'CODE',
          verification_uri: 'https://oauth.example.test/verify',
          expires_in: 300,
          interval: 5,
        });
      if (input === config.tokenUrl)
        return Response.json({ access_token: auth.value, expires_in: 3600 });
      throw new Error(`Unexpected provider transport: ${String(input)}`);
    })
  );
});
afterEach(() => {
  _clearPendingDeviceFlowsForTest();
  vi.unstubAllGlobals();
});

describe('provider OAuth catalog identity', () => {
  it('uses the actual catalog provider as the control for the round', () => {
    expect(getAvailableProviders()).toContain(provider);
    expect(getAvailableProviders()).toContain('openai');
  });
  it('saves config under the same hyphenated ID that the resolver reads', async () => {
    expect((await saveConfig()).status).toBe(200);
    expect(await getProviderOAuthOverride(provider)).toEqual(config);
    expect(await getProviderOAuthConfig(provider)).toMatchObject(config);
    expect(db.values.has(`${PROVIDER_OAUTH_CONFIG_PREFIX}${provider}`)).toBe(true);
    const read = await request(`/config/${provider}`);
    expect((await read.json()).data).toEqual({ provider, override: config });
  });
  it('advertises saved OAuth readiness under the catalog ID', async () => {
    await saveConfig();
    const response = await request('/providers');
    const entries = (await response.json()).data.providers;
    expect(
      entries.find((entry: { provider: string }) => entry.provider === provider)
    ).toMatchObject({ oauthCapable: true, oauthReady: true });
  });
  it('starts from an already stored canonical config instead of inventing another ID', async () => {
    blob(PROVIDER_OAUTH_CONFIG_PREFIX, provider, config);
    const response = await request('/oauth/device/start', 'POST', { provider });
    expect(response.status).toBe(200);
    expect((await response.json()).data).toMatchObject({ provider, userCode: 'CODE' });
  });
  it('makes a completed route login available to the chat credential resolver and provider list', async () => {
    await saveConfig();
    expect((await request('/oauth/device/start', 'POST', { provider })).status).toBe(200);
    const response = await request('/oauth/device/poll', 'POST', { provider });
    expect(response.status).toBe(200);
    const completed = await response.json();
    expect(completed.data.status).toBe('success');
    expect(completed.data.auth).toBeUndefined();
    expect(await resolveAuthForRequest(provider)).toMatchObject({ value: auth.value });
    const entries = (await (await request('/providers')).json()).data.providers;
    expect(
      entries.find((entry: { provider: string }) => entry.provider === provider)
    ).toMatchObject({ storedMethod: auth.method });
  });
  it('signs out the canonical credential and keeps the independent legacy API key', async () => {
    blob(AUTH_PREFIX, provider, auth);
    db.values.set(`${API_KEY_PREFIX}${provider}`, 'independent-key');
    expect((await request('/signout', 'POST', { provider })).status).toBe(200);
    expect(db.values.has(`${AUTH_PREFIX}${provider}`)).toBe(false);
    expect(await getResolvedAuth(provider)).toEqual({
      method: 'api_key',
      value: 'independent-key',
    });
  });
  it.each(['github/models', '../github-models', 'github models', 'github:models', '!!!'])(
    'rejects invalid ID %s instead of deleting a folded provider record',
    async (invalid) => {
      blob(AUTH_PREFIX, legacy, auth);
      const response = await request('/signout', 'POST', { provider: invalid });
      expect(response.status).toBe(400);
      expect(db.delete).not.toHaveBeenCalled();
      expect(db.values.has(`${AUTH_PREFIX}${legacy}`)).toBe(true);
    }
  );
  it('preserves an unknown custom provider ID with dots, case and hyphens', async () => {
    const custom = 'Acme.Tools-1';
    expect((await saveConfig(custom)).status).toBe(200);
    expect(await getProviderOAuthOverride(custom)).toEqual(config);
    expect((await (await request(`/config/${custom}`)).json()).data.provider).toBe(custom);
  });
  it('canonicalizes a known catalog case alias before storing config', async () => {
    const response = await saveConfig('OPENAI');
    expect(response.status).toBe(200);
    expect((await response.json()).data.provider).toBe('openai');
    expect(db.values.has(`${PROVIDER_OAUTH_CONFIG_PREFIX}openai`)).toBe(true);
  });
  it('retains the existing exact uppercase custom-provider control', async () => {
    const custom = 'OWNPILOT_REVIEW';
    expect((await saveConfig(custom)).status).toBe(200);
    expect(await getProviderOAuthOverride(custom)).toEqual(config);
  });
  it('reads an unambiguous legacy folded OAuth record without moving data', async () => {
    blob(PROVIDER_OAUTH_CONFIG_PREFIX, legacy, config);
    blob(AUTH_PREFIX, legacy, auth);
    expect(await getProviderOAuthOverride(provider)).toEqual(config);
    expect(await getResolvedAuth(provider)).toEqual(auth);
    expect(db.set).not.toHaveBeenCalled();
    expect(db.delete).not.toHaveBeenCalled();
  });
  it('prefers canonical records when both canonical and legacy data exist', async () => {
    blob(PROVIDER_OAUTH_CONFIG_PREFIX, legacy, { ...config, clientId: 'old' });
    blob(PROVIDER_OAUTH_CONFIG_PREFIX, provider, config);
    blob(AUTH_PREFIX, legacy, { ...auth, value: 'old' });
    blob(AUTH_PREFIX, provider, auth);
    expect(await getProviderOAuthOverride(provider)).toEqual(config);
    expect(await getResolvedAuth(provider)).toEqual(auth);
  });
  it('clears both canonical and legacy OAuth records so old settings cannot reappear', async () => {
    for (const id of [provider, legacy]) {
      blob(PROVIDER_OAUTH_CONFIG_PREFIX, id, config);
      blob(AUTH_PREFIX, id, auth);
    }
    db.values.set(`${API_KEY_PREFIX}${provider}`, 'independent-key');
    expect((await request(`/config/${provider}`, 'DELETE')).status).toBe(200);
    expect((await request('/signout', 'POST', { provider })).status).toBe(200);
    for (const id of [provider, legacy]) {
      expect(db.values.has(`${PROVIDER_OAUTH_CONFIG_PREFIX}${id}`)).toBe(false);
      expect(db.values.has(`${AUTH_PREFIX}${id}`)).toBe(false);
    }
    expect(db.values.get(`${API_KEY_PREFIX}${provider}`)).toBe('independent-key');
  });
  it('does not inherit another catalog provider legacy record for an unknown lookalike ID', async () => {
    blob(PROVIDER_OAUTH_CONFIG_PREFIX, legacy, config);
    blob(AUTH_PREFIX, legacy, auth);
    expect(await getProviderOAuthOverride('githubmodels')).toBeUndefined();
    expect(await getResolvedAuth('githubmodels')).toBeUndefined();
  });
});
