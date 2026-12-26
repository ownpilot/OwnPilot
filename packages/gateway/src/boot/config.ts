/**
 * The settings the server starts with.
 */

import { httpOriginsFromEnv } from '../utils/cors-origin.js';
import { RATE_LIMIT_WINDOW_MS, RATE_LIMIT_MAX_REQUESTS } from '../config/defaults.js';
import { settingsRepo } from '../db/repositories/settings/index.js';
import type { GatewayConfig } from '../types/index.js';
import { normalizeHost } from '../utils/bind-host.js';

// Database settings keys for gateway config
const GATEWAY_API_KEYS_KEY = 'gateway_api_keys';
const GATEWAY_JWT_SECRET_KEY = 'gateway_jwt_secret';
const GATEWAY_RATE_LIMIT_MAX_KEY = 'gateway_rate_limit_max';
const GATEWAY_RATE_LIMIT_WINDOW_KEY = 'gateway_rate_limit_window_ms';
const GATEWAY_AUTH_TYPE_KEY = 'gateway_auth_type';

/** The settings in the database win over the environment. */
export function loadConfig(): Partial<GatewayConfig> {
  // Get auth settings from database
  const dbAuthType = settingsRepo.get<string>(GATEWAY_AUTH_TYPE_KEY);
  const dbApiKeys = settingsRepo.get<string>(GATEWAY_API_KEYS_KEY);
  const dbJwtSecret = settingsRepo.get<string>(GATEWAY_JWT_SECRET_KEY);

  // Auth type from database or ENV (default: api-key for security)
  const authType = (dbAuthType ?? process.env.AUTH_TYPE ?? 'api-key') as 'none' | 'api-key' | 'jwt';

  // API keys and JWT secret from database or ENV
  const parseKeys = (raw: string | null | undefined): string[] | undefined => {
    if (raw == null) return undefined;
    const keys = raw
      .split(',')
      .map((k) => k.trim())
      .filter(Boolean);
    return keys.length > 0 ? keys : undefined;
  };
  const apiKeys = parseKeys(dbApiKeys) ?? parseKeys(process.env.API_KEYS);
  const jwtSecret = dbJwtSecret ?? process.env.JWT_SECRET;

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
    host: normalizeHost(process.env.HOST) ?? '127.0.0.1',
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
