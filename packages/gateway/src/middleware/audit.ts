/**
 * Audit Middleware
 *
 * Logs every API request through the ServiceRegistry's AuditService.
 * Captures method, path, route template, status, duration, and optional user
 * context.
 *
 * Sampling: deliberately none. Every non-excluded request under `/api/*`
 * produces a row. Sampling reads would cut write volume, but an audit log with
 * holes in it cannot answer "what did this actor touch?", which is the only
 * question it exists to answer. Exclusions are limited to endpoints that carry
 * no security signal and fire on a timer (health probes, metrics scrapes).
 * Records carry both the raw `path` and the matched `route` template so audit
 * queries can group by route without the raw path driving cardinality.
 */

import type { MiddlewareHandler } from 'hono';
import { matchedRoutes, routePath } from 'hono/route';
import { hasAuditService, getAuditService } from '@ownpilot/core/services';
import { recordHttpRequest } from '../services/metric/service.js';
import { getClientIp } from '../utils/client-ip.js';

/**
 * Hono middleware that logs each request via AuditService.logAudit().
 * Skipped when AuditService is not yet initialized (e.g. during tests).
 */
export const auditMiddleware: MiddlewareHandler = async (c, next) => {
  const start = Date.now();

  await next();

  // Skip if audit service not yet registered (early startup, tests)
  if (!hasAuditService()) return;
  const audit = getAuditService();

  const method = c.req.method;
  const path = c.req.path;
  const status = c.res.status;
  const durationMs = Date.now() - start;

  // The matched route template (`/api/v1/agents/:id`), not the raw URL.
  //
  // `routePath(c)` would name this middleware (`/api/*`), so take the first match
  // that is not a middleware (those have the method ALL). Without one it is a 404,
  // which counts under the pattern of this middleware: the number of series depends
  // on the registered routes, not on the URLs that somebody tries.
  const routeTemplate =
    matchedRoutes(c).find((route) => route.method !== 'ALL')?.path ?? routePath(c);

  // Skip logging health checks and the metrics scrape endpoint. Without the
  // latter, every Prometheus scrape writes an audit row and counts itself.
  // Only read-only probes are skipped: the health router also hosts operator
  // mutations (POST /sandbox/reset, /sandbox/pull-images) that must be audited.
  const isReadOnly = method === 'GET' || method === 'HEAD' || method === 'OPTIONS';
  if (isReadOnly && (path === '/health' || path.startsWith('/api/v1/health'))) return;
  if (path === '/api/v1/metrics') return;

  // Record metrics
  recordHttpRequest(method, routeTemplate, status, durationMs);

  audit.logAudit({
    userId: c.get('userId') ?? 'default',
    action: `${method} ${path}`,
    resource: 'api',
    resourceId: path,
    // Same resolver as the rate limiter and login throttle: the proxy-appended
    // (last) X-Forwarded-For entry, and only when TRUSTED_PROXY_IPS is set. The
    // first entry is client-claimed and would let callers forge the audited IP.
    ip: getClientIp(c.req),
    details: {
      method,
      path,
      route: routeTemplate,
      status,
      durationMs,
    },
  });
};
