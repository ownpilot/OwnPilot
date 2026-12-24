import { afterEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';

vi.hoisted(() => {
  delete process.env.TRUSTED_PROXY;
  delete process.env.TRUSTED_PROXY_IPS;
});

import {
  createRateLimitMiddleware,
  createSlidingWindowRateLimiter,
  stopAllRateLimiters,
} from './rate-limit.js';

const originalHost = process.env.HOST;

function createApp(
  middleware:
    ReturnType<typeof createRateLimitMiddleware> | ReturnType<typeof createSlidingWindowRateLimiter>
) {
  const app = new Hono();
  app.use('*', middleware);
  app.get('/test', (c) => c.json({ ok: true }));
  return app;
}

afterEach(() => {
  stopAllRateLimiters();
  if (originalHost === undefined) {
    delete process.env.HOST;
  } else {
    process.env.HOST = originalHost;
  }
});

describe.each([
  ['fixed window', createRateLimitMiddleware],
  ['sliding window', createSlidingWindowRateLimiter],
] as const)('%s direct-client handling', (_name, createLimiter) => {
  it('applies a shared rate limit when the gateway is network-exposed', async () => {
    process.env.HOST = '0.0.0.0';
    const app = createApp(
      createLimiter({
        windowMs: 60_000,
        maxRequests: 1,
        burstLimit: 1,
      })
    );

    expect((await app.request('/test')).status).toBe(200);
    const blocked = await app.request('/test');

    expect(blocked.status).toBe(429);
    expect(blocked.headers.get('X-RateLimit-Limit')).toBe('1');
  });

  it('keeps direct local development traffic exempt on a loopback bind', async () => {
    process.env.HOST = '127.0.0.1';
    const app = createApp(
      createLimiter({
        windowMs: 60_000,
        maxRequests: 1,
        burstLimit: 1,
      })
    );

    for (let i = 0; i < 3; i++) {
      const response = await app.request('/test');
      expect(response.status).toBe(200);
      expect(response.headers.get('X-RateLimit-Limit')).toBeNull();
    }
  });

  // F141: the CLI binds 0.0.0.0 through config.host without setting HOST, so
  // HOST alone cannot prove a loopback bind. When @hono/node-server exposes the
  // socket peer, only genuine loopback peers are exempt.
  const nodeBindings = (remoteAddress: string) => ({
    incoming: { socket: { remoteAddress } },
    outgoing: {},
  });

  it('limits a remote socket peer even when HOST is unset (CLI 0.0.0.0 bind)', async () => {
    delete process.env.HOST;
    const app = createApp(createLimiter({ windowMs: 60_000, maxRequests: 1, burstLimit: 1 }));
    const fetchRemote = () => app.fetch(new Request('http://gw/test'), nodeBindings('203.0.113.5'));

    expect((await fetchRemote()).status).toBe(200);
    expect((await fetchRemote()).status).toBe(429);
  });

  it('keeps a loopback socket peer exempt when HOST is unset', async () => {
    delete process.env.HOST;
    const app = createApp(createLimiter({ windowMs: 60_000, maxRequests: 1, burstLimit: 1 }));

    for (const peer of ['127.0.0.1', '::1', '::ffff:127.0.0.1', '127.0.0.1', '::1']) {
      const response = await app.fetch(new Request('http://gw/test'), nodeBindings(peer));
      expect(response.status).toBe(200);
      expect(response.headers.get('X-RateLimit-Limit')).toBeNull();
    }
  });
});
