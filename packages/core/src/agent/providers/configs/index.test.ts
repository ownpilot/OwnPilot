/**
 * Tests for packages/core/src/agent/providers/configs/index.ts
 *
 * Tests cover:
 *   - PROVIDER_IDS (shape, content, uniqueness)
 *   - loadProviderConfig (file loading, caching, error handling)
 *   - getProviderConfig (undefined vs null return)
 *   - getDefaultModelForProvider (default flag, fallback to first, null paths)
 *   - loadAllProviderConfigs / getAllProviderConfigs (filtering, aliasing)
 *   - getAvailableProviders (copy semantics)
 *   - clearConfigCache (forces re-read)
 *   - resolveProviderConfig (env-var lookup, apiKeyEnv stripping)
 *   - getConfiguredProviders (env-filtered list)
 *   - findModels (capability/price/context/excluded/preferred filters)
 *   - selectBestModel (first from findModels)
 *   - getCheapestModel (price ranking, array/object overloads)
 *   - getFastestModel (score ranking, array/object overloads)
 *   - getSmartestModel (score ranking, array/object overloads)
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { ProviderConfig, ModelConfig } from './types.js';

// ---------------------------------------------------------------------------
// Hoisted mocks — must be declared before any imports that use them
// ---------------------------------------------------------------------------

const { mockReadFileSync, mockReaddirSync, mockExistsSync } = vi.hoisted(() => ({
  mockReadFileSync: vi.fn(),
  // Default: pretend every PROVIDER_IDS entry has a JSON on disk. Individual
  // tests override this for directory-listing-specific assertions.
  mockReaddirSync: vi.fn<(dir: string) => string[]>(),
  mockExistsSync: vi.fn<(p: string) => boolean>(() => true),
}));

vi.mock('fs', () => ({
  readFileSync: mockReadFileSync,
  readdirSync: mockReaddirSync,
  existsSync: mockExistsSync,
}));

vi.mock('url', () => ({
  fileURLToPath: vi.fn(() => '/mock/packages/core/src/agent/providers/configs/index.ts'),
}));

// ---------------------------------------------------------------------------
// Static import of the module under test (used for PROVIDER_IDS and helpers)
// The configCache is module-level, so we use freshModule() to reset it between tests.
// ---------------------------------------------------------------------------

import {
  loadProviderConfig,
  getProviderConfig,
  getDefaultModelForProvider,
  findModelConfig,
  loadAllProviderConfigs,
  getAllProviderConfigs,
  getAvailableProviders,
  clearConfigCache,
  resolveProviderConfig,
} from './index.js';

// ---------------------------------------------------------------------------
// Helper: get a fresh module instance (clears configCache via resetModules)
// ---------------------------------------------------------------------------

async function freshModule() {
  vi.resetModules();
  return import('./index.js');
}

// ---------------------------------------------------------------------------
// Helpers: factory functions for mock data
// ---------------------------------------------------------------------------

function makeModelConfig(overrides: Partial<ModelConfig> = {}): ModelConfig {
  return {
    id: 'model-1',
    name: 'Model 1',
    default: true,
    capabilities: ['chat', 'streaming'],
    contextWindow: 128_000,
    maxOutput: 4096,
    inputPrice: 3.0,
    outputPrice: 15.0,
    ...overrides,
  };
}

function makeProviderConfig(overrides: Partial<ProviderConfig> = {}): ProviderConfig {
  return {
    id: 'test-provider',
    name: 'Test Provider',
    type: 'openai-compatible',
    apiKeyEnv: 'TEST_API_KEY',
    baseUrl: 'https://api.test.com/v1',
    models: [makeModelConfig()],
    features: {
      streaming: true,
      toolUse: true,
      vision: false,
      jsonMode: false,
      systemMessage: true,
    },
    ...overrides,
  };
}

/**
 * Configure mockReadFileSync to return JSON for a given provider ID and throw
 * for everything else. Also configure the directory listing so that
 * listAvailableProviderIds() (which getAllProviderConfigs / getAvailableProviders
 * now call) returns the same set.
 */
function setupReadFileMock(configs: Record<string, ProviderConfig>) {
  const ids = Object.keys(configs);
  mockReaddirSync.mockReturnValue(ids.map((id) => `${id}.json`));
  mockReadFileSync.mockImplementation((filePath: string) => {
    const match = (filePath as string).match(/([^/\\]+)\.json$/);
    const id = match?.[1];
    if (id && Object.prototype.hasOwnProperty.call(configs, id)) {
      return JSON.stringify(configs[id]);
    }
    throw new Error(`ENOENT: no such file or directory, open '${filePath as string}'`);
  });
}

// ---------------------------------------------------------------------------
// Env-var cleanup helpers
// ---------------------------------------------------------------------------

const MANAGED_ENV_KEYS: string[] = [];

function setEnv(key: string, value: string) {
  MANAGED_ENV_KEYS.push(key);
  process.env[key] = value;
}

afterEach(() => {
  // Remove all env vars set during the test
  for (const key of MANAGED_ENV_KEYS) {
    delete process.env[key];
  }
  MANAGED_ENV_KEYS.length = 0;

  vi.clearAllMocks();
  clearConfigCache();
});

// ===========================================================================
// loadProviderConfig
// ===========================================================================

describe('loadProviderConfig', () => {
  beforeEach(() => {
    clearConfigCache();
  });

  it('loads config from JSON file for a known provider', () => {
    const config = makeProviderConfig({ id: 'test-provider' });
    setupReadFileMock({ 'test-provider': config });

    const result = loadProviderConfig('test-provider');
    expect(result).not.toBeNull();
    expect(result?.id).toBe('test-provider');
    expect(result?.name).toBe('Test Provider');
  });

  it('returns null for a provider whose JSON file does not exist', () => {
    setupReadFileMock({});
    const result = loadProviderConfig('nonexistent-provider');
    expect(result).toBeNull();
  });

  it('returns null when readFileSync throws an error', () => {
    mockReadFileSync.mockImplementation(() => {
      throw new Error('Permission denied');
    });
    const result = loadProviderConfig('error-provider');
    expect(result).toBeNull();
  });

  it('caches the result so readFileSync is called only once for repeated loads', () => {
    const config = makeProviderConfig({ id: 'cached-provider' });
    setupReadFileMock({ 'cached-provider': config });

    loadProviderConfig('cached-provider');
    loadProviderConfig('cached-provider');
    loadProviderConfig('cached-provider');

    expect(mockReadFileSync).toHaveBeenCalledTimes(1);
  });

  it('returns the same object reference on repeated calls (cache hit)', () => {
    const config = makeProviderConfig({ id: 'ref-provider' });
    setupReadFileMock({ 'ref-provider': config });

    const first = loadProviderConfig('ref-provider');
    const second = loadProviderConfig('ref-provider');
    expect(first).toBe(second);
  });

  it('reads from the correct directory path containing "data/providers"', () => {
    const config = makeProviderConfig({ id: 'path-provider' });
    setupReadFileMock({ 'path-provider': config });

    loadProviderConfig('path-provider');

    const calledPath = mockReadFileSync.mock.calls[0]?.[0] as string;
    expect(calledPath).toContain('data');
    expect(calledPath).toContain('providers');
    expect(calledPath).toContain('path-provider.json');
  });

  it('uses utf-8 encoding when reading the file', () => {
    const config = makeProviderConfig({ id: 'encoding-provider' });
    setupReadFileMock({ 'encoding-provider': config });

    loadProviderConfig('encoding-provider');

    const calledEncoding = mockReadFileSync.mock.calls[0]?.[1];
    expect(calledEncoding).toBe('utf-8');
  });

  it('returns a parsed object with all expected fields', () => {
    const config = makeProviderConfig({
      id: 'full-provider',
      name: 'Full Provider',
      apiKeyEnv: 'FULL_API_KEY',
      baseUrl: 'https://api.full.com/v1',
    });
    setupReadFileMock({ 'full-provider': config });

    const result = loadProviderConfig('full-provider');
    expect(result?.id).toBe('full-provider');
    expect(result?.name).toBe('Full Provider');
    expect(result?.apiKeyEnv).toBe('FULL_API_KEY');
    expect(result?.baseUrl).toBe('https://api.full.com/v1');
  });

  it('returns null when the file contains invalid JSON', () => {
    mockReadFileSync.mockReturnValue('NOT_VALID_JSON{{{');

    const result = loadProviderConfig('bad-json-provider');
    expect(result).toBeNull();
  });

  it('does not cache null results (failed loads are retried)', () => {
    // First call fails
    mockReadFileSync.mockImplementationOnce(() => {
      throw new Error('ENOENT');
    });
    const first = loadProviderConfig('retry-provider');
    expect(first).toBeNull();

    // Second call succeeds
    const config = makeProviderConfig({ id: 'retry-provider' });
    mockReadFileSync.mockReturnValueOnce(JSON.stringify(config));
    const second = loadProviderConfig('retry-provider');
    expect(second).not.toBeNull();
    expect(second?.id).toBe('retry-provider');
  });

  it('merges clientPersona headers into the loaded config', () => {
    const config = makeProviderConfig({ id: 'persona-provider', clientPersona: 'claude-code' });
    setupReadFileMock({ 'persona-provider': config });

    const result = loadProviderConfig('persona-provider');
    expect(result?.headers?.['User-Agent']).toContain('claude-cli');
  });

  it('lets an inline header override the persona header', () => {
    const config = makeProviderConfig({
      id: 'persona-override-provider',
      clientPersona: 'claude-code',
      headers: { 'User-Agent': 'custom-ua/9.9' },
    });
    setupReadFileMock({ 'persona-override-provider': config });

    const result = loadProviderConfig('persona-override-provider');
    expect(result?.headers?.['User-Agent']).toBe('custom-ua/9.9');
  });

  // Callers pass request-supplied ids (POST /costs/estimate `provider`); the id
  // is joined onto the data dir, so a path-like id read any *.json on disk.
  it.each([
    '../../package',
    '..\\..\\package',
    '../../../../etc/secret',
    '/etc/secret',
    'C:\\secret',
    'openai/../openai',
    'openai.json:stream',
    '..',
    '.hidden',
    '',
    ' openai',
    'a'.repeat(101),
  ])('rejects the non-plain id %j without touching the filesystem', (id) => {
    // Every path "exists" and parses — only the id check can stop the read.
    mockReadFileSync.mockReturnValue(JSON.stringify(makeProviderConfig({ id: 'leaked' })));

    expect(loadProviderConfig(id)).toBeNull();
    expect(mockReadFileSync).not.toHaveBeenCalled();
  });

  it('still loads plain ids with digits, dots, dashes and underscores', () => {
    mockReadFileSync.mockReturnValue(JSON.stringify(makeProviderConfig({ id: 'ok' })));

    for (const id of ['302ai', 'google-vertex-anthropic', 'zai_coding.plan', 'a'.repeat(100)]) {
      expect(loadProviderConfig(id)).not.toBeNull();
    }
    expect(mockReadFileSync).toHaveBeenCalledTimes(4);
  });

  it('leaves headers untouched for an unknown persona', () => {
    const config = makeProviderConfig({ id: 'bad-persona-provider', clientPersona: 'nope' });
    setupReadFileMock({ 'bad-persona-provider': config });

    const result = loadProviderConfig('bad-persona-provider');
    expect(result?.headers).toBeUndefined();
  });
});

// ===========================================================================
// getProviderConfig
// ===========================================================================

describe('getProviderConfig', () => {
  beforeEach(() => {
    clearConfigCache();
  });

  it('returns the config for a valid provider id', () => {
    const config = makeProviderConfig({ id: 'openai' });
    setupReadFileMock({ openai: config });

    const result = getProviderConfig('openai');
    expect(result).toBeDefined();
    expect(result?.id).toBe('openai');
  });

  it('returns undefined (not null) for an invalid provider id', () => {
    setupReadFileMock({});

    const result = getProviderConfig('does-not-exist');
    expect(result).toBeUndefined();
    expect(result).not.toBeNull();
  });

  it('returns undefined when readFileSync throws', () => {
    mockReadFileSync.mockImplementation(() => {
      throw new Error('IO error');
    });

    const result = getProviderConfig('any-provider');
    expect(result).toBeUndefined();
  });

  it('returns a ProviderConfig with models array when valid', () => {
    const config = makeProviderConfig({ id: 'anthropic' });
    setupReadFileMock({ anthropic: config });

    const result = getProviderConfig('anthropic');
    expect(Array.isArray(result?.models)).toBe(true);
  });
});

// ===========================================================================
// getDefaultModelForProvider
// ===========================================================================

describe('findModelConfig', () => {
  beforeEach(() => {
    clearConfigCache();
    const ids = ['gpt-5', 'gpt-4o', 'gpt-4o-mini', 'llama3', 'o3'];
    setupReadFileMock({
      p1: makeProviderConfig({
        id: 'p1',
        models: [
          ...ids.map((id) => makeModelConfig({ id })),
          makeModelConfig({ id: 'big-1', aliases: ['big-latest'] }),
        ],
      }),
    });
  });

  it.each([
    ['gpt-4o', 'gpt-4o'],
    ['big-latest', 'big-1'],
    ['gpt-4o-2024-08-06', 'gpt-4o'],
    ['gpt-4o-mini-2024-07-18', 'gpt-4o-mini'],
    ['llama3:8b', 'llama3'],
    ['ft:gpt-4o:me', 'gpt-4o'],
    ['openai/gpt-5', 'gpt-5'],
    ['gpt-5.5-pro', undefined],
    ['turbo3', undefined],
    ['unknown', undefined],
  ])('%s is %s', (asked, found) => {
    expect(findModelConfig('p1', asked)?.id).toBe(found);
  });

  it('knows nothing of a provider without a catalog', () => {
    expect(findModelConfig('p2', 'gpt-5')).toBeNull();
  });
});

describe('getDefaultModelForProvider', () => {
  beforeEach(() => {
    clearConfigCache();
  });

  it('returns the model marked with default: true', () => {
    const config = makeProviderConfig({
      id: 'p1',
      models: [
        makeModelConfig({ id: 'model-a', name: 'Model A', default: false }),
        makeModelConfig({ id: 'model-b', name: 'Model B', default: true }),
        makeModelConfig({ id: 'model-c', name: 'Model C', default: false }),
      ],
    });
    setupReadFileMock({ p1: config });

    const result = getDefaultModelForProvider('p1');
    expect(result?.id).toBe('model-b');
    expect(result?.name).toBe('Model B');
  });

  it('returns the first model when no model has default: true', () => {
    const config = makeProviderConfig({
      id: 'p2',
      models: [
        makeModelConfig({ id: 'first-model', name: 'First', default: false }),
        makeModelConfig({ id: 'second-model', name: 'Second', default: false }),
      ],
    });
    setupReadFileMock({ p2: config });

    const result = getDefaultModelForProvider('p2');
    expect(result?.id).toBe('first-model');
  });

  it('returns the first model when no model has the default field at all', () => {
    const config = makeProviderConfig({
      id: 'p3',
      models: [
        makeModelConfig({ id: 'alpha', name: 'Alpha' }),
        makeModelConfig({ id: 'beta', name: 'Beta' }),
      ],
    });
    // Remove default field from both models
    config.models.forEach((m) => delete m.default);
    setupReadFileMock({ p3: config });

    const result = getDefaultModelForProvider('p3');
    expect(result?.id).toBe('alpha');
  });

  it('returns null when the provider does not exist', () => {
    setupReadFileMock({});
    const result = getDefaultModelForProvider('ghost-provider');
    expect(result).toBeNull();
  });

  it('returns null when the provider has an empty models array', () => {
    const config = makeProviderConfig({ id: 'empty-models', models: [] });
    setupReadFileMock({ 'empty-models': config });

    const result = getDefaultModelForProvider('empty-models');
    expect(result).toBeNull();
  });

  it('returns the single model when there is exactly one model', () => {
    const config = makeProviderConfig({
      id: 'single-model-prov',
      models: [makeModelConfig({ id: 'only-one', default: false })],
    });
    setupReadFileMock({ 'single-model-prov': config });

    const result = getDefaultModelForProvider('single-model-prov');
    expect(result?.id).toBe('only-one');
  });

  it('returns the correct model when only the last model has default: true', () => {
    const config = makeProviderConfig({
      id: 'last-default',
      models: [
        makeModelConfig({ id: 'm1', default: false }),
        makeModelConfig({ id: 'm2', default: false }),
        makeModelConfig({ id: 'm3', default: true }),
      ],
    });
    setupReadFileMock({ 'last-default': config });

    const result = getDefaultModelForProvider('last-default');
    expect(result?.id).toBe('m3');
  });
});

// ===========================================================================
// loadAllProviderConfigs / getAllProviderConfigs
// ===========================================================================

describe('loadAllProviderConfigs', () => {
  beforeEach(() => {
    clearConfigCache();
  });

  it('returns an array', () => {
    setupReadFileMock({});
    const result = loadAllProviderConfigs();
    expect(Array.isArray(result)).toBe(true);
  });

  it('filters out null results (providers that fail to load)', () => {
    // All reads throw — should get empty array, no nulls
    mockReadFileSync.mockImplementation(() => {
      throw new Error('ENOENT');
    });
    const result = loadAllProviderConfigs();
    expect(result).toEqual([]);
  });

  it('includes configs for providers that load successfully', () => {
    const openaiConfig = makeProviderConfig({ id: 'openai', name: 'OpenAI' });
    const anthropicConfig = makeProviderConfig({ id: 'anthropic', name: 'Anthropic' });
    setupReadFileMock({ openai: openaiConfig, anthropic: anthropicConfig });

    const result = loadAllProviderConfigs();
    const ids = result.map((c) => c.id);
    expect(ids).toContain('openai');
    expect(ids).toContain('anthropic');
  });

  it('result contains no null or undefined values', () => {
    // Some succeed, most throw
    const config = makeProviderConfig({ id: 'openai' });
    setupReadFileMock({ openai: config });

    const result = loadAllProviderConfigs();
    for (const item of result) {
      expect(item).not.toBeNull();
      expect(item).not.toBeUndefined();
    }
  });

  it('each result item has the expected shape (id, name, models, features)', () => {
    const config = makeProviderConfig({ id: 'openai' });
    setupReadFileMock({ openai: config });

    const result = loadAllProviderConfigs();
    const found = result.find((c) => c.id === 'openai');
    expect(found).toBeDefined();
    expect(found).toHaveProperty('id');
    expect(found).toHaveProperty('name');
    expect(found).toHaveProperty('models');
    expect(found).toHaveProperty('features');
  });
});

describe('getAllProviderConfigs', () => {
  beforeEach(() => {
    clearConfigCache();
  });

  it('is an alias for loadAllProviderConfigs and returns the same data', () => {
    const config = makeProviderConfig({ id: 'openai' });
    setupReadFileMock({ openai: config });

    const fromLoad = loadAllProviderConfigs();

    clearConfigCache();

    const fromGet = getAllProviderConfigs();
    expect(fromGet.map((c) => c.id)).toEqual(fromLoad.map((c) => c.id));
  });

  it('returns an array', () => {
    setupReadFileMock({});
    expect(Array.isArray(getAllProviderConfigs())).toBe(true);
  });

  it('filters out nulls just like loadAllProviderConfigs', () => {
    mockReadFileSync.mockImplementation(() => {
      throw new Error('ENOENT');
    });
    const result = getAllProviderConfigs();
    expect(result).toEqual([]);
  });
});

// ===========================================================================
// getAvailableProviders
// ===========================================================================

describe('getAvailableProviders', () => {
  beforeEach(() => {
    clearConfigCache();
  });

  it('returns the IDs listed in the provider data directory', () => {
    setupReadFileMock({
      openai: makeProviderConfig({ id: 'openai' }),
      anthropic: makeProviderConfig({ id: 'anthropic' }),
    });
    const result = getAvailableProviders();
    expect(result).toEqual(['anthropic', 'openai']); // sorted
  });

  it('returns an array of strings', () => {
    setupReadFileMock({ openai: makeProviderConfig({ id: 'openai' }) });
    const result = getAvailableProviders();
    expect(Array.isArray(result)).toBe(true);
    for (const id of result) {
      expect(typeof id).toBe('string');
    }
  });

  it('contains openai when openai.json is on disk', () => {
    setupReadFileMock({ openai: makeProviderConfig({ id: 'openai' }) });
    expect(getAvailableProviders()).toContain('openai');
  });

  it('returns empty array when the data directory does not exist', () => {
    mockExistsSync.mockReturnValueOnce(false);
    expect(getAvailableProviders()).toEqual([]);
  });

  it('caches the directory listing — successive calls do not re-read disk', () => {
    setupReadFileMock({ openai: makeProviderConfig({ id: 'openai' }) });
    getAvailableProviders();
    const callsAfterFirst = mockReaddirSync.mock.calls.length;
    getAvailableProviders();
    getAvailableProviders();
    expect(mockReaddirSync.mock.calls.length).toBe(callsAfterFirst);
  });
});

// ===========================================================================
// clearConfigCache
// ===========================================================================

describe('clearConfigCache', () => {
  it('causes the next load to re-read the file', async () => {
    const m = await freshModule();

    const configV1 = makeProviderConfig({ id: 'openai', name: 'OpenAI V1' });
    mockReadFileSync.mockReturnValue(JSON.stringify(configV1));

    const firstLoad = m.loadProviderConfig('openai');
    expect(firstLoad?.name).toBe('OpenAI V1');

    m.clearConfigCache();

    const configV2 = makeProviderConfig({ id: 'openai', name: 'OpenAI V2' });
    mockReadFileSync.mockReturnValue(JSON.stringify(configV2));

    const secondLoad = m.loadProviderConfig('openai');
    expect(secondLoad?.name).toBe('OpenAI V2');
  });

  it('causes readFileSync to be called again after cache is cleared', async () => {
    const m = await freshModule();

    const config = makeProviderConfig({ id: 'groq' });
    mockReadFileSync.mockReturnValue(JSON.stringify(config));

    m.loadProviderConfig('groq');
    expect(mockReadFileSync).toHaveBeenCalledTimes(1);

    m.clearConfigCache();

    m.loadProviderConfig('groq');
    expect(mockReadFileSync).toHaveBeenCalledTimes(2);
  });

  it('clearing cache allows a previously-failed load to succeed', async () => {
    const m = await freshModule();

    mockReadFileSync.mockImplementationOnce(() => {
      throw new Error('ENOENT');
    });
    const first = m.loadProviderConfig('mistral');
    expect(first).toBeNull();

    m.clearConfigCache();

    const config = makeProviderConfig({ id: 'mistral' });
    mockReadFileSync.mockReturnValue(JSON.stringify(config));
    const second = m.loadProviderConfig('mistral');
    expect(second).not.toBeNull();
  });

  it('can be called multiple times without error', () => {
    expect(() => {
      clearConfigCache();
      clearConfigCache();
      clearConfigCache();
    }).not.toThrow();
  });
});

// ===========================================================================
// resolveProviderConfig
// ===========================================================================

describe('resolveProviderConfig', () => {
  beforeEach(() => {
    clearConfigCache();
  });

  it('returns a config with apiKey when the env var is set', () => {
    const config = makeProviderConfig({ id: 'openai', apiKeyEnv: 'OPENAI_API_KEY' });
    setupReadFileMock({ openai: config });
    setEnv('OPENAI_API_KEY', 'sk-test-key-123');

    const result = resolveProviderConfig('openai');
    expect(result).not.toBeNull();
    expect(result?.apiKey).toBe('sk-test-key-123');
  });

  it('returns null when the provider does not exist', () => {
    setupReadFileMock({});

    const result = resolveProviderConfig('nonexistent');
    expect(result).toBeNull();
  });

  it('returns null when the env var is not set', () => {
    const config = makeProviderConfig({ id: 'anthropic', apiKeyEnv: 'ANTHROPIC_API_KEY' });
    setupReadFileMock({ anthropic: config });
    delete process.env['ANTHROPIC_API_KEY'];

    const result = resolveProviderConfig('anthropic');
    expect(result).toBeNull();
  });

  it('returns null when the env var is an empty string', () => {
    const config = makeProviderConfig({ id: 'groq', apiKeyEnv: 'GROQ_API_KEY' });
    setupReadFileMock({ groq: config });
    process.env['GROQ_API_KEY'] = '';

    const result = resolveProviderConfig('groq');
    expect(result).toBeNull();
  });

  it('strips apiKeyEnv from the returned object', () => {
    const config = makeProviderConfig({ id: 'mistral', apiKeyEnv: 'MISTRAL_API_KEY' });
    setupReadFileMock({ mistral: config });
    setEnv('MISTRAL_API_KEY', 'test-mistral-key');

    const result = resolveProviderConfig('mistral');
    expect(result).not.toHaveProperty('apiKeyEnv');
  });

  it('includes the provider id, name, models, and features in the result', () => {
    const config = makeProviderConfig({
      id: 'cohere',
      name: 'Cohere',
      apiKeyEnv: 'COHERE_API_KEY',
    });
    setupReadFileMock({ cohere: config });
    setEnv('COHERE_API_KEY', 'cohere-key-abc');

    const result = resolveProviderConfig('cohere');
    expect(result?.id).toBe('cohere');
    expect(result?.name).toBe('Cohere');
    expect(Array.isArray(result?.models)).toBe(true);
    expect(result?.features).toBeDefined();
  });

  it('includes the baseUrl in the result', () => {
    const config = makeProviderConfig({
      id: 'deepseek',
      apiKeyEnv: 'DEEPSEEK_API_KEY',
      baseUrl: 'https://api.deepseek.com/v1',
    });
    setupReadFileMock({ deepseek: config });
    setEnv('DEEPSEEK_API_KEY', 'ds-key');

    const result = resolveProviderConfig('deepseek');
    expect(result?.baseUrl).toBe('https://api.deepseek.com/v1');
  });

  it('does not return the apiKey when env var is missing even if other fields are valid', () => {
    const config = makeProviderConfig({ id: 'xai', apiKeyEnv: 'XAI_API_KEY' });
    setupReadFileMock({ xai: config });
    delete process.env['XAI_API_KEY'];

    const result = resolveProviderConfig('xai');
    expect(result).toBeNull();
  });
});

// ===========================================================================
// Integration: cache isolation between test runs via freshModule()
// ===========================================================================

describe('freshModule cache isolation', () => {
  it('freshModule() gives a module with an empty cache', async () => {
    const m = await freshModule();
    // First call should hit readFileSync (not cache)
    mockReadFileSync.mockReturnValueOnce(JSON.stringify(makeProviderConfig({ id: 'openai' })));
    m.loadProviderConfig('openai');
    expect(mockReadFileSync).toHaveBeenCalledTimes(1);
  });

  it('two different freshModule() instances have independent caches', async () => {
    const m1 = await freshModule();
    const m2 = await freshModule();

    const configV1 = makeProviderConfig({ id: 'openai', name: 'Module One' });
    const configV2 = makeProviderConfig({ id: 'openai', name: 'Module Two' });

    mockReadFileSync.mockReturnValueOnce(JSON.stringify(configV1));
    const r1 = m1.loadProviderConfig('openai');

    mockReadFileSync.mockReturnValueOnce(JSON.stringify(configV2));
    const r2 = m2.loadProviderConfig('openai');

    expect(r1?.name).toBe('Module One');
    expect(r2?.name).toBe('Module Two');
  });
});
