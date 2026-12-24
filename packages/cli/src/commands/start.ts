/**
 * Start command - starts both server and bot
 *
 * All API keys and settings are loaded from the database.
 * No environment variables are used for provider configuration.
 */

import { serve } from '@hono/node-server';
import { createApp, type GatewayConfig } from '@ownpilot/gateway/app';
import {
  loadApiKeysToEnvironment,
  getDefaultProvider,
  isDemoModeFromSettings,
} from '@ownpilot/gateway/config';
import { replaceShutdownSignalHandlers } from './shutdown-signals.js';
import { resolveGatewayAuth } from './gateway-auth.js';

interface StartOptions {
  port: string;
  bot?: boolean;
}

export async function startAll(options: StartOptions): Promise<void> {
  console.log('\n🚀 Starting OwnPilot...\n');

  // Load saved API keys from database into environment (for SDKs)
  await loadApiKeysToEnvironment();

  // Check provider configuration from database
  const provider = await getDefaultProvider();
  const isDemoMode = await isDemoModeFromSettings();

  if (isDemoMode) {
    console.warn('⚠️  Warning: No AI provider API key configured');
    console.warn(
      '   Configure an API key via the web UI at http://localhost:' + options.port + '/settings'
    );
    console.warn('');
  } else {
    console.log(`✅ Default provider: ${provider}`);
  }

  // Start HTTP server
  const port = parseInt(options.port, 10);
  if (!Number.isFinite(port) || port < 1 || port > 65535) {
    console.error(`❌ Invalid port: ${options.port}`);
    process.exit(1);
  }
  const serverConfig: Partial<GatewayConfig> = {
    port,
    host: '0.0.0.0',
    corsOrigins: process.env.CORS_ORIGINS?.split(',') ?? [
      `http://localhost:${process.env.UI_PORT || '8199'}`,
    ],
    // Same resolution as `ownpilot server`: DB gateway_api_keys / gateway_jwt_secret,
    // then API_KEYS / JWT_SECRET env. Reading only API_KEYS here served an
    // unauthenticated gateway on 0.0.0.0 when auth was configured in the DB.
    auth: await resolveGatewayAuth(),
  };

  const app = createApp(serverConfig);

  serve(
    {
      fetch: app.fetch,
      port,
      hostname: '0.0.0.0',
    },
    (info: { address: string; port: number }) => {
      console.log(`✅ HTTP Server running at http://${info.address}:${info.port}`);
    }
  );

  // Channel plugins are initialized by PluginRegistry automatically
  // Channels are loaded from the database automatically
  // No need for manual bot setup here

  console.log('');
  console.log('📚 Endpoints:');
  console.log(`   API:      http://localhost:${port}/api/v1`);
  console.log(`   Health:   http://localhost:${port}/health`);
  console.log(`   Settings: http://localhost:${port}/settings`);
  console.log('');
  console.log('💡 Configure API keys and channels via the web UI');
  console.log('Press Ctrl+C to stop');

  // Handle shutdown signals
  const shutdown = () => {
    console.log('\n\n🛑 Shutting down...');
    process.exit(0);
  };
  replaceShutdownSignalHandlers('start', shutdown);
}
