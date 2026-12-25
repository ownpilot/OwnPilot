/**
 * Gateway HTTP auth resolution shared by `ownpilot server` and `ownpilot start`.
 *
 * Both commands bind the gateway (default 0.0.0.0), so they MUST resolve auth
 * the same way: DB settings first (`gateway_api_keys`, `gateway_jwt_secret`),
 * then the `API_KEYS` / `JWT_SECRET` env vars. `start` previously only read
 * `API_KEYS`, silently serving an unauthenticated gateway when the operator had
 * configured keys via `ownpilot config set gateway_api_keys ...` or JWT_SECRET.
 */

import type { GatewayConfig } from '@ownpilot/gateway/app';
import { settingsRepo } from '@ownpilot/gateway/db';

const GATEWAY_API_KEYS_KEY = 'gateway_api_keys';
const GATEWAY_JWT_SECRET_KEY = 'gateway_jwt_secret';

export async function resolveGatewayAuth(): Promise<NonNullable<GatewayConfig['auth']>> {
  // Check database first, then fall back to ENV for backward compatibility
  const dbApiKeys = await settingsRepo.get<string>(GATEWAY_API_KEYS_KEY);
  const dbJwtSecret = await settingsRepo.get<string>(GATEWAY_JWT_SECRET_KEY);

  const apiKeys =
    dbApiKeys?.split(',').filter(Boolean) ?? process.env.API_KEYS?.split(',').filter(Boolean);
  const jwtSecret = dbJwtSecret ?? process.env.JWT_SECRET;

  if (apiKeys && apiKeys.length > 0) return { type: 'api-key', apiKeys };
  if (jwtSecret) return { type: 'jwt', jwtSecret };
  return { type: 'none' };
}
