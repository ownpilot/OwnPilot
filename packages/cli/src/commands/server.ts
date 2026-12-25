/**
 * `ownpilot start` / `ownpilot server` — run the gateway in this process.
 */

import type { GatewayConfig } from '@ownpilot/gateway/app';
import { resolveGatewayAuth } from './gateway-auth.js';

interface ServerOptions {
  port: string;
  host?: string;
  auth?: boolean;
  rateLimit?: boolean;
}

export async function startServer(options: ServerOptions): Promise<void> {
  const port = Number(options.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    console.error(`❌ Invalid port: ${options.port}`);
    process.exit(1);
  }

  const auth: GatewayConfig['auth'] =
    options.auth === false ? { type: 'none' } : await resolveGatewayAuth();

  // Without authentication, stay on this machine unless a host was asked for.
  const host = options.host ?? process.env.HOST ?? (auth.type === 'none' ? '127.0.0.1' : '0.0.0.0');

  console.log(`🚀 Starting OwnPilot on http://${host}:${port} (auth: ${auth.type})`);
  if (auth.type === 'none' && !options.host && !process.env.HOST) {
    console.log('   No authentication is configured, so only this computer can connect.');
  }

  const { startGateway } = await import('@ownpilot/gateway/boot');
  await startGateway({
    port,
    host,
    auth,
    ...(options.rateLimit === false && { rateLimit: undefined }),
  });
}
