import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Hono } from 'hono';
import { createUiSessionMiddleware, uiSessionMiddleware } from './ui-session.js';
import { requestId } from './request-id.js';
import { createAuthMiddleware } from './auth.js';

// Mock the ui-session service
vi.mock('../services/ui-session.js', () => ({
  validateSession: vi.fn(() => false),
  isPasswordConfigured: vi.fn(() => false),
}));

// Mock helpers (for apiError)
vi.mock('../routes/helpers.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../routes/helpers.js')>();
  return { ...original };
});

import { validateSession, isPasswordConfigured } from '../services/ui-session.js';

const mockValidateSession = vi.mocked(validateSession);
const mockIsPasswordConfigured = vi.mocked(isPasswordConfigured);

describe('UI Session Middleware', () => {
  function createApp() {
    const app = new Hono();
    app.use('*', requestId);
    app.use('/api/v1/*', uiSessionMiddleware);

    // Test routes
    app.get('/api/v1/test', (c) => c.json({ ok: true, session: c.get('sessionAuthenticated') }));
    app.post('/api/v1/test', (c) => c.json({ ok: true, session: c.get('sessionAuthenticated') }));
    app.get('/api/v1/auth/status', (c) => c.json({ ok: true, path: 'status' }));
    app.post('/api/v1/auth/login', (c) => c.json({ ok: true, path: 'login' }));
    app.post('/api/v1/auth/password', (c) =>
      c.json({ ok: true, session: c.get('sessionAuthenticated') })
    );
    app.post('/api/v1/auth/logout', (c) =>
      c.json({ ok: true, session: c.get('sessionAuthenticated') })
    );
    app.get('/api/v1/auth/sessions', (c) =>
      c.json({ ok: true, session: c.get('sessionAuthenticated') })
    );
    app.post('/api/v1/mcp/serve', (c) =>
      c.json({ ok: true, session: c.get('sessionAuthenticated') })
    );
    return app;
  }

  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.CORS_ORIGINS;
    mockValidateSession.mockReturnValue(false);
    mockIsPasswordConfigured.mockReturnValue(false);
  });

  it.each([
    ['a local server', true, false, false],
    ['a server on the network', false, false, true],
    ['a server on the network with a password', false, true, false],
  ])('%s: tells /auth/status if a first password is needed', async (_name, local, set, needed) => {
    mockIsPasswordConfigured.mockReturnValue(set);
    const app = new Hono();
    app.use('/api/*', createUiSessionMiddleware({ allowImplicitOwnerWithoutPassword: local }));
    app.get('/api/v1/auth/status', (c) => c.json({ needed: c.get('setupRequired') }));
    expect(await (await app.request('/api/v1/auth/status')).json()).toEqual({ needed });
  });

  // ── Auth-own paths (bypass API auth) ────────────────────────────

  describe('auth paths', () => {
    it('passes through /auth/status and sets sessionAuthenticated', async () => {
      const app = createApp();
      const res = await app.request('/api/v1/auth/status');
      expect(res.status).toBe(200);
      // These endpoints manage their own auth — sessionAuthenticated is set
      // so the API auth middleware (api-key/jwt) is skipped
    });

    it('passes through /auth/login and sets sessionAuthenticated', async () => {
      const app = createApp();
      const res = await app.request('/api/v1/auth/login', { method: 'POST' });
      expect(res.status).toBe(200);
    });

    it('passes through /auth/password (first-time setup)', async () => {
      const app = createApp();
      const res = await app.request('/api/v1/auth/password', { method: 'POST' });
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.session).toBe(true);
    });

    it('passes through /auth/logout', async () => {
      const app = createApp();
      const res = await app.request('/api/v1/auth/logout', { method: 'POST' });
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.session).toBe(true);
    });

    it('passes through /auth/sessions', async () => {
      const app = createApp();
      const res = await app.request('/api/v1/auth/sessions');
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.session).toBe(true);
    });
  });

  // ── MCP serve requires auth ──────────────────────────────────────

  describe('MCP serve endpoint', () => {
    it('returns 401 for /mcp/serve when password is set and no auth', async () => {
      mockIsPasswordConfigured.mockReturnValue(true);
      const app = createApp();

      const res = await app.request('/api/v1/mcp/serve', { method: 'POST' });
      expect(res.status).toBe(401);
    });

    it('passes through /mcp/serve with valid session token', async () => {
      mockIsPasswordConfigured.mockReturnValue(true);
      mockValidateSession.mockReturnValue(true);
      const app = createApp();

      const res = await app.request('/api/v1/mcp/serve', {
        method: 'POST',
        headers: { 'X-Session-Token': 'valid-mcp-token' },
      });
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.session).toBe(true);
      // Regression: the header (MCP transport) validates as an 'mcp' session;
      // the cookie path requires a 'ui' session, so a leaked MCP token from
      // .mcp.json cannot be replayed as a browser session.
      expect(mockValidateSession).toHaveBeenCalledWith('valid-mcp-token', 'mcp');
    });

    it('passes through /mcp/serve with Authorization header', async () => {
      mockIsPasswordConfigured.mockReturnValue(true);
      const app = createApp();

      const res = await app.request('/api/v1/mcp/serve', {
        method: 'POST',
        headers: { Authorization: 'Bearer some-key' },
      });
      expect(res.status).toBe(200);
    });
  });

  // ── Valid session ───────────────────────────────────────────────

  describe('valid session', () => {
    it('does not accept X-Session-Token on normal UI API paths', async () => {
      mockIsPasswordConfigured.mockReturnValue(true);
      mockValidateSession.mockReturnValue(true);
      const app = createApp();

      const res = await app.request('/api/v1/test', {
        headers: { 'X-Session-Token': 'valid-token' },
      });
      expect(res.status).toBe(401);
      expect(mockValidateSession).not.toHaveBeenCalled();
    });

    it('sets sessionAuthenticated on valid session cookie', async () => {
      mockValidateSession.mockReturnValue(true);
      const app = createApp();

      const res = await app.request('/api/v1/test', {
        headers: { Cookie: 'ownpilot_ui_session=valid-token' },
      });
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.session).toBe(true);
      expect(mockValidateSession).toHaveBeenCalledWith('valid-token', 'ui');
    });

    it('rejects unsafe cookie-authenticated requests without Origin or Referer', async () => {
      mockValidateSession.mockReturnValue(true);
      const app = createApp();

      const res = await app.request('/api/v1/test', {
        method: 'POST',
        headers: { Cookie: 'ownpilot_ui_session=valid-token' },
      });

      expect(res.status).toBe(403);
    });

    it('rejects unsafe cookie-authenticated requests with a malformed Referer', async () => {
      mockValidateSession.mockReturnValue(true);
      const app = createApp();

      const res = await app.request('/api/v1/test', {
        method: 'POST',
        headers: {
          Cookie: 'ownpilot_ui_session=valid-token',
          Referer: 'not-a-valid-url',
        },
      });

      expect(res.status).toBe(403);
    });

    it('allows unsafe cookie-authenticated requests from the same origin', async () => {
      mockValidateSession.mockReturnValue(true);
      const app = createApp();

      const res = await app.request('http://localhost/api/v1/test', {
        method: 'POST',
        headers: {
          Cookie: 'ownpilot_ui_session=valid-token',
          Origin: 'http://localhost',
        },
      });

      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.session).toBe(true);
    });

    it('allows unsafe cookie-authenticated requests from configured CORS origins', async () => {
      process.env.CORS_ORIGINS = 'http://localhost:8199';
      mockValidateSession.mockReturnValue(true);
      const app = createApp();

      try {
        const res = await app.request('http://localhost:8080/api/v1/test', {
          method: 'POST',
          headers: {
            Cookie: 'ownpilot_ui_session=valid-token',
            Origin: 'http://localhost:8199',
          },
        });

        expect(res.status).toBe(200);
      } finally {
        delete process.env.CORS_ORIGINS;
      }
    });

    it('does not accept header-token authenticated unsafe requests on normal UI API paths', async () => {
      mockIsPasswordConfigured.mockReturnValue(true);
      mockValidateSession.mockReturnValue(true);
      const app = createApp();

      const res = await app.request('/api/v1/test', {
        method: 'POST',
        headers: { 'X-Session-Token': 'valid-token' },
      });

      expect(res.status).toBe(401);
      expect(mockValidateSession).not.toHaveBeenCalled();
    });
  });

  // ── No password configured ─────────────────────────────────────

  describe('no password configured', () => {
    it('passes through when no password is set', async () => {
      mockIsPasswordConfigured.mockReturnValue(false);
      const app = createApp();

      const res = await app.request('/api/v1/test');
      expect(res.status).toBe(200);
    });

    it('does not authenticate the implicit owner when API auth must be enforced', async () => {
      mockIsPasswordConfigured.mockReturnValue(false);
      const app = new Hono();
      app.use('*', requestId);
      app.use('/api/v1/*', createUiSessionMiddleware({ allowImplicitOwnerWithoutPassword: false }));
      app.use(
        '/api/v1/*',
        createAuthMiddleware({ type: 'api-key', apiKeys: ['configured-secret'] })
      );
      app.get('/api/v1/test', (c) =>
        c.json({
          session: c.get('sessionAuthenticated'),
          userId: c.get('userId'),
        })
      );

      const unauthenticated = await app.request('/api/v1/test');
      expect(unauthenticated.status).toBe(401);

      const authenticated = await app.request('/api/v1/test', {
        headers: { 'X-API-Key': 'configured-secret' },
      });
      expect(authenticated.status).toBe(200);
      expect(await authenticated.json()).toEqual({
        userId: 'apikey:configur...',
      });
    });
  });

  // ── Password configured, no session ────────────────────────────

  describe('password configured, no session', () => {
    it('returns 401 when password is set and no auth headers', async () => {
      mockIsPasswordConfigured.mockReturnValue(true);
      const app = createApp();

      const res = await app.request('/api/v1/test');
      expect(res.status).toBe(401);
    });

    it('passes through when Authorization header is present', async () => {
      mockIsPasswordConfigured.mockReturnValue(true);
      const app = createApp();

      const res = await app.request('/api/v1/test', {
        headers: { Authorization: 'Bearer some-key' },
      });
      expect(res.status).toBe(200);
    });

    it('passes through when X-API-Key header is present', async () => {
      mockIsPasswordConfigured.mockReturnValue(true);
      const app = createApp();

      const res = await app.request('/api/v1/test', {
        headers: { 'X-API-Key': 'some-key' },
      });
      expect(res.status).toBe(200);
    });

    it('returns 401 with invalid session token and no API auth', async () => {
      mockIsPasswordConfigured.mockReturnValue(true);
      mockValidateSession.mockReturnValue(false);
      const app = createApp();

      const res = await app.request('/api/v1/test', {
        headers: { 'X-Session-Token': 'invalid-token' },
      });
      expect(res.status).toBe(401);
    });

    it('does not accept an auth header in place of the password when no API auth runs', async () => {
      // Regression: with AUTH_TYPE=none no API auth middleware validates the
      // header, so any `Authorization: Bearer x` skipped the UI password.
      mockIsPasswordConfigured.mockReturnValue(true);
      const app = new Hono();
      app.use('/api/v1/*', createUiSessionMiddleware({ apiAuthEnabled: false }));
      app.get('/api/v1/test', (c) => c.json({ ok: true }));
      app.post('/api/v1/auth/login', (c) => c.json({ ok: true }));

      for (const headers of [{ Authorization: 'Bearer x' }, { 'X-API-Key': 'x' }]) {
        expect((await app.request('/api/v1/test', { headers })).status).toBe(401);
      }
      // Login stays reachable, and a valid UI session still works.
      expect((await app.request('/api/v1/auth/login', { method: 'POST' })).status).toBe(200);
      mockValidateSession.mockReturnValue(true);
      const res = await app.request('/api/v1/test', {
        headers: { Cookie: 'ownpilot_ui_session=valid-token' },
      });
      expect(res.status).toBe(200);
    });
  });
});
