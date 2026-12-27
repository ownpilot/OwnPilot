import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const mockSettingsGet = vi.hoisted(() => vi.fn());
const mockIsUnreadable = vi.hoisted(() => vi.fn(() => false));

vi.mock('../db/repositories/settings/index.js', () => ({
  settingsRepo: {
    get: mockSettingsGet,
    isUnreadable: mockIsUnreadable,
  },
}));

import { loadConfig } from './config.js';

describe('boot/config loadConfig', () => {
  const origApiKeys = process.env.API_KEYS;

  beforeEach(() => {
    mockSettingsGet.mockReturnValue(undefined);
  });

  afterEach(() => {
    if (origApiKeys === undefined) delete process.env.API_KEYS;
    else process.env.API_KEYS = origApiKeys;
  });

  it('treats empty and whitespace-only API_KEYS as undefined instead of [""]', () => {
    process.env.API_KEYS = '';
    expect(loadConfig().auth?.apiKeys).toBeUndefined();

    process.env.API_KEYS = ' , , ';
    expect(loadConfig().auth?.apiKeys).toBeUndefined();
  });

  it('does not take older keys from the environment when those of the database are unreadable', () => {
    process.env.API_KEYS = 'env-key';
    mockIsUnreadable.mockReturnValue(true);
    expect(loadConfig().auth).toMatchObject({ type: 'api-key', apiKeys: undefined });
    mockIsUnreadable.mockReturnValue(false);
  });

  it('starts when the database has a null for the keys', () => {
    mockSettingsGet.mockReturnValue(null);
    process.env.API_KEYS = 'env-key';
    expect(loadConfig().auth?.apiKeys).toEqual(['env-key']);
  });

  it('trims whitespace and filters empty entries from comma-separated API_KEYS', () => {
    process.env.API_KEYS = ' key-1 , , key-2 , ';
    expect(loadConfig().auth?.apiKeys).toEqual(['key-1', 'key-2']);
  });

  it('falls back to env API_KEYS when DB gateway_api_keys is empty', () => {
    mockSettingsGet.mockImplementation((key: string) =>
      key === 'gateway_api_keys' ? ' , ' : undefined
    );
    process.env.API_KEYS = 'env-key';
    expect(loadConfig().auth?.apiKeys).toEqual(['env-key']);
  });

  it.each([
    ['production', '0.0.0.0', 'api-key'],
    ['production', '127.0.0.1', 'none'],
    ['development', '0.0.0.0', 'none'],
  ])('AUTH_TYPE=none in %s on %s means %s', (mode, host, type) => {
    vi.stubEnv('NODE_ENV', mode);
    vi.stubEnv('HOST', host);
    vi.stubEnv('AUTH_TYPE', 'none');
    expect(loadConfig().auth?.type).toBe(type);
    vi.stubEnv('AUTH_TYPE', undefined);
    mockSettingsGet.mockImplementation((key: string) =>
      key === 'gateway_auth_type' ? 'none' : undefined
    );
    expect(loadConfig().auth?.type).toBe(type);
    vi.unstubAllEnvs();
  });

  it.each([
    ['', 'api-key'],
    ['api_key', 'api-key'],
    [' None ', 'api-key'],
    [' JWT ', 'jwt'],
  ])('AUTH_TYPE=%j on the network means %s', (value, type) => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('HOST', '0.0.0.0');
    vi.stubEnv('AUTH_TYPE', value);
    expect(loadConfig().auth?.type).toBe(type);
    vi.unstubAllEnvs();
  });

  it('does not go from a typo in the database to a weaker setting of the environment', () => {
    vi.stubEnv('AUTH_TYPE', 'none');
    mockSettingsGet.mockImplementation((key: string) =>
      key === 'gateway_auth_type' ? 'apikey' : undefined
    );
    expect(loadConfig().auth?.type).toBe('api-key');
    vi.unstubAllEnvs();
  });
});
