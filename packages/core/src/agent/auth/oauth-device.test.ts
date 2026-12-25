/**
 * Tests for the OAuth 2.0 device-authorization primitives.
 *
 * The polling and refresh tests pin the wire shape — request body must use
 * `application/x-www-form-urlencoded` with the exact RFC 8628 / RFC 6749
 * grant types — because providers reject anything else with opaque errors.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { getEventListeners } from 'node:events';
import { startDeviceAuthorization, pollForToken, refreshAccessToken } from './oauth-device.js';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('startDeviceAuthorization', () => {
  it('POSTs client_id+scope as form data and parses the response', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({
        device_code: 'devcode-abc',
        user_code: 'WDJB-MJHT',
        verification_uri: 'https://example.com/device',
        verification_uri_complete: 'https://example.com/device?user_code=WDJB-MJHT',
        expires_in: 1800,
        interval: 7,
      })
    );

    const result = await startDeviceAuthorization({
      deviceCodeUrl: 'https://example.com/oauth/device',
      clientId: 'codex-cli',
      scope: 'completion profile',
      fetchImpl,
    });

    expect(result).toEqual({
      deviceCode: 'devcode-abc',
      userCode: 'WDJB-MJHT',
      verificationUri: 'https://example.com/device',
      verificationUriComplete: 'https://example.com/device?user_code=WDJB-MJHT',
      expiresIn: 1800,
      interval: 7,
    });

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe('https://example.com/oauth/device');
    const initObj = init as RequestInit;
    expect(initObj.method).toBe('POST');
    expect((initObj.headers as Record<string, string>)['Content-Type']).toBe(
      'application/x-www-form-urlencoded'
    );
    const body = new URLSearchParams(initObj.body as string);
    expect(body.get('client_id')).toBe('codex-cli');
    expect(body.get('scope')).toBe('completion profile');
  });

  it('defaults interval to 5 and expiresIn to 900 when omitted', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({
        device_code: 'd',
        user_code: 'u',
        verification_uri: 'https://example.com/d',
      })
    );

    const result = await startDeviceAuthorization({
      deviceCodeUrl: 'https://example.com/oauth/device',
      clientId: 'x',
      fetchImpl,
    });

    expect(result.interval).toBe(5);
    expect(result.expiresIn).toBe(900);
  });

  it('accepts verification_url alias (Google-style providers)', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({
        device_code: 'd',
        user_code: 'u',
        verification_url: 'https://example.com/google-device',
      })
    );

    const result = await startDeviceAuthorization({
      deviceCodeUrl: 'https://example.com/oauth/device',
      clientId: 'x',
      fetchImpl,
    });

    expect(result.verificationUri).toBe('https://example.com/google-device');
  });

  it('forwards extraParams in the form body', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({
        device_code: 'd',
        user_code: 'u',
        verification_uri: 'https://example.com/d',
      })
    );

    await startDeviceAuthorization({
      deviceCodeUrl: 'https://example.com/oauth/device',
      clientId: 'x',
      extraParams: { audience: 'https://api.example.com' },
      fetchImpl,
    });

    const body = new URLSearchParams((fetchImpl.mock.calls[0]![1] as RequestInit).body as string);
    expect(body.get('audience')).toBe('https://api.example.com');
  });

  it('throws on non-2xx response', async () => {
    const fetchImpl = vi.fn(
      async () => new Response('bad client', { status: 401, statusText: 'Unauthorized' })
    );

    await expect(
      startDeviceAuthorization({
        deviceCodeUrl: 'https://example.com/oauth/device',
        clientId: 'x',
        fetchImpl,
      })
    ).rejects.toThrow(/401/);
  });

  it('throws on malformed body (missing required fields)', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ user_code: 'only' }));

    await expect(
      startDeviceAuthorization({
        deviceCodeUrl: 'https://example.com/oauth/device',
        clientId: 'x',
        fetchImpl,
      })
    ).rejects.toThrow(/Malformed/);
  });
});

describe('pollForToken', () => {
  it('returns success with parsed token on 2xx + access_token', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({
        access_token: 'at-xyz',
        token_type: 'Bearer',
        expires_in: 3600,
        refresh_token: 'rt-xyz',
        scope: 'completion',
      })
    );

    const result = await pollForToken({
      tokenUrl: 'https://example.com/oauth/token',
      clientId: 'codex-cli',
      deviceCode: 'devcode-abc',
      fetchImpl,
    });

    expect(result).toEqual({
      status: 'success',
      token: {
        accessToken: 'at-xyz',
        tokenType: 'Bearer',
        expiresIn: 3600,
        refreshToken: 'rt-xyz',
        scope: 'completion',
      },
    });

    const body = new URLSearchParams((fetchImpl.mock.calls[0]![1] as RequestInit).body as string);
    expect(body.get('grant_type')).toBe('urn:ietf:params:oauth:grant-type:device_code');
    expect(body.get('device_code')).toBe('devcode-abc');
    expect(body.get('client_id')).toBe('codex-cli');
  });

  it('returns pending on authorization_pending', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ error: 'authorization_pending' }, 400));

    const result = await pollForToken({
      tokenUrl: 'https://example.com/oauth/token',
      clientId: 'x',
      deviceCode: 'd',
      fetchImpl,
    });

    expect(result).toEqual({ status: 'pending', error: 'authorization_pending' });
  });

  it('returns pending on slow_down', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ error: 'slow_down' }, 400));

    const result = await pollForToken({
      tokenUrl: 'https://example.com/oauth/token',
      clientId: 'x',
      deviceCode: 'd',
      fetchImpl,
    });

    expect(result).toEqual({ status: 'pending', error: 'slow_down' });
  });

  it('returns error on access_denied (terminal)', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({ error: 'access_denied', error_description: 'user said no' }, 400)
    );

    const result = await pollForToken({
      tokenUrl: 'https://example.com/oauth/token',
      clientId: 'x',
      deviceCode: 'd',
      fetchImpl,
    });

    expect(result).toEqual({
      status: 'error',
      error: 'access_denied',
      description: 'user said no',
    });
  });

  it('returns error on expired_token', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ error: 'expired_token' }, 400));

    const result = await pollForToken({
      tokenUrl: 'https://example.com/oauth/token',
      clientId: 'x',
      deviceCode: 'd',
      fetchImpl,
    });

    expect(result.status).toBe('error');
    if (result.status === 'error') expect(result.error).toBe('expired_token');
  });

  it('returns error when response body is not JSON', async () => {
    const fetchImpl = vi.fn(async () => new Response('<html>oops</html>', { status: 502 }));

    const result = await pollForToken({
      tokenUrl: 'https://example.com/oauth/token',
      clientId: 'x',
      deviceCode: 'd',
      fetchImpl,
    });

    expect(result.status).toBe('error');
  });
});

describe('refreshAccessToken', () => {
  it('POSTs refresh_token grant and returns the new token', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({
        access_token: 'new-at',
        expires_in: 3600,
        refresh_token: 'rotated-rt',
      })
    );

    const result = await refreshAccessToken({
      tokenUrl: 'https://example.com/oauth/token',
      clientId: 'codex-cli',
      refreshToken: 'old-rt',
      fetchImpl,
    });

    expect(result.accessToken).toBe('new-at');
    expect(result.refreshToken).toBe('rotated-rt');
    expect(result.expiresIn).toBe(3600);

    const body = new URLSearchParams((fetchImpl.mock.calls[0]![1] as RequestInit).body as string);
    expect(body.get('grant_type')).toBe('refresh_token');
    expect(body.get('refresh_token')).toBe('old-rt');
    expect(body.get('client_id')).toBe('codex-cli');
  });

  it('throws on non-2xx response', async () => {
    const fetchImpl = vi.fn(
      async () => new Response('invalid_grant', { status: 400, statusText: 'Bad Request' })
    );

    await expect(
      refreshAccessToken({
        tokenUrl: 'https://example.com/oauth/token',
        clientId: 'x',
        refreshToken: 'bad',
        fetchImpl,
      })
    ).rejects.toThrow(/400/);
  });

  it('throws when response lacks access_token', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ token_type: 'Bearer' }));

    await expect(
      refreshAccessToken({
        tokenUrl: 'https://example.com/oauth/token',
        clientId: 'x',
        refreshToken: 'rt',
        fetchImpl,
      })
    ).rejects.toThrow(/access_token/);
  });
});

describe('device authorization response validation', () => {
  const valid = {
    device_code: 'device',
    user_code: 'CODE',
    verification_uri: 'https://example.test/verify',
    expires_in: 300,
    interval: 0.5,
  };
  const start = (body: unknown) =>
    startDeviceAuthorization({
      deviceCodeUrl: 'https://example.test/device',
      clientId: 'client',
      fetchImpl: vi.fn(async () => jsonResponse(body)),
    });

  it('keeps a valid response and ignores unrelated provider metadata', async () => {
    expect(await start({ ...valid, extension: { retainedByProvider: true } })).toEqual({
      deviceCode: 'device',
      userCode: 'CODE',
      verificationUri: valid.verification_uri,
      expiresIn: 300,
      interval: 0.5,
    });
  });
  it('keeps the existing omitted timing defaults', async () => {
    const { expires_in: _expiry, interval: _interval, ...minimal } = valid;
    expect(await start(minimal)).toMatchObject({ expiresIn: 900, interval: 5 });
  });
  it('keeps the verification_url alias', async () => {
    const { verification_uri, ...rest } = valid;
    expect(await start({ ...rest, verification_url: verification_uri })).toMatchObject({
      verificationUri: verification_uri,
    });
  });
  it.each([{ body: null }, { body: [] }, { body: 'not-an-object' }])(
    'rejects a non-object response $body with a contract error',
    async ({ body }) => {
      await expect(start(body)).rejects.toThrow(/Malformed device-code response/);
    }
  );
  it.each([
    { device_code: '' },
    { device_code: '   ' },
    { user_code: '' },
    { user_code: '\t' },
    { verification_uri: 42 },
    { verification_uri: {} },
    { verification_uri: '' },
    { verification_uri: '/relative' },
    { expires_in: 0 },
    { expires_in: -1 },
    { expires_in: null },
    { expires_in: '300' },
    { expires_in: 1.25 },
    { expires_in: 1e13 },
    { interval: 0 },
    { interval: -5 },
    { interval: '5' },
  ])('rejects malformed device fields %j', async (patch) => {
    await expect(start({ ...valid, ...patch })).rejects.toThrow(/Malformed device-code response/);
  });
});

describe('OAuth token response validation', () => {
  const poll = (body: unknown, status = 200) =>
    pollForToken({
      tokenUrl: 'https://example.test/token',
      clientId: 'client',
      deviceCode: 'device',
      fetchImpl: vi.fn(async () => jsonResponse(body, status)),
    });
  const refresh = (body: unknown) =>
    refreshAccessToken({
      tokenUrl: 'https://example.test/token',
      clientId: 'client',
      refreshToken: 'old-refresh',
      fetchImpl: vi.fn(async () => jsonResponse(body)),
    });
  it('keeps a valid token with no expiry and unknown provider fields', async () => {
    expect(await refresh({ access_token: 'token', extra: true })).toMatchObject({
      accessToken: 'token',
    });
    expect(await poll({ access_token: 'token' })).toMatchObject({
      status: 'success',
      token: { accessToken: 'token' },
    });
  });
  it('preserves an explicit zero expiry for immediate expiration', async () => {
    expect(await refresh({ access_token: 'token', expires_in: 0 })).toMatchObject({ expiresIn: 0 });
  });
  it('preserves the pending and terminal string error controls', async () => {
    expect(await poll({ error: 'authorization_pending' }, 400)).toEqual({
      status: 'pending',
      error: 'authorization_pending',
    });
    expect(await poll({ error: 'access_denied', error_description: 'declined' }, 400)).toEqual({
      status: 'error',
      error: 'access_denied',
      description: 'declined',
    });
  });
  it.each(
    [
      null,
      [],
      'not-an-object',
      {},
      { access_token: '' },
      { access_token: '  ' },
      { access_token: 42 },
      { access_token: 'token', expires_in: -1 },
      { access_token: 'token', expires_in: '3600' },
      { access_token: 'token', expires_in: null },
      { access_token: 'token', expires_in: 1.25 },
      { access_token: 'token', expires_in: 1e13 },
    ].map((body) => ({ body }))
  )('rejects a malformed token body $body consistently for poll and refresh', async ({ body }) => {
    await expect(poll(body)).resolves.toMatchObject({ status: 'error', error: 'invalid_response' });
    await expect(refresh(body)).rejects.toThrow(/Malformed token response/);
  });
  it('does not return object-valued provider errors through the typed result', async () => {
    expect(await poll({ error: { code: 'bad' }, error_description: { text: 'bad' } }, 400)).toEqual(
      {
        status: 'error',
        error: 'http_400',
        description: undefined,
      }
    );
  });
});

describe('OAuth request lifetime', () => {
  interface RequestFixtureOptions {
    fetchImpl: typeof fetch;
    signal?: AbortSignal;
    timeoutMs?: number;
  }
  const operations = [
    {
      name: 'start',
      body: {
        device_code: 'device',
        user_code: 'CODE',
        verification_uri: 'https://example.test/verify',
        expires_in: 300,
        interval: 5,
      },
      expected: { deviceCode: 'device' },
      run: (options: RequestFixtureOptions) =>
        startDeviceAuthorization({
          ...options,
          deviceCodeUrl: 'https://example.test/device',
          clientId: 'client',
        }),
    },
    {
      name: 'poll',
      body: { access_token: 'token' },
      expected: { status: 'success' },
      run: (options: RequestFixtureOptions) =>
        pollForToken({
          ...options,
          tokenUrl: 'https://example.test/token',
          clientId: 'client',
          deviceCode: 'device',
        }),
    },
    {
      name: 'refresh',
      body: { access_token: 'token' },
      expected: { accessToken: 'token' },
      run: (options: RequestFixtureOptions) =>
        refreshAccessToken({
          ...options,
          tokenUrl: 'https://example.test/token',
          clientId: 'client',
          refreshToken: 'refresh',
        }),
    },
  ];
  function gate<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((r) => {
      resolve = r;
    });
    return { promise, resolve };
  }
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  describe.each(operations)('$name', ({ run, body, expected }) => {
    it('preserves the normal response control and releases deadline resources', async () => {
      const controller = new AbortController();
      const value = await run({
        fetchImpl: vi.fn(async () => jsonResponse(body)),
        signal: controller.signal,
      });
      expect(value).toMatchObject(expected);
      expect(vi.getTimerCount()).toBe(0);
      expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0);
    });
    it('preserves a transport rejection and releases deadline resources', async () => {
      const offline = new Error('offline');
      const controller = new AbortController();
      await expect(
        run({
          signal: controller.signal,
          fetchImpl: vi.fn(async () => {
            throw offline;
          }),
        })
      ).rejects.toBe(offline);
      expect(vi.getTimerCount()).toBe(0);
      expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0);
    });
    it('honors an already aborted caller without contacting the provider', async () => {
      const controller = new AbortController();
      const reason = new DOMException('cancelled', 'AbortError');
      controller.abort(reason);
      const fetchImpl = vi.fn(async () => jsonResponse(body));
      const result = await run({ fetchImpl, signal: controller.signal }).then(
        () => 'resolved',
        (error) => error
      );
      expect(result).toBe(reason);
      expect(fetchImpl).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
    });
    it('honors in-flight caller cancellation even if a custom fetch settles later', async () => {
      const response = gate<Response>();
      const controller = new AbortController();
      const reason = new DOMException('cancelled', 'AbortError');
      let outcome: unknown = 'waiting';
      let requestSignal: AbortSignal | null | undefined;
      const fetchImpl = vi.fn((_input: string | URL | Request, init?: RequestInit) => {
        requestSignal = init?.signal;
        return response.promise;
      });
      const pending = run({ fetchImpl, signal: controller.signal }).then(
        () => {
          outcome = 'resolved';
        },
        (error) => {
          outcome = error;
        }
      );
      controller.abort(reason);
      await vi.advanceTimersByTimeAsync(0);
      const atAbort = outcome;
      response.resolve(jsonResponse(body));
      await pending;
      expect(atAbort).toBe(reason);
      expect(requestSignal?.aborted).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
    });
    it('bounds an unresponsive request with the default thirty second deadline', async () => {
      const response = gate<Response>();
      let outcome = 'waiting';
      const pending = run({ fetchImpl: vi.fn(() => response.promise) }).then(
        () => {
          outcome = 'resolved';
        },
        (error) => {
          outcome = error.name;
        }
      );
      await vi.advanceTimersByTimeAsync(30_000);
      const atDeadline = outcome;
      response.resolve(jsonResponse(body));
      await pending;
      expect(atDeadline).toBe('TimeoutError');
      expect(vi.getTimerCount()).toBe(0);
    });
    it('uses the caller deadline and aborts the provider transport', async () => {
      const response = gate<Response>();
      const controller = new AbortController();
      let requestSignal: AbortSignal | null | undefined;
      let outcome = 'waiting';
      const fetchImpl = vi.fn((_input: string | URL | Request, init?: RequestInit) => {
        requestSignal = init?.signal;
        return response.promise;
      });
      const pending = run({ fetchImpl, timeoutMs: 40, signal: controller.signal }).then(
        () => {
          outcome = 'resolved';
        },
        (error) => {
          outcome = error.name;
        }
      );
      await vi.advanceTimersByTimeAsync(39);
      expect(outcome).toBe('waiting');
      await vi.advanceTimersByTimeAsync(1);
      const atDeadline = outcome;
      response.resolve(jsonResponse(body));
      await pending;
      expect(atDeadline).toBe('TimeoutError');
      expect(requestSignal?.aborted).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
      expect(controller.signal.aborted).toBe(false);
      expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0);
    });
    it('keeps the deadline active while a successful HTTP response body is stalled', async () => {
      let streamController!: ReadableStreamDefaultController<Uint8Array>;
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          streamController = controller;
        },
      });
      const response = new Response(stream, { headers: { 'content-type': 'application/json' } });
      let outcome = 'waiting';
      const pending = run({ fetchImpl: vi.fn(async () => response), timeoutMs: 40 }).then(
        () => {
          outcome = 'resolved';
        },
        (error) => {
          outcome = error.name;
        }
      );
      await vi.advanceTimersByTimeAsync(40);
      const atDeadline = outcome;
      streamController.enqueue(new TextEncoder().encode(JSON.stringify(body)));
      streamController.close();
      await pending;
      expect(atDeadline).toBe('TimeoutError');
      expect(vi.getTimerCount()).toBe(0);
    });
  });
  it.each([0, -1, NaN, 2_147_483_648])(
    'rejects invalid timeoutMs %s before HTTP I/O',
    async (timeoutMs) => {
      const fetchImpl = vi.fn(async () => jsonResponse(operations[0]!.body));
      await expect(operations[0]!.run({ fetchImpl, timeoutMs })).rejects.toThrow(/timeoutMs/);
      expect(fetchImpl).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
    }
  );
});
