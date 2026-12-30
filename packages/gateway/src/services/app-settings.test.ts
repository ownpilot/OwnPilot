/**
 * Tests for the auth-resolution helpers in {@link app-settings}.
 *
 * Pinning behaviour:
 *  - `getResolvedAuth` prefers the new `provider_auth:<id>` blob when present.
 *  - Falls back to the legacy `api_key:<id>` string wrapped as
 *    `{ method: 'api_key', value }`.
 *  - Returns `undefined` when nothing is stored — call sites use that as a
 *    signal that no credential is configured.
 *  - Refuses malformed blobs (bad JSON, missing/empty `value`) and falls
 *    through to the legacy api_key path.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ResolvedAuth } from '@ownpilot/core/agent';

const mockGet = vi.fn();
const mockSet = vi.fn();
const mockHas = vi.fn();
const mockDelete = vi.fn();
const mockGetByPrefix = vi.fn();

const mockListProviderSettings = vi.hoisted(() => vi.fn(async (): Promise<unknown[]> => []));
vi.mock('../db/repositories/index.js', () => ({
  settingsRepo: {
    get: (...args: unknown[]) => mockGet(...args),
    set: (...args: unknown[]) => mockSet(...args),
    has: (...args: unknown[]) => mockHas(...args),
    delete: (...args: unknown[]) => mockDelete(...args),
    getByPrefix: (...args: unknown[]) => mockGetByPrefix(...args),
  },
  modelConfigsRepo: {
    listUserProviderConfigs: (...args: unknown[]) => mockListProviderSettings(...args),
  },
  localProvidersRepo: {
    getProvider: vi.fn(),
    getDefault: vi.fn(),
    getProviderSync: vi.fn(),
    listProviders: vi.fn(async () => []),
    listModels: vi.fn(async () => []),
  },
}));

vi.mock('../utils/common.js', () => ({
  sanitizeProviderName: (s: string) => s,
}));

vi.mock('./log.js', () => ({
  getLog: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  }),
}));

import {
  getResolvedAuth,
  setResolvedAuth,
  deleteResolvedAuth,
  getProviderOAuthOverride,
  setProviderOAuthOverride,
  deleteProviderOAuthOverride,
  AUTH_PREFIX,
  API_KEY_PREFIX,
  PROVIDER_OAUTH_CONFIG_PREFIX,
  getEffectiveAllowedDirs,
  getDefaultModel,
  resolveDefaultProviderAndModel,
} from './app-settings.js';
import { localProvidersRepo } from '../db/repositories/index.js';
import { getDefaultModelForProvider } from '@ownpilot/core/agent';

describe('getResolvedAuth', () => {
  beforeEach(() => {
    mockGet.mockReset();
    mockSet.mockReset();
    mockHas.mockReset();
    mockDelete.mockReset();
  });

  it('returns the parsed blob when provider_auth:<id> is present', async () => {
    const stored: ResolvedAuth = {
      method: 'oauth2_device_code',
      value: 'access-xyz',
      refreshToken: 'refresh-xyz',
      expiresAt: 1234567890,
    };
    mockGet.mockImplementation(async (key: string) => {
      if (key === `${AUTH_PREFIX}openai`) return JSON.stringify(stored);
      return undefined;
    });

    const auth = await getResolvedAuth('openai');
    expect(auth).toEqual(stored);
  });

  it('falls back to api_key:<id> when no auth blob is stored', async () => {
    mockGet.mockImplementation(async (key: string) => {
      if (key === `${API_KEY_PREFIX}xai`) return 'sk-xai-legacy';
      return undefined;
    });

    const auth = await getResolvedAuth('xai');
    expect(auth).toEqual({ method: 'api_key', value: 'sk-xai-legacy' });
  });

  it('returns undefined when neither blob nor api_key is stored', async () => {
    mockGet.mockResolvedValue(undefined);

    const auth = await getResolvedAuth('unconfigured-provider');
    expect(auth).toBeUndefined();
  });

  it('falls through to api_key when stored blob is unparseable', async () => {
    mockGet.mockImplementation(async (key: string) => {
      if (key === `${AUTH_PREFIX}deepseek`) return '{not valid json';
      if (key === `${API_KEY_PREFIX}deepseek`) return 'sk-deepseek-real';
      return undefined;
    });

    const auth = await getResolvedAuth('deepseek');
    expect(auth).toEqual({ method: 'api_key', value: 'sk-deepseek-real' });
  });

  it('falls through to api_key when blob is missing the value field', async () => {
    mockGet.mockImplementation(async (key: string) => {
      if (key === `${AUTH_PREFIX}groq`) return JSON.stringify({ method: 'session_token' });
      if (key === `${API_KEY_PREFIX}groq`) return 'sk-groq-real';
      return undefined;
    });

    const auth = await getResolvedAuth('groq');
    expect(auth).toEqual({ method: 'api_key', value: 'sk-groq-real' });
  });

  it('falls through when blob value is an empty string (treated as malformed)', async () => {
    mockGet.mockImplementation(async (key: string) => {
      if (key === `${AUTH_PREFIX}mistral`) {
        return JSON.stringify({ method: 'session_token', value: '' });
      }
      if (key === `${API_KEY_PREFIX}mistral`) return 'sk-mistral-real';
      return undefined;
    });

    const auth = await getResolvedAuth('mistral');
    expect(auth).toEqual({ method: 'api_key', value: 'sk-mistral-real' });
  });
});

describe('setResolvedAuth', () => {
  beforeEach(() => {
    mockSet.mockReset();
  });

  it('writes the JSON-encoded blob under provider_auth:<id>', async () => {
    const auth: ResolvedAuth = {
      method: 'oauth2_pkce',
      value: 'pkce-access',
      refreshToken: 'pkce-refresh',
      expiresAt: 9999999999,
      scopes: ['profile', 'completion'],
    };

    await setResolvedAuth('codex', auth);

    expect(mockSet).toHaveBeenCalledWith(`${AUTH_PREFIX}codex`, JSON.stringify(auth));
  });
});

describe('deleteResolvedAuth', () => {
  beforeEach(() => {
    mockDelete.mockReset();
  });

  it('deletes only the provider_auth:<id> key (legacy api_key is preserved)', async () => {
    await deleteResolvedAuth('xai');

    expect(mockDelete).toHaveBeenCalledTimes(1);
    expect(mockDelete).toHaveBeenCalledWith(`${AUTH_PREFIX}xai`);
  });
});

describe('getProviderOAuthOverride', () => {
  beforeEach(() => mockGet.mockReset());

  it('returns the parsed override when stored', async () => {
    mockGet.mockImplementation(async (key: string) => {
      if (key === `${PROVIDER_OAUTH_CONFIG_PREFIX}github`) {
        return JSON.stringify({ clientId: 'my-app', scopes: ['models'] });
      }
      return undefined;
    });
    await expect(getProviderOAuthOverride('github')).resolves.toEqual({
      clientId: 'my-app',
      scopes: ['models'],
    });
  });

  it('returns undefined when nothing is stored', async () => {
    mockGet.mockResolvedValue(undefined);
    await expect(getProviderOAuthOverride('unknown')).resolves.toBeUndefined();
  });

  it('returns undefined when stored blob is unparseable (and logs)', async () => {
    mockGet.mockResolvedValue('{not json');
    await expect(getProviderOAuthOverride('github')).resolves.toBeUndefined();
  });
});

describe('setProviderOAuthOverride', () => {
  beforeEach(() => mockSet.mockReset());

  it('writes the JSON-encoded blob under provider_oauth_config:<id>', async () => {
    await setProviderOAuthOverride('github', {
      deviceCodeUrl: 'https://github.com/login/device/code',
      tokenUrl: 'https://github.com/login/oauth/access_token',
      clientId: 'my-app',
      scopes: ['models'],
    });
    expect(mockSet).toHaveBeenCalledWith(
      `${PROVIDER_OAUTH_CONFIG_PREFIX}github`,
      expect.stringContaining('my-app')
    );
  });
});

describe('deleteProviderOAuthOverride', () => {
  beforeEach(() => mockDelete.mockReset());

  it('deletes only the override key', async () => {
    await deleteProviderOAuthOverride('github');
    expect(mockDelete).toHaveBeenCalledTimes(1);
    expect(mockDelete).toHaveBeenCalledWith(`${PROVIDER_OAUTH_CONFIG_PREFIX}github`);
  });
});

describe('getEffectiveAllowedDirs (CODING-AGENT-CWD)', () => {
  const prevWorkspace = process.env.WORKSPACE_DIR;
  const prevAnyDir = process.env.OWNPILOT_CODING_AGENT_ANY_DIR;

  beforeEach(() => {
    mockGet.mockReset();
    delete process.env.WORKSPACE_DIR;
    delete process.env.OWNPILOT_CODING_AGENT_ANY_DIR;
  });

  afterEach(() => {
    if (prevWorkspace === undefined) delete process.env.WORKSPACE_DIR;
    else process.env.WORKSPACE_DIR = prevWorkspace;
    if (prevAnyDir === undefined) delete process.env.OWNPILOT_CODING_AGENT_ANY_DIR;
    else process.env.OWNPILOT_CODING_AGENT_ANY_DIR = prevAnyDir;
  });

  it('returns the configured directories when the operator has set them', async () => {
    mockGet.mockResolvedValue(JSON.stringify(['/srv/projects', '/work']));
    expect(await getEffectiveAllowedDirs()).toEqual(['/srv/projects', '/work']);
  });

  it('default-denies to the workspace root when no dirs are configured', async () => {
    mockGet.mockResolvedValue(undefined);
    process.env.WORKSPACE_DIR = '/data/workspace';
    expect(await getEffectiveAllowedDirs()).toEqual(['/data/workspace']);
  });

  it('falls back to process.cwd() when WORKSPACE_DIR is unset', async () => {
    mockGet.mockResolvedValue(undefined);
    expect(await getEffectiveAllowedDirs()).toEqual([process.cwd()]);
  });

  it('returns [] (unrestricted) only when OWNPILOT_CODING_AGENT_ANY_DIR=true', async () => {
    mockGet.mockResolvedValue(undefined);
    process.env.OWNPILOT_CODING_AGENT_ANY_DIR = 'true';
    expect(await getEffectiveAllowedDirs()).toEqual([]);
  });

  it('configured dirs take precedence over the any-dir opt-in', async () => {
    mockGet.mockResolvedValue(JSON.stringify(['/work']));
    process.env.OWNPILOT_CODING_AGENT_ANY_DIR = 'true';
    expect(await getEffectiveAllowedDirs()).toEqual(['/work']);
  });
});

describe('getDefaultModel (provider-aware)', () => {
  // The saved global model belongs to the saved global provider; another
  // provider must never be handed it (e.g. anthropic + gpt-4o).
  let store: Map<string, string>;

  beforeEach(() => {
    vi.clearAllMocks();
    store = new Map([
      ['default_ai_provider', 'openai'],
      ['default_ai_model', 'gpt-4o'],
    ]);
    mockGet.mockImplementation(async (key: string) => store.get(key) ?? null);
    mockGetByPrefix.mockResolvedValue([
      { key: `${API_KEY_PREFIX}openai`, value: 'k1' },
      { key: `${API_KEY_PREFIX}anthropic`, value: 'k2' },
    ]);
    vi.mocked(localProvidersRepo.getProvider).mockResolvedValue(null);
    vi.mocked(localProvidersRepo.getDefault).mockResolvedValue(null);
  });

  const anthropicDefault = getDefaultModelForProvider('anthropic')?.id;

  it('never returns the saved global model for a different provider', async () => {
    expect(anthropicDefault).toBeTruthy();
    expect(await getDefaultModel('anthropic')).toBe(anthropicDefault);
    expect(await resolveDefaultProviderAndModel('anthropic', 'default')).toEqual({
      provider: 'anthropic',
      model: anthropicDefault,
    });
  });

  it('returns the saved model for its own provider and when no provider is given', async () => {
    expect(await getDefaultModel('openai')).toBe('gpt-4o');
    expect(await getDefaultModel()).toBe('gpt-4o');
  });

  it('keeps the saved model as fallback for a provider without a catalog entry', async () => {
    expect(await getDefaultModel('custom-local-provider-xyz')).toBe('gpt-4o');
  });

  it('takes the first enabled model that was found on a local provider', async () => {
    vi.mocked(localProvidersRepo.listModels).mockResolvedValueOnce([
      { modelId: 'embedder', isEnabled: false },
      { modelId: 'llama3.2:latest', isEnabled: true },
    ] as never);
    expect(await getDefaultModel('my-ollama')).toBe('llama3.2:latest');
    expect(localProvidersRepo.listModels).toHaveBeenCalledWith(undefined, 'my-ollama');
  });

  it('does not lend a disabled saved local provider model to the fallback provider', async () => {
    store.set('default_ai_provider', 'ollama');
    store.set('default_ai_model', 'llama3.2:latest');
    vi.mocked(localProvidersRepo.getProvider).mockImplementation(async (id: string) =>
      id === 'ollama' ? ({ id: 'ollama', isEnabled: false } as never) : null
    );

    const resolved = await resolveDefaultProviderAndModel('default', 'default');
    expect(resolved).toEqual({
      provider: 'openai',
      model: getDefaultModelForProvider('openai')?.id,
    });
    expect(await getDefaultModel('ollama')).toBe('llama3.2:latest');
  });
});

describe('getDefaultProvider without a saved choice', () => {
  it('takes the first provider with a key that is not turned off', async () => {
    mockGet.mockReset().mockResolvedValue(null);
    mockGetByPrefix
      .mockReset()
      .mockResolvedValue([{ key: 'api_key:openai' }, { key: 'api_key:groq' }]);
    mockListProviderSettings.mockResolvedValueOnce([{ providerId: 'openai', isEnabled: false }]);

    const { getDefaultProvider } = await import('./app-settings.js');
    expect(await getDefaultProvider()).toBe('groq');
  });

  it('takes a local provider when there is nothing else, also without a mark as default', async () => {
    mockGet.mockReset().mockResolvedValue(null);
    mockGetByPrefix.mockReset().mockResolvedValue([]);
    vi.mocked(localProvidersRepo.getDefault).mockResolvedValue(null);
    vi.mocked(localProvidersRepo.listProviders).mockResolvedValueOnce([
      { id: 'off', isEnabled: false },
      { id: 'my-ollama', isEnabled: true },
    ] as never);

    const { getDefaultProvider } = await import('./app-settings.js');
    expect(await getDefaultProvider()).toBe('my-ollama');
  });
});
