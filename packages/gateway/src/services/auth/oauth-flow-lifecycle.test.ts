/** Real routes, orchestration, app-settings and core OAuth HTTP serialization.
 * Only the session, provider transport and settings repository are fixtures.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MiddlewareHandler } from 'hono';
import { providerAuthRoutes } from '../../routes/auth.js';
import { _clearPendingDeviceFlowsForTest, resolveAuthForRequest } from './oauth-flow.js';
import { AUTH_PREFIX, PROVIDER_OAUTH_CONFIG_PREFIX } from '../app-settings.js';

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

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

// The route's public provider normalizer produces uppercase storage IDs.
const provider = 'OWNPILOT_REVIEW';
const authKey = `${AUTH_PREFIX}${provider}`;
const deviceUrl = 'https://oauth.example.test/device';
const tokenUrl = 'https://oauth.example.test/token';
const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
const deviceBody = {
  device_code: 'private-device-code',
  user_code: 'VISIBLE-CODE',
  verification_uri: 'https://oauth.example.test/verify',
  expires_in: 300,
  interval: 5,
};
const transport = vi.fn<typeof fetch>();
const post = (path: string) =>
  providerAuthRoutes.request(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ provider }),
  });
const checkpoint = () => new Promise<void>((resolve) => setImmediate(resolve));

beforeEach(() => {
  _clearPendingDeviceFlowsForTest();
  db.values.clear();
  db.values.set(
    `${PROVIDER_OAUTH_CONFIG_PREFIX}${provider}`,
    JSON.stringify({
      deviceCodeUrl: deviceUrl,
      tokenUrl,
      clientId: 'review-client',
      scopes: ['profile'],
    })
  );
  db.get.mockReset().mockImplementation(async (key: string) => db.values.get(key));
  db.set.mockReset().mockImplementation(async (key: string, value: string) => {
    db.values.set(key, value);
  });
  db.delete.mockReset().mockImplementation(async (key: string) => {
    db.values.delete(key);
  });
  transport.mockReset().mockImplementation(async (input) => {
    if (input === deviceUrl) return json(deviceBody);
    if (input === tokenUrl)
      return json({
        access_token: 'private-token',
        refresh_token: 'private-refresh',
        expires_in: 3600,
      });
    throw new Error(`Unexpected fixture endpoint: ${String(input)}`);
  });
  vi.stubGlobal('fetch', transport);
});

afterEach(() => {
  _clearPendingDeviceFlowsForTest();
  vi.unstubAllGlobals();
});

describe('OAuth lifecycle transport integration', () => {
  it('shares refresh when a synchronous cache read overlaps a pending credential commit', async () => {
    const snapshot = JSON.stringify({
      method: 'oauth2_device_code',
      value: 'expired-token',
      refreshToken: 'single-use',
      expiresAt: 1,
    });
    db.values.set(authKey, snapshot);
    db.get.mockImplementation((key: string) => db.values.get(key));
    const write = deferred<void>();
    const entered = deferred<void>();
    db.set.mockImplementationOnce(async (key: string, value: string) => {
      entered.resolve();
      await write.promise;
      db.values.set(key, value);
    });
    const first = resolveAuthForRequest(provider);
    await entered.promise;
    write.resolve();
    const second = resolveAuthForRequest(provider);
    await Promise.all([first, second]);
    expect(transport).toHaveBeenCalledTimes(1);
    expect((await second)?.value).toBe('private-token');
  });
  it('keeps the normal route envelopes and OAuth form bodies without exposing private tokens', async () => {
    const start = await post('/oauth/device/start');
    expect(start.status).toBe(200);
    const started = await start.json();
    expect(started.data.userCode).toBe('VISIBLE-CODE');
    expect(started.data.deviceCode).toBeUndefined();
    const poll = await post('/oauth/device/poll');
    expect(poll.status).toBe(200);
    const completed = await poll.json();
    expect(completed.success).toBe(true);
    expect(completed.data).toEqual({ provider, status: 'success', method: 'oauth2_device_code' });
    const stored = JSON.parse(db.values.get(authKey)!);
    expect(stored.value).toBe('private-token');
    expect(stored.refreshToken).toBe('private-refresh');
    const [, deviceRequest] = transport.mock.calls[0]!;
    expect(new URLSearchParams(deviceRequest!.body as string).get('client_id')).toBe(
      'review-client'
    );
    const [pollEndpoint, tokenRequest] = transport.mock.calls[1]!;
    expect(pollEndpoint).toBe(tokenUrl);
    const body = new URLSearchParams(tokenRequest!.body as string);
    expect(body.get('device_code')).toBe('private-device-code');
    expect(body.get('grant_type')).toBe('urn:ietf:params:oauth:grant-type:device_code');
    expect((await post('/signout')).status).toBe(200);
    expect(db.values.has(authKey)).toBe(false);
  });

  it('rejects a retired HTTP start instead of registering it after the sign-out route completes', async () => {
    const response = deferred<Response>();
    const entered = deferred<void>();
    transport.mockImplementationOnce(() => {
      entered.resolve();
      return response.promise;
    });
    const start = post('/oauth/device/start');
    await Promise.race([
      entered.promise,
      start.then(async (res) => {
        throw new Error(
          `Start finished before transport gate: ${res.status} ${await res.clone().text()}`
        );
      }),
    ]);
    expect((await post('/signout')).status).toBe(200);
    response.resolve(json(deviceBody));
    const retired = await start;
    expect(retired.status).toBe(400);
    expect((await retired.json()).error.message).toMatch(/cancelled or superseded/);
    expect((await (await post('/oauth/device/poll')).json()).data.status).toBe('error');
    expect(transport).toHaveBeenCalledTimes(1);
    expect(db.values.has(authKey)).toBe(false);
  });

  it('sign-out waits for the accepted settings write and leaves the auth blob deleted', async () => {
    await post('/oauth/device/start');
    const write = deferred<void>();
    const entered = deferred<void>();
    db.set.mockImplementationOnce(async (key: string, value: string) => {
      entered.resolve();
      await write.promise;
      db.values.set(key, value);
    });
    const poll = post('/oauth/device/poll');
    await Promise.race([
      entered.promise,
      poll.then(async (res) => {
        throw new Error(
          `Poll finished before write gate: ${res.status} ${await res.clone().text()}`
        );
      }),
    ]);
    const signOut = post('/signout');
    await checkpoint();
    write.resolve();
    const responses = await Promise.all([poll, signOut]);
    expect(responses.map((r) => r.status)).toEqual([200, 200]);
    expect(db.values.has(authKey)).toBe(false);
  });

  it('does not send a rotating refresh grant twice when an overlapping repository read finishes late', async () => {
    const snapshot = JSON.stringify({
      method: 'oauth2_device_code',
      value: 'expired-token',
      refreshToken: 'single-use',
      expiresAt: 1,
    });
    db.values.set(authKey, snapshot);
    const slowRead = deferred<string>();
    let authReads = 0;
    db.get.mockImplementation(async (key: string) => {
      if (key === authKey && ++authReads === 2) return slowRead.promise;
      return db.values.get(key);
    });
    const response = deferred<Response>();
    const entered = deferred<void>();
    transport.mockImplementationOnce(() => {
      entered.resolve();
      return response.promise;
    });
    const first = resolveAuthForRequest(provider);
    await entered.promise;
    const second = resolveAuthForRequest(provider);
    response.resolve(
      json({ access_token: 'fresh-token', refresh_token: 'rotated', expires_in: 3600 })
    );
    await first;
    slowRead.resolve(snapshot);
    expect((await second)?.value).toBe('fresh-token');
    expect(transport).toHaveBeenCalledTimes(1);
    const body = new URLSearchParams(transport.mock.calls[0]![1]!.body as string);
    expect(body.get('grant_type')).toBe('refresh_token');
    expect(body.get('refresh_token')).toBe('single-use');
    expect(JSON.parse(db.values.get(authKey)!).refreshToken).toBe('rotated');
  });
});
