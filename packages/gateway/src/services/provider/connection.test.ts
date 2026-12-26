/**
 * Which address a model request really goes to. The clients are the real ones,
 * only fetch, the stored settings and the credentials are replaced: a mocked
 * createProvider() would not show that a client drops the base URL.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createProvider } from '@ownpilot/core/agent';

const h = vi.hoisted(() => ({
  getUserProviderConfig: vi.fn(),
  getProvider: vi.fn(),
  getLocalProvider: vi.fn(),
  getProviderApiKey: vi.fn(),
  resolveAuthForRequest: vi.fn(),
  isPrivateUrlAsync: vi.fn(),
}));

vi.mock('../../db/repositories/index.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  modelConfigsRepo: { getUserProviderConfig: h.getUserProviderConfig, getProvider: h.getProvider },
  localProvidersRepo: { getProviderSync: h.getLocalProvider },
}));
vi.mock('../agent/cache.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getProviderApiKey: h.getProviderApiKey,
}));
vi.mock('../auth/oauth-flow.js', () => ({ resolveAuthForRequest: h.resolveAuthForRequest }));
vi.mock('../../utils/ssrf.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  isPrivateUrlAsync: h.isPrivateUrlAsync,
}));

import { connectProvider, getProviderConnection, getProviderEndpoint } from './connection.js';

const fetchMock = vi.fn(async () => new Response('{}', { status: 500 }));
const request = {
  model: { model: 'm', maxTokens: 10 },
  messages: [{ role: 'user' as const, content: 'hi' }],
};

/** The address the first request goes to. */
async function requestedUrl(providerId: string): Promise<string> {
  await (await connectProvider(providerId))!.complete(request);
  return String((fetchMock.mock.calls as unknown[][])[0]![0]);
}

describe('provider connection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('fetch', fetchMock);
    // The clients of core look up private addresses themselves; no DNS here.
    vi.stubEnv('OWNPILOT_ALLOW_LOCAL_LLM_URL', 'true');
    h.getUserProviderConfig.mockResolvedValue(null);
    h.getProvider.mockResolvedValue(null);
    h.getLocalProvider.mockReturnValue(null);
    h.getProviderApiKey.mockResolvedValue('key');
    h.resolveAuthForRequest.mockResolvedValue(undefined);
    h.isPrivateUrlAsync.mockResolvedValue(false);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it.each([
    ['openai', 'https://proxy.example/v1/chat/completions'],
    ['anthropic', 'https://proxy.example/v1/messages'],
    ['google', 'https://proxy.example/v1/models/m:generateContent'],
    ['groq', 'https://proxy.example/v1/chat/completions'],
    ['openrouter', 'https://proxy.example/v1/chat/completions'],
  ])('sends requests for %s to the base URL of the owner', async (providerId, url) => {
    h.getUserProviderConfig.mockResolvedValue({ baseUrl: 'https://proxy.example/v1/' });
    expect(await requestedUrl(providerId)).toBe(url);
  });

  it('uses the base URL of the owner in the client of the chat too', async () => {
    h.getUserProviderConfig.mockResolvedValue({ baseUrl: 'https://proxy.example/v1' });
    const connection = await getProviderConnection('openrouter', { catalogClient: true });
    expect(connection!.provider).toBe('openai-compatible');
    await createProvider(connection!).complete(request);
    expect(String((fetchMock.mock.calls as unknown[][])[0]![0])).toBe(
      'https://proxy.example/v1/chat/completions'
    );
  });

  it('uses the catalog when the owner has no settings', async () => {
    expect(await requestedUrl('openai')).toBe('https://api.openai.com/v1/chat/completions');
  });

  it('speaks the protocol the owner chose', async () => {
    h.getUserProviderConfig.mockResolvedValue({
      baseUrl: 'https://proxy.example/v1',
      providerType: 'openai',
    });
    expect(await requestedUrl('anthropic')).toBe('https://proxy.example/v1/chat/completions');
  });

  it('takes a stored copy of the catalog values for no choice', async () => {
    h.getUserProviderConfig.mockResolvedValue({
      baseUrl: 'https://api.groq.com/openai/v1',
      providerType: 'openai-compatible',
    });
    expect((await getProviderEndpoint('groq')).provider).toBe('groq');
  });

  it('refuses rather than falling back to the provider when the settings cannot be read', async () => {
    h.getUserProviderConfig.mockRejectedValue(new Error('db down'));
    await expect(connectProvider('openai')).rejects.toThrow('db down');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  // The model list offers models of all these, so each must have an address.
  it('reaches a provider the owner added', async () => {
    h.getProvider.mockResolvedValue({ apiBaseUrl: 'https://my-llm.example/v1/' });
    expect(await requestedUrl('my-llm')).toBe('https://my-llm.example/v1/chat/completions');
  });

  it('reaches an aggregator that is not in the catalog', async () => {
    expect(await requestedUrl('together')).toBe('https://api.together.xyz/v1/chat/completions');
  });

  it.each(['together', 'openrouter', 'openai'])(
    'uses the address the owner gave %s in the provider list',
    async (providerId) => {
      h.getProvider.mockResolvedValue({ apiBaseUrl: 'https://proxy.example/v1' });
      expect(await requestedUrl(providerId)).toBe('https://proxy.example/v1/chat/completions');
    }
  );

  it('reaches a local provider', async () => {
    h.getLocalProvider.mockReturnValue({ name: 'LM Studio', baseUrl: 'http://localhost:1234' });
    expect(await requestedUrl('local-1')).toBe('http://localhost:1234/v1/chat/completions');
  });

  it('refuses a private address of a provider the owner added', async () => {
    vi.stubEnv('OWNPILOT_ALLOW_LOCAL_LLM_URL', '');
    h.getProvider.mockResolvedValue({ apiBaseUrl: 'http://10.0.0.5/v1' });
    await expect(connectProvider('my-llm')).rejects.toThrow('private address');
  });

  it('does not send the key of an unknown provider to OpenAI', async () => {
    await expect(connectProvider('no-such-provider')).rejects.toThrow('no base URL');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('refuses a private base URL unless it is allowed', async () => {
    h.getUserProviderConfig.mockResolvedValue({ baseUrl: 'http://localhost:4000' });
    h.isPrivateUrlAsync.mockResolvedValue(true);
    expect(await requestedUrl('openai')).toBe('http://localhost:4000/chat/completions');

    vi.stubEnv('OWNPILOT_ALLOW_LOCAL_LLM_URL', '');
    await expect(connectProvider('openai')).rejects.toThrow('OWNPILOT_ALLOW_LOCAL_LLM_URL');
  });

  it('prefers a login over the API key, and is null without either', async () => {
    h.resolveAuthForRequest.mockResolvedValueOnce({ method: 'session_token', value: 'login' });
    expect(await getProviderConnection('openai')).toMatchObject({
      apiKey: 'login',
      resolvedAuth: { value: 'login' },
    });
    h.getProviderApiKey.mockResolvedValue(undefined);
    expect(await getProviderConnection('openai')).toBeNull();
  });

  it('rejects non-http(s) schemes, invalid URLs, and embedded credentials even when local URLs are allowed', async () => {
    for (const baseUrl of [
      'file://example.com/etc/passwd',
      'ftp://example.com/v1',
      'https://user:pass@proxy.example.com/v1',
      'not-a-url',
    ]) {
      h.getUserProviderConfig.mockResolvedValueOnce({ baseUrl });
      await expect(getProviderEndpoint('openai')).rejects.toThrow();
    }
  });
});
