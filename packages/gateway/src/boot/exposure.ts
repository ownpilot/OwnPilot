/**
 * Startup warnings about who can reach the server.
 */

import type { ILogService } from '@ownpilot/core/services';
import type { GatewayConfig } from '../types/index.js';
import { announceSetupCode } from '../services/setup-code.js';
import { isPasswordConfigured } from '../services/ui-session.js';
import { isLoopbackHost } from '../utils/bind-host.js';

export function warnAboutExposure(
  config: Partial<GatewayConfig>,
  log: Pick<ILogService, 'warn'>
): void {
  const { host } = config;
  const exposed = !isLoopbackHost(host);
  const authType = config.auth?.type ?? 'none';

  if (authType === 'none' && exposed) {
    log.warn('==========================================================');
    log.warn('  SECURITY WARNING: Auth DISABLED on a network interface!');
    log.warn(`  HOST=${host} — anyone on the network can access all APIs.`);
    log.warn('  Set AUTH_TYPE=api-key and API_KEYS=your-secret-key,');
    log.warn('  or change HOST=127.0.0.1 to restrict to localhost only.');
    log.warn('==========================================================');
  } else if (authType === 'none') {
    log.warn('Authentication is DISABLED (AUTH_TYPE=none).');
    log.warn('Only localhost can access the API. Set AUTH_TYPE=api-key for remote access.');
  } else if (!isPasswordConfigured()) {
    // The browser UI logs in with a password, not with an API key.
    log.warn(
      exposed
        ? `No UI password set on exposed HOST=${host}. AUTH_TYPE=${authType} still protects HTTP and WebSocket APIs, but browser UI login requires a UI password.`
        : `No UI password set (AUTH_TYPE=${authType}). The web UI runs as the implicitly authenticated owner on localhost; set a UI password to require login.`
    );
    announceSetupCode(log);
  }

  if (config.corsOrigins?.includes('*')) {
    log.warn('CORS is set to wildcard (*). Any website can make API requests.');
    log.warn('Set CORS_ORIGINS=http://localhost:3000 to restrict access.');
  }
}
