/**
 * Audit Middleware Tests
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Hono } from 'hono';

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

const { mockLogAudit, mockHasAuditService, mockGetAuditService } = vi.hoisted(() => ({
  mockLogAudit: vi.fn(),
  mockHasAuditService: vi.fn(),
  mockGetAuditService: vi.fn(),
}));

vi.mock('@ownpilot/core/services', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    hasAuditService: mockHasAuditService,
    getAuditService: mockGetAuditService,
  };
});

import { auditMiddleware } from './audit.js';

// ---------------------------------------------------------------------------
// App setup
// ---------------------------------------------------------------------------

function createApp(userId?: string) {
  const app = new Hono();
  if (userId) {
    app.use('*', async (c, next) => {
      c.set('userId', userId);
      await next();
    });
  }
  app.use('*', auditMiddleware);
  app.get('/test', (c) => c.json({ ok: true }));
  app.get('/health', (c) => c.json({ ok: true }));
  app.get('/api/v1/health', (c) => c.json({ ok: true }));
  return app;
}

const savedEnv = process.env.TRUSTED_PROXY;
const savedProxyIps = process.env.TRUSTED_PROXY_IPS;

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('auditMiddleware', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.TRUSTED_PROXY;

    // Default: audit service IS registered
    mockHasAuditService.mockReturnValue(true);
    mockGetAuditService.mockReturnValue({ logAudit: mockLogAudit });
  });

  afterEach(() => {
    if (savedEnv !== undefined) process.env.TRUSTED_PROXY = savedEnv;
    else delete process.env.TRUSTED_PROXY;
    if (savedProxyIps !== undefined) process.env.TRUSTED_PROXY_IPS = savedProxyIps;
    else delete process.env.TRUSTED_PROXY_IPS;
  });

  it('calls audit.logAudit for a normal request', async () => {
    const app = createApp('user-1');
    await app.request('/test');
    expect(mockLogAudit).toHaveBeenCalledOnce();
    expect(mockLogAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'user-1',
        action: 'GET /test',
        resource: 'api',
        resourceId: '/test',
      })
    );
  });

  it('skips audit when audit service is not yet registered', async () => {
    mockHasAuditService.mockReturnValue(false);
    const app = createApp();
    await app.request('/test');
    expect(mockLogAudit).not.toHaveBeenCalled();
  });

  it('skips audit for /health path', async () => {
    const app = createApp();
    await app.request('/health');
    expect(mockLogAudit).not.toHaveBeenCalled();
  });

  it('skips audit for /api/v1/health path', async () => {
    const app = createApp();
    await app.request('/api/v1/health');
    expect(mockLogAudit).not.toHaveBeenCalled();
  });

  it('includes method, path, status, durationMs in details', async () => {
    const app = createApp();
    await app.request('/test');
    expect(mockLogAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        details: expect.objectContaining({
          method: 'GET',
          path: '/test',
          status: 200,
          durationMs: expect.any(Number),
        }),
      })
    );
  });

  it('uses "default" when no userId in context', async () => {
    const app = createApp(); // no userId middleware
    await app.request('/test');
    expect(mockLogAudit).toHaveBeenCalledWith(expect.objectContaining({ userId: 'default' }));
  });

  it('uses ip="direct" when TRUSTED_PROXY is not set', async () => {
    const app = createApp('user-1');
    await app.request('/test');
    expect(mockLogAudit).toHaveBeenCalledWith(expect.objectContaining({ ip: 'direct' }));
  });

  // F140: the audited IP comes from the shared proxy-aware resolver
  // (utils/client-ip.ts), which reads TRUSTED_PROXY / TRUSTED_PROXY_IPS at module
  // load — so each case reloads the middleware under its own env.
  async function appUnderProxyEnv(trustedProxy?: string, trustedProxyIps?: string) {
    vi.resetModules();
    if (trustedProxy === undefined) delete process.env.TRUSTED_PROXY;
    else process.env.TRUSTED_PROXY = trustedProxy;
    if (trustedProxyIps === undefined) delete process.env.TRUSTED_PROXY_IPS;
    else process.env.TRUSTED_PROXY_IPS = trustedProxyIps;
    const { auditMiddleware: reloaded } = await import('./audit.js');
    const app = new Hono();
    app.use('*', reloaded);
    app.get('/test', (c) => c.json({ ok: true }));
    return app;
  }

  it('records the proxy-appended (last) x-forwarded-for entry, not the client-claimed first one', async () => {
    const app = await appUnderProxyEnv('true', '10.0.0.1');
    await app.request('/test', {
      headers: { 'x-forwarded-for': '6.6.6.6, 192.168.1.1' },
    });
    expect(mockLogAudit).toHaveBeenCalledWith(expect.objectContaining({ ip: '192.168.1.1' }));
  });

  it('ignores forwarding headers when TRUSTED_PROXY=true but TRUSTED_PROXY_IPS is unset', async () => {
    const app = await appUnderProxyEnv('true');
    await app.request('/test', {
      headers: { 'x-forwarded-for': '6.6.6.6', 'x-real-ip': '7.7.7.7' },
    });
    expect(mockLogAudit).toHaveBeenCalledWith(expect.objectContaining({ ip: 'direct' }));
  });

  it('uses x-real-ip when the proxy is configured and no x-forwarded-for', async () => {
    const app = await appUnderProxyEnv('true', '10.0.0.1');
    await app.request('/test', {
      headers: { 'x-real-ip': '10.0.0.5' },
    });
    expect(mockLogAudit).toHaveBeenCalledWith(expect.objectContaining({ ip: '10.0.0.5' }));
  });

  it('uses "direct" when the proxy is configured but no IP headers', async () => {
    const app = await appUnderProxyEnv('true', '10.0.0.1');
    await app.request('/test');
    expect(mockLogAudit).toHaveBeenCalledWith(expect.objectContaining({ ip: 'direct' }));
  });

  it('names the route that answered, and one name for all that is not found', async () => {
    const app = new Hono();
    const agents = new Hono();
    agents.use('*', async (_c, next) => next());
    agents.get('/:id', (c) => c.json({ ok: true }));
    app.use('/api/*', auditMiddleware);
    app.route('/api/v1/agents', agents);
    const routes = async (path: string) => {
      mockLogAudit.mockClear();
      await app.request(path);
      return mockLogAudit.mock.calls[0]![0].details.route;
    };
    expect(await routes('/api/v1/agents/42')).toBe('/api/v1/agents/:id');
    expect(await routes('/api/v1/agents/42/nothing')).toBe('/api/*');
    expect(await routes('/api/wp-admin.php')).toBe('/api/*');
  });

  // F142: only read-only health probes are excluded; operator mutations mounted
  // on the health router must still leave an audit row.
  it('audits mutating requests under /api/v1/health', async () => {
    const app = new Hono();
    app.use('*', auditMiddleware);
    app.post('/api/v1/health/sandbox/reset', (c) => c.json({ ok: true }));
    app.post('/api/v1/health/sandbox/pull-images', (c) => c.json({ ok: true }));
    await app.request('/api/v1/health/sandbox/reset', { method: 'POST' });
    await app.request('/api/v1/health/sandbox/pull-images', { method: 'POST' });
    expect(mockLogAudit).toHaveBeenCalledTimes(2);
    expect(mockLogAudit).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'POST /api/v1/health/sandbox/reset' })
    );
  });
});
