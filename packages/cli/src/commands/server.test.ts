import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const startGateway = vi.hoisted(() => vi.fn(async () => {}));
const settings = vi.hoisted(() => new Map<string, unknown>());
const unreadable = vi.hoisted(() => new Set<string>());

vi.mock('@ownpilot/gateway/boot', () => ({ startGateway }));
vi.mock('@ownpilot/gateway/db', () => ({
  settingsRepo: {
    get: vi.fn(async (key: string) => settings.get(key) ?? null),
    isUnreadable: (key: string) => unreadable.has(key),
  },
}));

import { startServer } from './server.js';

describe('startServer', () => {
  beforeEach(() => {
    settings.clear();
    unreadable.clear();
    startGateway.mockClear();
    for (const name of ['API_KEYS', 'JWT_SECRET', 'AUTH_TYPE', 'HOST', 'NODE_ENV'])
      vi.stubEnv(name, undefined);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('starts the whole gateway, reachable from this computer only without authentication', async () => {
    await startServer({ port: '3000' });

    expect(startGateway).toHaveBeenCalledExactlyOnceWith({
      port: 3000,
      host: '127.0.0.1',
      auth: { type: 'none' },
    });
  });

  it('listens on every interface once authentication is configured', async () => {
    settings.set('gateway_api_keys', 'key1,key2');
    await startServer({ port: '3000' });

    expect(startGateway).toHaveBeenCalledWith({
      port: 3000,
      host: '0.0.0.0',
      auth: { type: 'api-key', apiKeys: ['key1', 'key2'] },
    });
  });

  it.each(['gateway_api_keys', 'gateway_jwt_secret'])(
    'stays closed when %s cannot be decrypted, also with an older key in the environment',
    async (key) => {
      unreadable.add(key);
      vi.stubEnv('API_KEYS', 'old');
      vi.stubEnv('JWT_SECRET', 'old');
      await startServer({ port: '3000' });
      expect(startGateway).toHaveBeenCalledWith(
        expect.objectContaining({ auth: { type: 'api-key', apiKeys: undefined } })
      );
    }
  );

  it('uses the host that was asked for', async () => {
    await startServer({ port: '3000', host: '0.0.0.0' });
    vi.stubEnv('HOST', '192.168.1.5');
    await startServer({ port: '3000' });
    vi.stubEnv('HOST', ' ');
    await startServer({ port: '3000', host: '' });

    expect(startGateway.mock.calls.map(([config]) => config.host)).toEqual([
      '0.0.0.0',
      '192.168.1.5',
      '127.0.0.1', // an empty host would open every interface
    ]);
  });

  it.each([
    [
      'a JWT secret in the database',
      { gateway_jwt_secret: 's' },
      {},
      { type: 'jwt', jwtSecret: 's' },
    ],
    [
      'API keys in the environment',
      {},
      { API_KEYS: 'a,b' },
      { type: 'api-key', apiKeys: ['a', 'b'] },
    ],
    ['a JWT secret in the environment', {}, { JWT_SECRET: 's' }, { type: 'jwt', jwtSecret: 's' }],
    [
      'a chosen type over the order of the keys',
      { gateway_auth_type: 'jwt', gateway_api_keys: 'a', gateway_jwt_secret: 's' },
      {},
      { type: 'jwt', jwtSecret: 's' },
    ],
    [
      'a chosen type without its key, which stays closed',
      { gateway_auth_type: 'api-key' },
      {},
      { type: 'api-key', apiKeys: undefined },
    ],
    [
      'AUTH_TYPE, which stays closed without its key',
      {},
      { AUTH_TYPE: 'api-key' },
      { type: 'api-key', apiKeys: undefined },
    ],
    [
      'the keys although AUTH_TYPE says none',
      { gateway_api_keys: 'a' },
      { AUTH_TYPE: 'none' },
      { type: 'api-key', apiKeys: ['a'] },
    ],
  ])('takes authentication from %s', async (_name, stored, env, auth) => {
    for (const [key, value] of Object.entries(stored)) settings.set(key, value);
    for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
    await startServer({ port: '3000' });
    expect(startGateway).toHaveBeenCalledWith(expect.objectContaining({ auth }));
  });

  it('turns authentication and rate limiting off on request', async () => {
    settings.set('gateway_api_keys', 'key1');
    await startServer({ port: '3000', auth: false, rateLimit: false });

    expect(startGateway).toHaveBeenCalledWith({
      port: 3000,
      host: '127.0.0.1',
      auth: { type: 'none' },
      rateLimit: undefined,
    });
  });

  it('refuses to open an unprotected production gateway to the network', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.spyOn(process, 'exit').mockImplementation(() => {
      throw new Error('exit');
    });
    await expect(startServer({ port: '3000', host: '0.0.0.0', auth: false })).rejects.toThrow(
      'exit'
    );
    expect(startGateway).not.toHaveBeenCalled();
  });

  it.each(['abc', '0', '70000', '80x'])('refuses the port %s', async (port) => {
    vi.spyOn(process, 'exit').mockImplementation(() => {
      throw new Error('exit');
    });
    await expect(startServer({ port })).rejects.toThrow('exit');
    expect(startGateway).not.toHaveBeenCalled();
  });
});
