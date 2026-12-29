/**
 * A client with a valid API key gets as far as the browser of the owner does.
 *
 * The real app with its real authentication: a route that checks once more, and
 * knows only the cookie of the browser, answers such a client with a 401.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { Hono } from 'hono';
import { SignJWT } from 'jose';

vi.mock('./services/voice-service.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getVoiceService: () => ({
    getConfig: async () => ({ available: false, provider: null, voices: [] }),
    getDiagnostics: async () => ({}),
    isAvailable: async () => false,
  }),
}));

vi.mock('@ownpilot/core/services', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getDatabaseService: () => ({ getRecord: async () => null }),
}));

vi.mock('./services/ui-session.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  isPasswordConfigured: () => true,
}));

const KEY = 'the-key-of-the-owner';

const ROUTES: Array<[string, string, number]> = [
  ['GET', '/voice/config', 200],
  ['GET', '/voice/status', 200],
  ['GET', '/voice/voices', 200],
  ['GET', '/voice/diagnostics', 200],
  ['POST', '/voice/transcribe', 503],
  ['POST', '/voice/synthesize', 503],
  ['GET', '/custom-data/records/r1', 404],
  ['PUT', '/custom-data/records/r1', 404],
  ['DELETE', '/custom-data/records/r1', 404],
  ['GET', '/health/tool-dependencies', 200],
];

let app: Hono;

beforeAll(async () => {
  const { createApp } = await import('./app.js');
  app = createApp({ host: '0.0.0.0', auth: { type: 'api-key', apiKeys: [KEY] } }) as never;
}, 60_000);

function call(method: string, path: string, headers: Record<string, string> = {}) {
  return app.request(`/api/v1${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    ...(method === 'GET' ? {} : { body: JSON.stringify({ text: 'hello', data: { a: 1 } }) }),
  });
}

describe('a client with an API key', () => {
  it.each(ROUTES)('%s %s answers the right key', async (method, path, status) => {
    expect((await call(method, path, { Authorization: `Bearer ${KEY}` })).status).toBe(status);
  });

  it.each(ROUTES)('%s %s refuses no key and a wrong one', async (method, path) => {
    expect((await call(method, path)).status).toBe(401);
    expect((await call(method, path, { 'X-API-Key': 'wrong' })).status).toBe(403);
  });

  it('lets in a client with a JWT as well', async () => {
    const jwtSecret = 'a-secret-for-this-test-only-'.repeat(3);
    const { createApp } = await import('./app.js');
    const jwtApp = createApp({ host: '0.0.0.0', auth: { type: 'jwt', jwtSecret } });
    const token = await new SignJWT({ sub: 'owner' })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuedAt()
      .setExpirationTime('1h')
      .sign(new TextEncoder().encode(jwtSecret));

    for (const path of ['/voice/config', '/health/tool-dependencies']) {
      const url = `/api/v1${path}`;
      const headers = { Authorization: `Bearer ${token}` };
      expect((await jwtApp.request(url, { headers })).status).toBe(200);
      expect((await jwtApp.request(url)).status).toBe(401);
    }
  });

  it('keeps the diagnostics closed on the public health address', async () => {
    const response = await app.request('/health/tool-dependencies', {
      headers: { Authorization: `Bearer ${KEY}` },
    });
    expect(response.status).toBe(401);
  });
});
