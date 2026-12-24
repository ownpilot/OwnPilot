/**
 * Rate limiting middleware
 * Flexible rate limiter with soft limits and burst support
 */

import { createMiddleware } from 'hono/factory';
import type { Context } from 'hono';
import type { RateLimitConfig } from '../types/index.js';
import { apiError, ERROR_CODES } from '../routes/helpers.js';
import { getLog } from '../services/log.js';
import { RATE_LIMIT_MAX_STORE_SIZE } from '../config/defaults.js';
import { getClientIp as getClientIpShared, isProxyAwareConfigured } from '../utils/client-ip.js';

const log = getLog('RateLimit');
const LOCAL_IPS = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1', 'localhost']);

function isLoopbackBind(): boolean {
  const host = (process.env.HOST ?? '127.0.0.1').trim().toLowerCase();
  return (
    host === 'localhost' || host === '::1' || host === '[::1]' || /^127(?:\.\d{1,3}){3}$/.test(host)
  );
}

/**
 * Socket peer address from the @hono/node-server bindings, or undefined when
 * the request did not arrive through a Node socket (tests, other runtimes).
 */
function socketPeer(c: Context): string | undefined {
  const env = c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined;
  const addr = env?.incoming?.socket?.remoteAddress;
  return typeof addr === 'string' && addr ? addr : undefined;
}

function shouldBypassRateLimit(ip: string, c: Context): boolean {
  if (LOCAL_IPS.has(ip)) return true;
  if (ip !== 'direct' || isProxyAwareConfigured() || !isLoopbackBind()) return false;
  // process.env.HOST is not the bind address for every launcher: the CLI binds
  // 0.0.0.0 via config.host without setting HOST. When the real socket peer is
  // known, only exempt genuine loopback peers so remote clients still share the
  // limited `direct` bucket.
  const peer = socketPeer(c);
  return peer === undefined || peer === '::1' || /^(?:::ffff:)?127\./.test(peer);
}

/**
 * Get client IP for rate limiting.
 * Trusts proxy headers only when both TRUSTED_PROXY=true AND TRUSTED_PROXY_IPS
 * is configured (RATE-003). When the proxy peer allowlist is missing, XFF is
 * ignored and all clients share a single bucket — the safe default.
 */
function getClientIp(c: Context): string {
  return getClientIpShared(c.req);
}

interface RateLimitEntry {
  count: number;
  burstCount: number;
  resetAt: number;
  warned: boolean;
}

/**
 * Track active cleanup intervals for graceful shutdown
 */
const activeIntervals: Set<NodeJS.Timeout> = new Set();

/**
 * Stop all rate limiter cleanup intervals (call on shutdown)
 */
export function stopAllRateLimiters(): void {
  for (const interval of activeIntervals) {
    clearInterval(interval);
  }
  activeIntervals.clear();
}

/**
 * Create rate limiting middleware
 *
 * Features:
 * - Soft limit mode: warns but doesn't block
 * - Burst allowance: allows temporary spikes
 * - Path exclusions: skip certain endpoints
 * - Disabled mode: for development
 */
export function createRateLimitMiddleware(config: RateLimitConfig) {
  // Skip if disabled
  if (config.disabled) {
    return createMiddleware(async (_c, next) => {
      return next();
    });
  }

  const store = new Map<string, RateLimitEntry>();
  const burstLimit = config.burstLimit ?? Math.floor(config.maxRequests * 1.5);
  const excludePaths = config.excludePaths ?? ['/health', '/api/v1/health'];

  /**
   * Local-only IPs that should never be rate-limited.
   * 'direct' is the fallback when no proxy is configured (getClientIp returns
   * 'direct' when TRUSTED_PROXY is not set) — which is the common case for
   * self-hosted / local-dev where the WebUI and gateway run on the same machine.
   */
  const maxStoreSize = RATE_LIMIT_MAX_STORE_SIZE;

  // Clean up expired entries periodically
  const cleanupInterval = setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of store.entries()) {
      if (entry.resetAt < now) {
        store.delete(key);
      }
    }
  }, config.windowMs);

  // Don't prevent process exit and track for cleanup
  cleanupInterval.unref();
  activeIntervals.add(cleanupInterval);

  return createMiddleware(async (c, next) => {
    const path = c.req.path;

    // Check if path is excluded
    if (excludePaths.some((p) => path.startsWith(p))) {
      return next();
    }

    // Skip rate limiting for local/internal requests.
    // Self-hosted gateway + WebUI run on the same machine; no reason to
    // rate-limit the browser's own API calls against itself.
    // A `direct` request is exempt only when the gateway itself is bound to a
    // loopback host. On 0.0.0.0/LAN binds, Hono cannot expose the socket peer,
    // so all clients intentionally share the `direct` bucket and are limited
    // together rather than bypassing the limiter entirely.
    const ip = getClientIp(c);
    if (shouldBypassRateLimit(ip, c)) {
      return next();
    }

    // Use user ID if available, otherwise fall back to IP
    const userId = c.get('userId');
    const key = userId ?? `ip:${ip}`;

    const now = Date.now();
    let entry = store.get(key);

    // Reset if window expired
    if (!entry || entry.resetAt < now) {
      // Prevent unbounded growth from many unique IPs
      if (!entry && store.size >= maxStoreSize) {
        // Evict oldest entry (first key in insertion order) instead of rejecting
        const oldestKey = store.keys().next().value;
        if (oldestKey) {
          store.delete(oldestKey);
          log.debug(`[RateLimit] Evicted oldest entry to make room for new client`);
        }
      }
      entry = {
        count: 0,
        burstCount: 0,
        resetAt: now + config.windowMs,
        warned: false,
      };
      store.set(key, entry);
    }

    // Increment count
    entry.count++;

    // Set rate limit headers
    const remaining = Math.max(0, config.maxRequests - entry.count);
    const reset = Math.ceil((entry.resetAt - now) / 1000);

    c.header('X-RateLimit-Limit', String(config.maxRequests));
    c.header('X-RateLimit-Remaining', String(remaining));
    c.header('X-RateLimit-Reset', String(reset));

    // Check if over normal limit but within burst
    if (entry.count > config.maxRequests && entry.count <= burstLimit) {
      entry.burstCount++;
      c.header('X-RateLimit-Burst', 'true');
      c.header('X-RateLimit-Burst-Remaining', String(burstLimit - entry.count));

      // Log warning (first time only)
      if (!entry.warned) {
        entry.warned = true;
        log.warn(`[RateLimit] User ${key} is using burst allowance`);
      }

      // Continue in soft mode or burst mode
      return next();
    }

    // Check if over burst limit
    if (entry.count > burstLimit) {
      c.header('Retry-After', String(reset));

      // Soft limit: warn but don't block
      if (config.softLimit) {
        c.header('X-RateLimit-SoftLimit', 'true');
        c.header('X-RateLimit-Warning', 'Rate limit exceeded, but soft limit is enabled');
        log.warn(`[RateLimit] Soft limit exceeded for ${key}: ${entry.count} requests`);
        return next();
      }

      // Hard limit: block
      return apiError(
        c,
        {
          code: ERROR_CODES.RATE_LIMITED,
          message: `Rate limit exceeded. Please wait ${reset} seconds.`,
        },
        429
      );
    }

    return next();
  });
}

/**
 * Create a sliding window rate limiter
 * More accurate but uses more memory
 */
export function createSlidingWindowRateLimiter(config: RateLimitConfig) {
  if (config.disabled) {
    return createMiddleware(async (_c, next) => {
      return next();
    });
  }

  const requests = new Map<string, number[]>();
  const burstLimit = config.burstLimit ?? Math.floor(config.maxRequests * 1.5);
  const excludePaths = config.excludePaths ?? ['/health', '/api/v1/health'];
  const maxStoreSize = RATE_LIMIT_MAX_STORE_SIZE;

  // Clean up old entries
  const cleanupInterval = setInterval(() => {
    const cutoff = Date.now() - config.windowMs;
    for (const [key, timestamps] of requests.entries()) {
      const filtered = timestamps.filter((t) => t > cutoff);
      if (filtered.length === 0) {
        requests.delete(key);
      } else {
        requests.set(key, filtered);
      }
    }
  }, config.windowMs / 4);

  // Don't prevent process exit and track for cleanup
  cleanupInterval.unref();
  activeIntervals.add(cleanupInterval);

  return createMiddleware(async (c, next) => {
    const path = c.req.path;

    if (excludePaths.some((p) => path.startsWith(p))) {
      return next();
    }

    const ip = getClientIp(c);
    if (shouldBypassRateLimit(ip, c)) {
      return next();
    }

    const userId = c.get('userId');
    const key = userId ?? `ip:${ip}`;

    const now = Date.now();
    const cutoff = now - config.windowMs;

    // Get or create timestamps array
    let timestamps = requests.get(key);

    // Prevent unbounded growth from many unique IPs
    if (!timestamps && requests.size >= maxStoreSize) {
      // Evict oldest entry instead of rejecting
      const oldestKey = requests.keys().next().value;
      if (oldestKey) {
        requests.delete(oldestKey);
        log.debug(`[RateLimit] Evicted oldest entry in sliding window to make room`);
      }
    }

    // Filter out old timestamps
    timestamps = (timestamps ?? []).filter((t) => t > cutoff);

    // Set headers
    const remaining = Math.max(0, config.maxRequests - timestamps.length);
    c.header('X-RateLimit-Limit', String(config.maxRequests));
    c.header('X-RateLimit-Remaining', String(remaining));

    // Check if over burst limit
    if (timestamps.length >= burstLimit) {
      const oldestInWindow = timestamps[0] ?? now;
      const retryAfter = Math.ceil((oldestInWindow + config.windowMs - now) / 1000);

      c.header('X-RateLimit-Reset', String(retryAfter));
      c.header('Retry-After', String(retryAfter));

      if (config.softLimit) {
        c.header('X-RateLimit-SoftLimit', 'true');
        // Cap array size to prevent unbounded growth within a single window
        // Allow only a small buffer beyond burst limit for accurate tracking
        if (timestamps.length < burstLimit + 50) {
          timestamps.push(now);
        }
        requests.set(key, timestamps);
        return next();
      }

      return apiError(
        c,
        {
          code: ERROR_CODES.RATE_LIMITED,
          message: `Rate limit exceeded. Please wait ${retryAfter} seconds.`,
        },
        429
      );
    }

    // Add current timestamp
    timestamps.push(now);
    requests.set(key, timestamps);

    return next();
  });
}
