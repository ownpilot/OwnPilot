/**
 * The settings the server starts with.
 */

import { httpOriginsFromEnv } from '../utils/cors-origin.js';
import { RATE_LIMIT_WINDOW_MS, RATE_LIMIT_MAX_REQUESTS } from '../config/defaults.js';
import { settingsRepo } from '../db/repositories/settings/index.js';
import type { GatewayConfig } from '../types/index.js';
import { isLoopbackHost, normalizeHost } from '../utils/bind-host.js';
import { getLog } from '../services/log.js';

// Database settings keys for gateway config
const GATEWAY_API_KEYS_KEY = 'gateway_api_keys';
const GATEWAY_JWT_SECRET_KEY = 'gateway_jwt_secret';
const GATEWAY_RATE_LIMIT_MAX_KEY = 'gateway_rate_limit_max';
const GATEWAY_RATE_LIMIT_WINDOW_KEY = 'gateway_rate_limit_window_ms';
const GATEWAY_AUTH_TYPE_KEY = 'gateway_auth_type';

const AUTH_TYPES = ['none', 'api-key', 'jwt'] as const;

/** Undefined when nothing is set. A typo asks for a key; it must not lead to a weaker setting. */
function authTypeFrom(value: string | null | undefined): (typeof AUTH_TYPES)[number] | undefined {
  const wanted = value?.trim().toLowerCase();
  if (!wanted) return undefined;
  const known = AUTH_TYPES.find((type) => type === wanted);
  if (!known) {
    getLog('Config').warn(`The authentication type "${wanted}" is not known: "api-key" is used.`);
  }
  return known ?? 'api-key';
}

/** The settings in the database win over the environment. */
export function loadConfig(): Partial<GatewayConfig> {
  // Get auth settings from database
  const dbAuthType = settingsRepo.get<string>(GATEWAY_AUTH_TYPE_KEY);
  const dbApiKeys = settingsRepo.get<string>(GATEWAY_API_KEYS_KEY);
  const dbJwtSecret = settingsRepo.get<string>(GATEWAY_JWT_SECRET_KEY);

  const host = normalizeHost(process.env.HOST) ?? '127.0.0.1';
  let authType = authTypeFrom(dbAuthType) ?? authTypeFrom(process.env.AUTH_TYPE) ?? 'api-key';
  // The compose file up to 0.8 set "none", so an update must start, but not stay open.
  if (authType === 'none' && process.env.NODE_ENV === 'production' && !isLoopbackHost(host)) {
    getLog('Config').warn(
      `AUTH_TYPE=none is ignored, because the server is on the network (HOST=${host}): the web UI asks for a password. Remove AUTH_TYPE, or set HOST=127.0.0.1.`
    );
    authType = 'api-key';
  }

  // API keys and JWT secret from database or ENV
  const parseKeys = (raw: string | null | undefined): string[] | undefined => {
    if (raw == null) return undefined;
    const keys = raw
      .split(',')
      .map((k) => k.trim())
      .filter(Boolean);
    return keys.length > 0 ? keys : undefined;
  };
  // Keys that cannot be decrypted do not give way to older ones in the environment.
  const fromEnv = (key: string, value: string | undefined) =>
    settingsRepo.isUnreadable(key) ? undefined : value;
  const apiKeys =
    parseKeys(dbApiKeys) ?? parseKeys(fromEnv(GATEWAY_API_KEYS_KEY, process.env.API_KEYS));
  const jwtSecret = dbJwtSecret ?? fromEnv(GATEWAY_JWT_SECRET_KEY, process.env.JWT_SECRET);

  // Rate limit settings from database or ENV
  const dbRateLimitWindow = settingsRepo.get<number>(GATEWAY_RATE_LIMIT_WINDOW_KEY);
  const dbRateLimitMax = settingsRepo.get<number>(GATEWAY_RATE_LIMIT_MAX_KEY);

  const rateLimitWindowMs =
    dbRateLimitWindow ??
    (parseInt(process.env.RATE_LIMIT_WINDOW_MS ?? String(RATE_LIMIT_WINDOW_MS), 10) ||
      RATE_LIMIT_WINDOW_MS);
  const rateLimitMax =
    dbRateLimitMax ??
    (parseInt(process.env.RATE_LIMIT_MAX ?? String(RATE_LIMIT_MAX_REQUESTS), 10) ||
      RATE_LIMIT_MAX_REQUESTS);

  return {
    port: parseInt(process.env.PORT ?? '8080', 10) || 8080,
    host,
    corsOrigins: httpOriginsFromEnv(),
    rateLimit:
      process.env.RATE_LIMIT_DISABLED !== 'true'
        ? {
            windowMs: rateLimitWindowMs,
            maxRequests: rateLimitMax,
          }
        : undefined,
    auth: {
      type: authType,
      apiKeys,
      jwtSecret,
    },
  };
}
