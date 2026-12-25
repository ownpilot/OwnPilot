/**
 * Tests for the gateway OAuth flow service.
 *
 * Mocks the core OAuth primitives + app-settings, then drives the start /
 * poll / refresh paths to assert the right blobs land in the settings
 * store and that auto-refresh swaps tokens transparently.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { ResolvedAuth } from '@ownpilot/core/agent';

const mockStart = vi.fn();
const mockPoll = vi.fn();
const mockRefresh = vi.fn();
const mockIsExpired = vi.fn();
const mockGetProviderConfig = vi.fn();

const mockGetResolvedAuth = vi.fn();
const mockSetResolvedAuth = vi.fn();
const mockDeleteResolvedAuth = vi.fn();
const mockGetProviderOAuthOverride = vi.fn();

vi.mock('@ownpilot/core/agent', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  startDeviceAuthorization: (...args: unknown[]) => mockStart(...args),
  pollForToken: (...args: unknown[]) => mockPoll(...args),
  refreshAccessToken: (...args: unknown[]) => mockRefresh(...args),
  isAuthExpired: (...args: unknown[]) => mockIsExpired(...args),
  getProviderConfig: (...args: unknown[]) => mockGetProviderConfig(...args),
}));

vi.mock('../app-settings.js', () => ({
  getResolvedAuth: (...args: unknown[]) => mockGetResolvedAuth(...args),
  setResolvedAuth: (...args: unknown[]) => mockSetResolvedAuth(...args),
  deleteResolvedAuth: (...args: unknown[]) => mockDeleteResolvedAuth(...args),
  getProviderOAuthOverride: (...args: unknown[]) => mockGetProviderOAuthOverride(...args),
}));

vi.mock('../log.js', () => ({
  getLog: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  }),
}));

import {
  startDeviceFlow,
  pollPendingDeviceFlow,
  resolveAuthForRequest,
  signOutProvider,
  getProviderOAuthConfig,
  _clearPendingDeviceFlowsForTest,
} from './oauth-flow.js';

const OAUTH_CONFIG = {
  deviceCodeUrl: 'https://example.com/oauth/device',
  tokenUrl: 'https://example.com/oauth/token',
  clientId: 'codex-cli',
  scopes: ['completion', 'profile'],
};

function providerWithOAuth() {
  return {
    auth: {
      default: 'oauth2_device_code',
      supported: ['oauth2_device_code'],
      oauth: OAUTH_CONFIG,
    },
  };
}

beforeEach(() => {
  mockStart.mockReset();
  mockPoll.mockReset();
  mockRefresh.mockReset();
  mockIsExpired.mockReset();
  mockGetProviderConfig.mockReset();
  mockGetResolvedAuth.mockReset();
  mockSetResolvedAuth.mockReset();
  mockDeleteResolvedAuth.mockReset();
  mockGetProviderOAuthOverride.mockReset();
  mockGetProviderOAuthOverride.mockResolvedValue(undefined);
  _clearPendingDeviceFlowsForTest();
});

describe('getProviderOAuthConfig', () => {
  it('returns oauth config when provider supports a device-code method', async () => {
    mockGetProviderConfig.mockReturnValue(providerWithOAuth());
    await expect(getProviderOAuthConfig('codex')).resolves.toEqual(OAUTH_CONFIG);
  });

  it('returns null when provider has no oauth block and no override', async () => {
    mockGetProviderConfig.mockReturnValue({ auth: { default: 'api_key', supported: ['api_key'] } });
    await expect(getProviderOAuthConfig('openai')).resolves.toBeNull();
  });

  it('returns null when provider has oauth block but does not list a device/pkce method', async () => {
    mockGetProviderConfig.mockReturnValue({
      auth: {
        default: 'api_key',
        supported: ['api_key'],
        oauth: OAUTH_CONFIG,
      },
    });
    await expect(getProviderOAuthConfig('something')).resolves.toBeNull();
  });

  it('overlays an override on top of catalog (override fields win)', async () => {
    mockGetProviderConfig.mockReturnValue(providerWithOAuth());
    mockGetProviderOAuthOverride.mockResolvedValue({ clientId: 'my-own-client' });
    const merged = await getProviderOAuthConfig('codex');
    expect(merged).toEqual({
      ...OAUTH_CONFIG,
      clientId: 'my-own-client',
    });
  });

  it('override alone opts a non-catalog provider into OAuth when all three fields are supplied', async () => {
    mockGetProviderConfig.mockReturnValue(undefined); // catalog has no entry at all
    mockGetProviderOAuthOverride.mockResolvedValue({
      deviceCodeUrl: 'https://my-corp/oauth/device',
      tokenUrl: 'https://my-corp/oauth/token',
      clientId: 'my-corp-app',
      scopes: ['llm'],
    });
    const result = await getProviderOAuthConfig('mystery-provider');
    expect(result).toEqual({
      deviceCodeUrl: 'https://my-corp/oauth/device',
      authorizationUrl: undefined,
      tokenUrl: 'https://my-corp/oauth/token',
      clientId: 'my-corp-app',
      scopes: ['llm'],
    });
  });

  it('refuses an override that does not supply the three required endpoint fields if the catalog does not opt in', async () => {
    mockGetProviderConfig.mockReturnValue({ auth: { default: 'api_key', supported: ['api_key'] } });
    mockGetProviderOAuthOverride.mockResolvedValue({ clientId: 'only-clientid' });
    await expect(getProviderOAuthConfig('openai')).resolves.toBeNull();
  });
});

describe('startDeviceFlow', () => {
  it('calls startDeviceAuthorization with the catalog config and registers pending state', async () => {
    mockGetProviderConfig.mockReturnValue(providerWithOAuth());
    mockStart.mockResolvedValue({
      deviceCode: 'dev-1',
      userCode: 'AB12',
      verificationUri: 'https://example.com/dev',
      expiresIn: 300,
      interval: 5,
    });

    const result = await startDeviceFlow('codex');

    expect(mockStart).toHaveBeenCalledWith({
      deviceCodeUrl: OAUTH_CONFIG.deviceCodeUrl,
      clientId: OAUTH_CONFIG.clientId,
      scope: 'completion profile',
    });
    expect(result.userCode).toBe('AB12');
  });

  it('throws when provider config is missing or non-OAuth', async () => {
    mockGetProviderConfig.mockReturnValue(undefined);
    await expect(startDeviceFlow('openai')).rejects.toThrow(/not configured for OAuth/);
  });
});

describe('pollPendingDeviceFlow', () => {
  it('returns error when no pending flow exists for the provider', async () => {
    const result = await pollPendingDeviceFlow('unknown');
    expect(result.status).toBe('error');
  });

  it('returns pending and bumps interval on slow_down', async () => {
    mockGetProviderConfig.mockReturnValue(providerWithOAuth());
    mockStart.mockResolvedValue({
      deviceCode: 'dev-1',
      userCode: 'AB12',
      verificationUri: 'https://example.com/dev',
      expiresIn: 300,
      interval: 5,
    });
    await startDeviceFlow('codex');

    mockPoll.mockResolvedValue({ status: 'pending', error: 'slow_down' });
    const r1 = await pollPendingDeviceFlow('codex');
    expect(r1).toEqual({ status: 'pending', intervalSec: 10 });

    mockPoll.mockResolvedValue({ status: 'pending', error: 'authorization_pending' });
    const r2 = await pollPendingDeviceFlow('codex');
    expect(r2).toEqual({ status: 'pending', intervalSec: 10 });
  });

  it('returns success, persists ResolvedAuth, and clears pending state', async () => {
    mockGetProviderConfig.mockReturnValue(providerWithOAuth());
    mockStart.mockResolvedValue({
      deviceCode: 'dev-1',
      userCode: 'AB12',
      verificationUri: 'https://example.com/dev',
      expiresIn: 300,
      interval: 5,
    });
    await startDeviceFlow('codex');

    mockPoll.mockResolvedValue({
      status: 'success',
      token: {
        accessToken: 'at-1',
        refreshToken: 'rt-1',
        expiresIn: 3600,
        scope: 'completion profile',
      },
    });

    const result = await pollPendingDeviceFlow('codex');

    expect(result.status).toBe('success');
    expect(mockSetResolvedAuth).toHaveBeenCalledWith(
      'codex',
      expect.objectContaining({
        method: 'oauth2_device_code',
        value: 'at-1',
        refreshToken: 'rt-1',
        scopes: ['completion', 'profile'],
      })
    );

    // Pending state cleared — second poll returns error
    mockPoll.mockResolvedValue({ status: 'success', token: { accessToken: 'irrelevant' } });
    const second = await pollPendingDeviceFlow('codex');
    expect(second.status).toBe('error');
  });

  it('returns denied when token endpoint reports access_denied', async () => {
    mockGetProviderConfig.mockReturnValue(providerWithOAuth());
    mockStart.mockResolvedValue({
      deviceCode: 'dev-1',
      userCode: 'AB12',
      verificationUri: 'https://example.com/dev',
      expiresIn: 300,
      interval: 5,
    });
    await startDeviceFlow('codex');

    mockPoll.mockResolvedValue({
      status: 'error',
      error: 'access_denied',
      description: 'user said no',
    });

    const result = await pollPendingDeviceFlow('codex');
    expect(result).toEqual({ status: 'denied', reason: 'user said no' });
  });
});

describe('resolveAuthForRequest', () => {
  it('returns the stored auth unchanged when not an oauth method', async () => {
    mockGetResolvedAuth.mockResolvedValue({ method: 'api_key', value: 'sk-test' });
    const auth = await resolveAuthForRequest('openai');
    expect(auth).toEqual({ method: 'api_key', value: 'sk-test' });
    expect(mockRefresh).not.toHaveBeenCalled();
  });

  it('returns the stored auth when oauth token is not expired', async () => {
    mockGetResolvedAuth.mockResolvedValue({
      method: 'oauth2_device_code',
      value: 'at',
      refreshToken: 'rt',
      expiresAt: Date.now() + 600_000,
    });
    mockIsExpired.mockReturnValue(false);
    const auth = await resolveAuthForRequest('codex');
    expect(auth?.value).toBe('at');
    expect(mockRefresh).not.toHaveBeenCalled();
  });

  it('refreshes expired oauth token and writes the rotated value back', async () => {
    mockGetResolvedAuth.mockResolvedValue({
      method: 'oauth2_device_code',
      value: 'old-at',
      refreshToken: 'old-rt',
      expiresAt: Date.now() - 1000,
    });
    mockIsExpired.mockReturnValue(true);
    mockGetProviderConfig.mockReturnValue(providerWithOAuth());
    mockRefresh.mockResolvedValue({
      accessToken: 'new-at',
      refreshToken: 'new-rt',
      expiresIn: 3600,
    });

    const auth = await resolveAuthForRequest('codex');

    expect(mockRefresh).toHaveBeenCalledWith({
      tokenUrl: OAUTH_CONFIG.tokenUrl,
      clientId: OAUTH_CONFIG.clientId,
      refreshToken: 'old-rt',
    });
    expect(auth?.value).toBe('new-at');
    expect(mockSetResolvedAuth).toHaveBeenCalledWith(
      'codex',
      expect.objectContaining({
        method: 'oauth2_device_code',
        value: 'new-at',
        refreshToken: 'new-rt',
      })
    );
  });

  it('keeps the old refresh token when provider does not rotate', async () => {
    mockGetResolvedAuth.mockResolvedValue({
      method: 'oauth2_pkce',
      value: 'old-at',
      refreshToken: 'keep-this-rt',
      expiresAt: Date.now() - 1000,
    });
    mockIsExpired.mockReturnValue(true);
    mockGetProviderConfig.mockReturnValue(providerWithOAuth());
    mockRefresh.mockResolvedValue({ accessToken: 'fresh-at', expiresIn: 3600 });

    const auth = await resolveAuthForRequest('codex');
    expect(auth?.refreshToken).toBe('keep-this-rt');
  });

  it('shares ONE refresh across concurrent callers (single-flight)', async () => {
    // Regression: without dedup, a second concurrent caller refreshed with
    // the same (already-consumed, rotating) refresh token — providers treat
    // that replay as a compromise signal and invalidate the whole grant.
    mockGetResolvedAuth.mockResolvedValue({
      method: 'oauth2_device_code',
      value: 'old-at',
      refreshToken: 'old-rt',
      expiresAt: Date.now() - 1000,
    });
    mockIsExpired.mockReturnValue(true);
    mockGetProviderConfig.mockReturnValue(providerWithOAuth());

    let release!: () => void;
    const gate = new Promise<void>((resolveGate) => {
      release = resolveGate;
    });
    mockRefresh.mockImplementationOnce(() =>
      gate.then(() => ({ accessToken: 'new-at', refreshToken: 'new-rt', expiresIn: 3600 }))
    );
    mockRefresh.mockImplementationOnce(() =>
      Promise.reject(new Error('invalid_grant: refresh token already used'))
    );

    const p1 = resolveAuthForRequest('codex');
    const p2 = resolveAuthForRequest('codex');
    // Let both callers reach the (deferred) refresh before releasing it.
    await new Promise((r) => setTimeout(r, 25));
    release();
    const [r1, r2] = await Promise.all([p1, p2]);

    expect(mockRefresh).toHaveBeenCalledTimes(1);
    expect(r1?.value).toBe('new-at');
    expect(r2?.value).toBe('new-at');
    expect(r1?.refreshToken).toBe('new-rt');
    expect(r2?.refreshToken).toBe('new-rt');
    expect(mockSetResolvedAuth).toHaveBeenCalledTimes(1);
  });

  it('refreshes again for sequential callers once the in-flight refresh settles', async () => {
    mockGetResolvedAuth.mockResolvedValue({
      method: 'oauth2_device_code',
      value: 'old-at',
      refreshToken: 'old-rt',
      expiresAt: Date.now() - 1000,
    });
    mockIsExpired.mockReturnValue(true);
    mockGetProviderConfig.mockReturnValue(providerWithOAuth());
    mockRefresh.mockResolvedValue({ accessToken: 'new-at', expiresIn: 3600 });

    const r1 = await resolveAuthForRequest('codex');
    const r2 = await resolveAuthForRequest('codex');

    // Dedup covers only OVERLAPPING refreshes — settled calls refresh again.
    expect(mockRefresh).toHaveBeenCalledTimes(2);
    expect(r1?.value).toBe('new-at');
    expect(r2?.value).toBe('new-at');
  });

  it('returns stale token (no throw) when refresh fails — provider blip survival', async () => {
    mockGetResolvedAuth.mockResolvedValue({
      method: 'oauth2_device_code',
      value: 'stale-at',
      refreshToken: 'rt',
      expiresAt: Date.now() - 1000,
    });
    mockIsExpired.mockReturnValue(true);
    mockGetProviderConfig.mockReturnValue(providerWithOAuth());
    mockRefresh.mockRejectedValue(new Error('token endpoint down'));

    const auth = await resolveAuthForRequest('codex');
    expect(auth?.value).toBe('stale-at');
    expect(mockSetResolvedAuth).not.toHaveBeenCalled();
  });

  it('returns undefined when nothing is stored', async () => {
    mockGetResolvedAuth.mockResolvedValue(undefined);
    const auth = await resolveAuthForRequest('unknown');
    expect(auth).toBeUndefined();
  });

  it('returns the stored auth when refresh token is missing (cannot refresh)', async () => {
    mockGetResolvedAuth.mockResolvedValue({
      method: 'oauth2_pkce',
      value: 'at',
      expiresAt: Date.now() - 1000,
    });
    mockIsExpired.mockReturnValue(true);
    const auth = await resolveAuthForRequest('codex');
    expect(auth?.value).toBe('at');
    expect(mockRefresh).not.toHaveBeenCalled();
  });
});

describe('signOutProvider', () => {
  it('deletes the stored auth and clears any pending flow', async () => {
    mockGetProviderConfig.mockReturnValue(providerWithOAuth());
    mockStart.mockResolvedValue({
      deviceCode: 'd',
      userCode: 'u',
      verificationUri: 'https://example.com',
      expiresIn: 300,
      interval: 5,
    });
    await startDeviceFlow('codex');
    await signOutProvider('codex');

    expect(mockDeleteResolvedAuth).toHaveBeenCalledWith('codex');

    // Subsequent poll should report no pending flow
    const result = await pollPendingDeviceFlow('codex');
    expect(result.status).toBe('error');
  });
});

describe('in-flight operations across sign-out / flow restart (round 25)', () => {
  function deferred<T>() {
    let resolve!: (v: T) => void;
    const promise = new Promise<T>((r) => {
      resolve = r;
    });
    return { promise, resolve };
  }
  const flush = () => new Promise((r) => setImmediate(r));

  function mockDeviceStart() {
    mockGetProviderConfig.mockReturnValue(providerWithOAuth());
    let seq = 0;
    mockStart.mockImplementation(async () => ({
      deviceCode: `dev-${++seq}`,
      userCode: 'u',
      verificationUri: 'https://example.com',
      expiresIn: 300,
      interval: 5,
    }));
  }

  it('a refresh in flight during sign-out does not write the credential back (F250)', async () => {
    mockGetResolvedAuth.mockResolvedValue({
      method: 'oauth2_device_code',
      value: 'old-at',
      refreshToken: 'old-rt',
      expiresAt: Date.now() - 1000,
    });
    mockIsExpired.mockReturnValue(true);
    mockGetProviderConfig.mockReturnValue(providerWithOAuth());
    const refresh = deferred<unknown>();
    mockRefresh.mockReturnValueOnce(refresh.promise);

    const pending = resolveAuthForRequest('codex');
    await flush();
    await signOutProvider('codex');
    refresh.resolve({ accessToken: 'new-at', refreshToken: 'new-rt', expiresIn: 3600 });
    await pending;

    expect(mockDeleteResolvedAuth).toHaveBeenCalledWith('codex');
    expect(mockSetResolvedAuth).not.toHaveBeenCalled();
  });

  it('a stale refresh does not overwrite a credential from a newer device flow (F250)', async () => {
    mockGetResolvedAuth.mockResolvedValue({
      method: 'oauth2_device_code',
      value: 'account-a',
      refreshToken: 'rt-a',
      expiresAt: Date.now() - 1000,
    });
    mockIsExpired.mockReturnValue(true);
    mockDeviceStart();
    const refresh = deferred<unknown>();
    mockRefresh.mockReturnValueOnce(refresh.promise);

    const pending = resolveAuthForRequest('codex');
    await flush();
    await startDeviceFlow('codex');
    mockPoll.mockResolvedValueOnce({ status: 'success', token: { accessToken: 'account-b' } });
    expect((await pollPendingDeviceFlow('codex')).status).toBe('success');
    refresh.resolve({ accessToken: 'account-a-refreshed', expiresIn: 3600 });
    await pending;

    expect(mockSetResolvedAuth).toHaveBeenCalledTimes(1);
    expect(mockSetResolvedAuth).toHaveBeenCalledWith(
      'codex',
      expect.objectContaining({ value: 'account-b' })
    );
  });

  it('a device poll in flight during sign-out persists nothing (F251)', async () => {
    mockDeviceStart();
    await startDeviceFlow('codex');
    const poll = deferred<unknown>();
    mockPoll.mockReturnValueOnce(poll.promise);

    const pending = pollPendingDeviceFlow('codex');
    await flush();
    await signOutProvider('codex');
    poll.resolve({ status: 'success', token: { accessToken: 'at' } });

    expect((await pending).status).toBe('error');
    expect(mockSetResolvedAuth).not.toHaveBeenCalled();
  });

  it('a stale poll of a restarted flow does not delete the new pending flow (F251)', async () => {
    mockDeviceStart();
    await startDeviceFlow('codex');
    const oldPoll = deferred<unknown>();
    mockPoll.mockReturnValueOnce(oldPoll.promise);

    const stale = pollPendingDeviceFlow('codex');
    await flush();
    await startDeviceFlow('codex'); // user restarts the sign-in
    oldPoll.resolve({ status: 'error', error: 'expired_token' });
    expect((await stale).status).toBe('error');

    mockPoll.mockResolvedValueOnce({ status: 'pending' });
    expect((await pollPendingDeviceFlow('codex')).status).toBe('pending');
    expect(mockPoll).toHaveBeenLastCalledWith(expect.objectContaining({ deviceCode: 'dev-2' }));
  });
});

// Deferreds force endpoint/storage completions across the public lifecycle calls.
// setImmediate only drains runnable continuations; no wall-clock delay is used.
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const checkpoint = () => new Promise<void>((resolve) => setImmediate(resolve));
const deviceResponse = (deviceCode: string) => ({
  deviceCode,
  userCode: `user-${deviceCode}`,
  verificationUri: 'https://example.com/verify',
  expiresIn: 300,
  interval: 5,
});

describe('device start invocation ownership', () => {
  beforeEach(() => {
    mockGetProviderConfig.mockReturnValue(providerWithOAuth());
    mockStart.mockResolvedValue(deviceResponse('current'));
    mockPoll.mockResolvedValue({ status: 'pending', error: 'authorization_pending' });
  });

  it('keeps a current start pollable and completes the normal login control', async () => {
    await startDeviceFlow('codex');
    expect(await pollPendingDeviceFlow('codex')).toEqual({ status: 'pending', intervalSec: 5 });
    mockPoll.mockResolvedValueOnce({
      status: 'success',
      token: { accessToken: 'current-account' },
    });
    expect((await pollPendingDeviceFlow('codex')).status).toBe('success');
    expect(mockSetResolvedAuth).toHaveBeenCalledWith(
      'codex',
      expect.objectContaining({ value: 'current-account' })
    );
  });

  it('does not register a start whose device response arrives after sign-out', async () => {
    const response = deferred<ReturnType<typeof deviceResponse>>();
    const entered = deferred<void>();
    mockStart.mockImplementationOnce(() => {
      entered.resolve();
      return response.promise;
    });
    const result = startDeviceFlow('codex').then(
      () => 'accepted',
      () => 'retired'
    );
    await entered.promise;
    await signOutProvider('codex');
    response.resolve(deviceResponse('retired'));
    expect(await result).toBe('retired');
    expect((await pollPendingDeviceFlow('codex')).status).toBe('error');
    expect(mockPoll).not.toHaveBeenCalled();
    expect(mockSetResolvedAuth).not.toHaveBeenCalled();
  });

  it('does not contact the device endpoint when sign-out retires a config read', async () => {
    const config = deferred<undefined>();
    mockGetProviderOAuthOverride.mockReturnValueOnce(config.promise);
    const result = startDeviceFlow('codex').then(
      () => 'accepted',
      () => 'retired'
    );
    await signOutProvider('codex');
    config.resolve(undefined);
    expect(await result).toBe('retired');
    expect(mockStart).not.toHaveBeenCalled();
    expect((await pollPendingDeviceFlow('codex')).status).toBe('error');
  });

  it('retains the newer start when an older device response completes last', async () => {
    const oldResponse = deferred<ReturnType<typeof deviceResponse>>();
    const entered = deferred<void>();
    mockStart.mockImplementationOnce(() => {
      entered.resolve();
      return oldResponse.promise;
    });
    const old = startDeviceFlow('codex').then(
      () => 'accepted',
      () => 'retired'
    );
    await entered.promise;
    mockStart.mockResolvedValueOnce(deviceResponse('newer'));
    await startDeviceFlow('codex');
    oldResponse.resolve(deviceResponse('older'));
    expect(await old).toBe('retired');
    expect((await pollPendingDeviceFlow('codex')).status).toBe('pending');
    expect(mockPoll).toHaveBeenLastCalledWith(expect.objectContaining({ deviceCode: 'newer' }));
  });

  it('retires an existing poll as soon as replacement starts, before its endpoint answers', async () => {
    await startDeviceFlow('codex');
    const token = deferred<unknown>();
    mockPoll.mockReturnValueOnce(token.promise);
    const oldPoll = pollPendingDeviceFlow('codex');
    const newResponse = deferred<ReturnType<typeof deviceResponse>>();
    const entered = deferred<void>();
    mockStart.mockImplementationOnce(() => {
      entered.resolve();
      return newResponse.promise;
    });
    const replacement = startDeviceFlow('codex');
    await entered.promise;
    token.resolve({ status: 'success', token: { accessToken: 'old-account' } });
    const retiredPoll = await oldPoll;
    newResponse.resolve(deviceResponse('replacement'));
    await replacement;
    expect(retiredPoll.status).toBe('error');
    expect(mockSetResolvedAuth).not.toHaveBeenCalled();
    expect((await pollPendingDeviceFlow('codex')).status).toBe('pending');
    expect(mockPoll).toHaveBeenLastCalledWith(
      expect.objectContaining({ deviceCode: 'replacement' })
    );
  });

  it('does not revive an older attempt after the replacement start fails', async () => {
    await startDeviceFlow('codex');
    mockStart.mockRejectedValueOnce(new Error('device endpoint unavailable'));
    await expect(startDeviceFlow('codex')).rejects.toThrow('device endpoint unavailable');
    expect((await pollPendingDeviceFlow('codex')).status).toBe('error');
    expect(mockPoll).not.toHaveBeenCalled();
  });

  it('does not retire another provider when one provider signs out', async () => {
    const response = deferred<ReturnType<typeof deviceResponse>>();
    const entered = deferred<void>();
    mockStart.mockImplementationOnce(() => {
      entered.resolve();
      return response.promise;
    });
    const other = startDeviceFlow('github');
    await entered.promise;
    await signOutProvider('codex');
    response.resolve(deviceResponse('other-provider'));
    await other;
    expect((await pollPendingDeviceFlow('github')).status).toBe('pending');
    expect(mockPoll).toHaveBeenLastCalledWith(
      expect.objectContaining({ deviceCode: 'other-provider' })
    );
  });
});

describe('credential storage mutation ordering', () => {
  const stored = new Map<string, ResolvedAuth>();
  beforeEach(() => {
    stored.clear();
    mockGetProviderConfig.mockReturnValue(providerWithOAuth());
    mockStart.mockResolvedValue(deviceResponse('current'));
    mockGetResolvedAuth.mockImplementation(async (provider: string) => stored.get(provider));
    mockSetResolvedAuth.mockImplementation(async (provider: string, auth: ResolvedAuth) => {
      stored.set(provider, auth);
    });
    mockDeleteResolvedAuth.mockImplementation(async (provider: string) => {
      stored.delete(provider);
    });
  });

  async function login(provider: string, value: string) {
    await startDeviceFlow(provider);
    mockPoll.mockResolvedValueOnce({ status: 'success', token: { accessToken: value } });
    return pollPendingDeviceFlow(provider);
  }

  it('preserves the serial login, sign-out and re-login control', async () => {
    expect((await login('codex', 'first')).status).toBe('success');
    await signOutProvider('codex');
    expect(stored.has('codex')).toBe(false);
    expect((await login('codex', 'second')).status).toBe('success');
    expect(stored.get('codex')?.value).toBe('second');
  });

  it('sign-out wins over an already-started device credential write', async () => {
    const write = deferred<void>();
    const entered = deferred<void>();
    mockSetResolvedAuth.mockImplementationOnce(async (provider: string, auth: ResolvedAuth) => {
      entered.resolve();
      await write.promise;
      stored.set(provider, auth);
    });
    const pending = login('codex', 'revoked');
    await entered.promise;
    const signOut = signOutProvider('codex');
    await checkpoint();
    write.resolve();
    await Promise.all([pending, signOut]);
    expect(stored.has('codex')).toBe(false);
  });

  it('sign-out wins over an already-started refreshed credential write', async () => {
    stored.set('codex', { method: 'oauth2_device_code', value: 'old', refreshToken: 'rt' });
    mockIsExpired.mockReturnValue(true);
    mockRefresh.mockResolvedValueOnce({ accessToken: 'refreshed', refreshToken: 'rotated' });
    const write = deferred<void>();
    const entered = deferred<void>();
    mockSetResolvedAuth.mockImplementationOnce(async (provider: string, auth: ResolvedAuth) => {
      entered.resolve();
      await write.promise;
      stored.set(provider, auth);
    });
    const pending = resolveAuthForRequest('codex');
    await entered.promise;
    const signOut = signOutProvider('codex');
    await checkpoint();
    write.resolve();
    await Promise.all([pending, signOut]);
    expect(stored.has('codex')).toBe(false);
  });

  it('a slow sign-out delete cannot erase a newer login', async () => {
    stored.set('codex', { method: 'oauth2_device_code', value: 'old' });
    const deletion = deferred<void>();
    const entered = deferred<void>();
    mockDeleteResolvedAuth.mockImplementationOnce(async (provider: string) => {
      entered.resolve();
      await deletion.promise;
      stored.delete(provider);
    });
    const signOut = signOutProvider('codex');
    await entered.promise;
    const nextLogin = login('codex', 'new-account');
    await checkpoint();
    deletion.resolve();
    await Promise.all([signOut, nextLogin]);
    expect(stored.get('codex')?.value).toBe('new-account');
  });

  it('a slow older login write cannot overwrite the later login', async () => {
    const write = deferred<void>();
    const entered = deferred<void>();
    mockSetResolvedAuth.mockImplementationOnce(async (provider: string, auth: ResolvedAuth) => {
      entered.resolve();
      await write.promise;
      stored.set(provider, auth);
    });
    const older = login('codex', 'older-account');
    await entered.promise;
    const newer = login('codex', 'newer-account');
    await checkpoint();
    write.resolve();
    await Promise.all([older, newer]);
    expect(stored.get('codex')?.value).toBe('newer-account');
  });

  it('continues with the next mutation after an earlier storage failure', async () => {
    const write = deferred<void>();
    const entered = deferred<void>();
    mockSetResolvedAuth.mockImplementationOnce(async () => {
      entered.resolve();
      await write.promise;
    });
    const failed = login('codex', 'failed').then(
      () => 'accepted',
      () => 'failed'
    );
    await entered.promise;
    const nextLogin = login('codex', 'survivor');
    await checkpoint();
    write.reject(new Error('storage unavailable'));
    expect(await failed).toBe('failed');
    expect((await nextLogin).status).toBe('success');
    expect(stored.get('codex')?.value).toBe('survivor');
  });

  it('does not block another provider behind a pending credential write', async () => {
    const write = deferred<void>();
    const entered = deferred<void>();
    mockSetResolvedAuth.mockImplementationOnce(async (provider: string, auth: ResolvedAuth) => {
      entered.resolve();
      await write.promise;
      stored.set(provider, auth);
    });
    const pending = login('codex', 'first');
    await entered.promise;
    const other = await login('github', 'independent');
    write.resolve();
    await pending;
    expect(other.status).toBe('success');
    expect(stored.get('github')?.value).toBe('independent');
  });
});

describe('refresh resolution single flight ownership', () => {
  const oldAuth: ResolvedAuth = {
    method: 'oauth2_device_code',
    value: 'old-at',
    refreshToken: 'single-use-rt',
  };
  beforeEach(() => {
    mockGetProviderConfig.mockReturnValue(providerWithOAuth());
    mockGetResolvedAuth.mockResolvedValue(oldAuth);
    mockIsExpired.mockReturnValue(true);
    mockRefresh.mockResolvedValue({ accessToken: 'replayed-old-token' });
  });

  it('shares the completed refresh with an overlapping caller whose auth read finishes late', async () => {
    const slowRead = deferred<ResolvedAuth>();
    mockGetResolvedAuth.mockResolvedValueOnce(oldAuth).mockReturnValueOnce(slowRead.promise);
    const token = deferred<{ accessToken: string; refreshToken: string }>();
    const entered = deferred<void>();
    mockRefresh.mockImplementationOnce(() => {
      entered.resolve();
      return token.promise;
    });
    const first = resolveAuthForRequest('codex');
    await entered.promise;
    const second = resolveAuthForRequest('codex');
    token.resolve({ accessToken: 'fresh', refreshToken: 'rotated' });
    expect((await first)?.value).toBe('fresh');
    slowRead.resolve(oldAuth);
    expect((await second)?.value).toBe('fresh');
    expect(mockRefresh).toHaveBeenCalledTimes(1);
    expect(mockSetResolvedAuth).toHaveBeenCalledTimes(1);
  });

  it('shares the completed refresh when a concurrent config read finishes after token rotation', async () => {
    const slowConfig = deferred<undefined>();
    mockGetProviderOAuthOverride
      .mockResolvedValueOnce(undefined)
      .mockReturnValueOnce(slowConfig.promise);
    const token = deferred<{ accessToken: string; refreshToken: string }>();
    const entered = deferred<void>();
    mockRefresh.mockImplementationOnce(() => {
      entered.resolve();
      return token.promise;
    });
    const first = resolveAuthForRequest('codex');
    await entered.promise;
    const second = resolveAuthForRequest('codex');
    await checkpoint();
    token.resolve({ accessToken: 'fresh', refreshToken: 'rotated' });
    await first;
    slowConfig.resolve(undefined);
    expect((await second)?.value).toBe('fresh');
    expect(mockRefresh).toHaveBeenCalledTimes(1);
    expect(mockSetResolvedAuth).toHaveBeenCalledTimes(1);
  });

  it('shares a failed attempt fallback and allows a later request to retry', async () => {
    const token = deferred<never>();
    const entered = deferred<void>();
    mockRefresh.mockImplementationOnce(() => {
      entered.resolve();
      return token.promise;
    });
    const first = resolveAuthForRequest('codex');
    await entered.promise;
    const second = resolveAuthForRequest('codex');
    await checkpoint();
    token.reject(new Error('temporary outage'));
    expect(await first).toEqual(oldAuth);
    expect(await second).toEqual(oldAuth);
    expect(mockRefresh).toHaveBeenCalledTimes(1);
    mockRefresh.mockResolvedValueOnce({ accessToken: 'retry-success' });
    expect((await resolveAuthForRequest('codex'))?.value).toBe('retry-success');
    expect(mockRefresh).toHaveBeenCalledTimes(2);
  });

  it('an old resolver cleanup does not detach the refresh for a newer credential', async () => {
    const oldToken = deferred<{ accessToken: string }>();
    const oldEntered = deferred<void>();
    mockRefresh.mockImplementationOnce(() => {
      oldEntered.resolve();
      return oldToken.promise;
    });
    const older = resolveAuthForRequest('codex');
    await oldEntered.promise;
    await signOutProvider('codex');
    mockGetResolvedAuth.mockResolvedValue({
      method: 'oauth2_device_code',
      value: 'new-account',
      refreshToken: 'new-rt',
    });
    const newToken = deferred<{ accessToken: string }>();
    const newEntered = deferred<void>();
    mockRefresh.mockImplementationOnce(() => {
      newEntered.resolve();
      return newToken.promise;
    });
    const newer = resolveAuthForRequest('codex');
    await newEntered.promise;
    oldToken.resolve({ accessToken: 'old-refreshed' });
    await older;
    const joined = resolveAuthForRequest('codex');
    await checkpoint();
    newToken.resolve({ accessToken: 'new-refreshed' });
    expect((await newer)?.value).toBe('new-refreshed');
    expect((await joined)?.value).toBe('new-refreshed');
    expect(mockRefresh).toHaveBeenCalledTimes(2);
  });
});

describe('device poll single flight ownership', () => {
  beforeEach(() => {
    mockGetProviderConfig.mockReturnValue(providerWithOAuth());
    mockStart.mockResolvedValue(deviceResponse('current'));
    mockPoll.mockResolvedValue({ status: 'pending', error: 'authorization_pending' });
  });
  it('retains the one-caller pending control', async () => {
    await startDeviceFlow('codex');
    expect(await pollPendingDeviceFlow('codex')).toEqual({ status: 'pending', intervalSec: 5 });
    expect(mockPoll).toHaveBeenCalledTimes(1);
  });
  it.each(['authorization_pending', 'slow_down'])(
    'shares one overlapping %s reply and permits the next sequential poll',
    async (error) => {
      await startDeviceFlow('codex');
      const token = deferred<unknown>();
      mockPoll.mockReturnValue(token.promise);
      const first = pollPendingDeviceFlow('codex'),
        second = pollPendingDeviceFlow('codex');
      token.resolve({ status: 'pending', error });
      const results = await Promise.all([first, second]);
      const calls = mockPoll.mock.calls.length;
      mockPoll.mockResolvedValue({ status: 'pending', error: 'authorization_pending' });
      const next = await pollPendingDeviceFlow('codex');
      const intervalSec = error === 'slow_down' ? 10 : 5;
      expect(results).toEqual([
        { status: 'pending', intervalSec },
        { status: 'pending', intervalSec },
      ]);
      expect(calls).toBe(1);
      expect(next).toEqual({ status: 'pending', intervalSec });
    }
  );
  it('shares one successful grant and credential commit across overlapping callers', async () => {
    await startDeviceFlow('codex');
    const token = deferred<unknown>();
    mockPoll.mockReturnValue(token.promise);
    const callers = Array.from({ length: 4 }, () => pollPendingDeviceFlow('codex'));
    token.resolve({ status: 'success', token: { accessToken: 'account' } });
    const results = await Promise.all(callers);
    expect(results.every((result) => result.status === 'success')).toBe(true);
    expect(mockPoll).toHaveBeenCalledTimes(1);
    expect(mockSetResolvedAuth).toHaveBeenCalledTimes(1);
  });
  it('shares a terminal provider reply instead of manufacturing stale-flow errors', async () => {
    await startDeviceFlow('codex');
    const token = deferred<unknown>();
    mockPoll.mockReturnValue(token.promise);
    const first = pollPendingDeviceFlow('codex'),
      second = pollPendingDeviceFlow('codex');
    token.resolve({ status: 'error', error: 'access_denied', description: 'declined' });
    expect(await Promise.all([first, second])).toEqual([
      { status: 'denied', reason: 'declined' },
      { status: 'denied', reason: 'declined' },
    ]);
    expect(mockPoll).toHaveBeenCalledTimes(1);
    expect(mockSetResolvedAuth).not.toHaveBeenCalled();
  });
  it('releases a failed provider request so the same flow can be polled again', async () => {
    await startDeviceFlow('codex');
    const token = deferred<unknown>();
    mockPoll.mockReturnValue(token.promise);
    const first = pollPendingDeviceFlow('codex').catch((error) => error),
      second = pollPendingDeviceFlow('codex').catch((error) => error);
    const failure = new Error('offline');
    token.reject(failure);
    expect(await Promise.all([first, second])).toEqual([failure, failure]);
    const calls = mockPoll.mock.calls.length;
    mockPoll.mockResolvedValueOnce({ status: 'pending', error: 'authorization_pending' });
    expect((await pollPendingDeviceFlow('codex')).status).toBe('pending');
    expect(calls).toBe(1);
    expect(mockPoll).toHaveBeenCalledTimes(2);
  });
  it('keeps sharing the result while the credential storage write is pending', async () => {
    await startDeviceFlow('codex');
    const write = deferred<void>(),
      entered = deferred<void>();
    mockPoll.mockResolvedValueOnce({ status: 'success', token: { accessToken: 'account' } });
    mockSetResolvedAuth.mockImplementationOnce(() => {
      entered.resolve();
      return write.promise;
    });
    const first = pollPendingDeviceFlow('codex');
    await entered.promise;
    const second = pollPendingDeviceFlow('codex');
    write.resolve();
    expect(
      (await Promise.all([first, second])).every((result) => result.status === 'success')
    ).toBe(true);
    expect(mockSetResolvedAuth).toHaveBeenCalledTimes(1);
  });
  it('old cleanup cannot detach the request for a replacement flow', async () => {
    await startDeviceFlow('codex');
    const oldToken = deferred<unknown>(),
      newToken = deferred<unknown>();
    mockPoll.mockReturnValueOnce(oldToken.promise).mockReturnValue(newToken.promise);
    const old = pollPendingDeviceFlow('codex');
    await startDeviceFlow('codex');
    const current = pollPendingDeviceFlow('codex');
    oldToken.resolve({ status: 'pending', error: 'authorization_pending' });
    expect((await old).status).toBe('error');
    const joined = pollPendingDeviceFlow('codex');
    newToken.resolve({ status: 'pending', error: 'authorization_pending' });
    expect(await Promise.all([current, joined])).toEqual([
      { status: 'pending', intervalSec: 5 },
      { status: 'pending', intervalSec: 5 },
    ]);
    expect(mockPoll).toHaveBeenCalledTimes(2);
  });
  it('detaches the retired request immediately on sign-out', async () => {
    await startDeviceFlow('codex');
    const token = deferred<unknown>();
    mockPoll.mockReturnValueOnce(token.promise);
    const old = pollPendingDeviceFlow('codex');
    await signOutProvider('codex');
    let status = 'waiting';
    const after = pollPendingDeviceFlow('codex').then((result) => {
      status = result.status;
      return result;
    });
    await checkpoint();
    const atSignOut = status;
    token.resolve({ status: 'pending', error: 'authorization_pending' });
    await Promise.all([old, after]);
    expect(atSignOut).toBe('error');
    expect(mockSetResolvedAuth).not.toHaveBeenCalled();
  });
  it('keeps different providers independent', async () => {
    await startDeviceFlow('codex');
    await startDeviceFlow('github');
    const token = deferred<unknown>();
    mockPoll.mockReturnValueOnce(token.promise);
    const pending = pollPendingDeviceFlow('codex');
    const other = await pollPendingDeviceFlow('github');
    token.resolve({ status: 'pending', error: 'authorization_pending' });
    await pending;
    expect(other.status).toBe('pending');
    expect(mockPoll).toHaveBeenCalledTimes(2);
  });
});

describe('device poll expiry boundary', () => {
  const startedAt = Date.UTC(2026, 9, 23, 12);
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(startedAt);
    mockGetProviderConfig.mockReturnValue(providerWithOAuth());
    mockStart.mockResolvedValue({ ...deviceResponse('current'), expiresIn: 60 });
    mockPoll.mockResolvedValue({ status: 'pending', error: 'authorization_pending' });
  });
  afterEach(() => vi.useRealTimers());
  it('permits a new poll one millisecond before expiry', async () => {
    await startDeviceFlow('codex');
    vi.setSystemTime(startedAt + 59_999);
    expect((await pollPendingDeviceFlow('codex')).status).toBe('pending');
    expect(mockPoll).toHaveBeenCalledTimes(1);
  });
  it('expires at the exact deadline without contacting the token endpoint', async () => {
    await startDeviceFlow('codex');
    vi.setSystemTime(startedAt + 60_000);
    expect(await pollPendingDeviceFlow('codex')).toEqual({ status: 'expired' });
    expect(mockPoll).not.toHaveBeenCalled();
    expect((await pollPendingDeviceFlow('codex')).status).toBe('error');
  });
  it('keeps the after-expiry control free of token requests', async () => {
    await startDeviceFlow('codex');
    vi.setSystemTime(startedAt + 60_001);
    expect(await pollPendingDeviceFlow('codex')).toEqual({ status: 'expired' });
    expect(mockPoll).not.toHaveBeenCalled();
  });
  it('allows a fresh start after an expired flow was removed', async () => {
    await startDeviceFlow('codex');
    vi.setSystemTime(startedAt + 60_001);
    expect((await pollPendingDeviceFlow('codex')).status).toBe('expired');
    await startDeviceFlow('codex');
    expect((await pollPendingDeviceFlow('codex')).status).toBe('pending');
    expect(mockPoll).toHaveBeenCalledTimes(1);
  });
  it('accepts a valid token response for a poll started before expiry even if the reply arrives later', async () => {
    await startDeviceFlow('codex');
    vi.setSystemTime(startedAt + 59_999);
    const token = deferred<unknown>();
    mockPoll.mockReturnValueOnce(token.promise);
    const pending = pollPendingDeviceFlow('codex');
    vi.setSystemTime(startedAt + 61_000);
    token.resolve({ status: 'success', token: { accessToken: 'authorized-before-expiry' } });
    expect((await pending).status).toBe('success');
    expect(mockSetResolvedAuth).toHaveBeenCalledTimes(1);
  });
});
