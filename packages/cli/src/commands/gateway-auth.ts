/**
 * Authentication of a gateway started from the CLI: the database settings
 * (`gateway_api_keys`, `gateway_jwt_secret`) first, then the `API_KEYS` /
 * `JWT_SECRET` environment variables.
 */

import type { GatewayConfig } from '@ownpilot/gateway/app';
import { settingsRepo } from '@ownpilot/gateway/db';

const GATEWAY_API_KEYS_KEY = 'gateway_api_keys';
const GATEWAY_JWT_SECRET_KEY = 'gateway_jwt_secret';
const GATEWAY_AUTH_TYPE_KEY = 'gateway_auth_type';

export async function resolveGatewayAuth(): Promise<NonNullable<GatewayConfig['auth']>> {
  // Check database first, then fall back to ENV for backward compatibility
  const dbApiKeys = await settingsRepo.get<string>(GATEWAY_API_KEYS_KEY);
  const dbJwtSecret = await settingsRepo.get<string>(GATEWAY_JWT_SECRET_KEY);

  const apiKeys =
    dbApiKeys?.split(',').filter(Boolean) ?? process.env.API_KEYS?.split(',').filter(Boolean);
  const jwtSecret = dbJwtSecret ?? process.env.JWT_SECRET;

  // A chosen type decides; one that lacks its key keeps the API closed instead of
  // opening it. AUTH_TYPE=none does not switch configured keys off.
  const envType = process.env.AUTH_TYPE === 'none' ? undefined : process.env.AUTH_TYPE;
  const chosen = (await settingsRepo.get<string>(GATEWAY_AUTH_TYPE_KEY)) ?? envType;
  if (chosen === 'none') return { type: 'none' };

  // A key that cannot be decrypted is still a key: the API stays closed, and is not opened by an
  // older one in the environment either. The web UI goes on asking for its password.
  const lost = [GATEWAY_API_KEYS_KEY, GATEWAY_JWT_SECRET_KEY].some((key) =>
    settingsRepo.isUnreadable(key)
  );
  if (lost) return { type: 'api-key', apiKeys: undefined };

  if (chosen === 'jwt') return { type: 'jwt', jwtSecret };
  if (chosen === 'api-key') return { type: 'api-key', apiKeys };

  if (apiKeys && apiKeys.length > 0) return { type: 'api-key', apiKeys };
  if (jwtSecret) return { type: 'jwt', jwtSecret };
  return { type: 'none' };
}
