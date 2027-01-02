/**
 * Gateway startup, shared by the server entry point and `ownpilot start`.
 *
 * The order matters: the database comes before everything that stores data, and
 * a service comes before those that use it.
 */

import { loadedEnvFiles } from './boot/load-env.js'; // first: see there

import { serve } from '@hono/node-server';
import type { Server } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { debugLog } from '@ownpilot/core';
import { setChannelService } from '@ownpilot/core/channels';
import { getEventSystem } from '@ownpilot/core/events';
import { enforceSecurityConfig } from '@ownpilot/core/security';
import {
  initServiceRegistry,
  Services,
  setArtifactService,
  setAuditService,
  setCliToolService,
  setConfigCenter,
  setDatabaseService,
  setEmbeddingService,
  setExtensionService,
  setGoalService,
  setMcpClientService,
  setMemoryService,
  setMessageBus,
  setPluginService,
  setProviderService,
  setPulseService,
  setResourceService,
  setSessionService,
  setToolService,
  setTriggerService,
  setWorkflowService,
  type ILogService,
} from '@ownpilot/core/services';
import { setCodingAgentService } from '@ownpilot/core/services/coding-agent';
import { setModuleResolver } from '@ownpilot/core/tools';
import { createApp } from './app.js';
import { createPulseServiceAdapter, getAutonomyEngine } from './autonomy/engine.js';
import { loadConfig } from './boot/config.js';
import { warnAboutExposure } from './boot/exposure.js';
import { setOwnAddress } from './utils/own-address.js';
import { installShutdown } from './boot/shutdown.js';
import { createChannelServiceImpl } from './channels/service-impl.js';
import { logActiveEscapeHatches } from './config/escape-hatches.js';
import { assertBootConfig } from './config/validation.js';
import { initializeAdapter } from './db/adapters/index.js';
import { DEFAULT_POSTGRES_PASSWORD, getDatabaseConfig } from './db/adapters/types.js';
import { initializeConfigServicesRepo } from './db/repositories/config-services.js';
import { initializeExtensionsRepo } from './db/repositories/extensions.js';
import { initializeLocalProvidersRepo } from './db/repositories/local-providers.js';
import { initializePluginsRepo } from './db/repositories/plugins.js';
import { protectSecretColumns } from './db/secret-columns.js';
import { initializeSettingsRepo, settingsRepo } from './db/repositories/settings/index.js';
import { initializeUISessionsRepo } from './db/repositories/ui-sessions.js';
import { createWorkflowsRepository } from './db/repositories/workflows/index.js';
import { seedConfigServices } from './db/seeds/config-services-seed.js';
import { copyHeartbeats } from './db/seeds/copy-heartbeats.js';
import { copyPlans } from './db/seeds/copy-plans.js';
import { getDataDirectoryInfo, initializeDataDirectories } from './paths/index.js';
import { getDefaultPluginRegistry, initializePlugins } from './plugins/index.js';
import { loadApiKeysToEnvironment } from './services/app-settings.js';
import { getArtifactService } from './services/artifact/service.js';
import { createAuditService } from './services/audit-service.js';
import { getClawService } from './services/claw/service.js';
import { getCliToolService } from './services/cli/tool-service.js';
import { getCodingAgentService } from './services/coding-agent/service.js';
import { gatewayConfigCenter } from './services/config/center.js';
import { getCustomDataService } from './services/custom/data-service.js';
import { getEmbeddingQueue } from './services/embedding/queue.js';
import { getEmbeddingService } from './services/embedding/service.js';
import { getExtensionService } from './services/extension/service.js';
import { getGoalService } from './services/goal-service.js';
import { installLLMRouter } from './services/llm/router.js';
import { createLogService } from './services/log-service.js';
import { mcpClientService } from './services/mcp/client.js';
import { startMemoryRetention } from './services/memory/retention.js';
import { startCalendarSync } from './services/calendar/subscriptions.js';
import { getMemoryService } from './services/memory-service.js';
import { createMessageBus } from './services/message-bus.js';
import { getPulseMetricsServiceForRegistry } from './services/metric/pulse.js';
import { startMetricsService } from './services/metric/service.js';
import { registerPipelineMiddleware } from './services/middleware/index.js';
import { reconcileOrphanedSessions } from './services/orphan-reconciliation.js';
import { getOwnerUserId, getPairingKey, printPairingBanner } from './services/pairing-service.js';
import { installPermissionGate } from './services/permission/gate.js';
import { createPluginService } from './services/plugin-service.js';
import { createProviderService } from './services/provider/service.js';
import { createResourceServiceImpl } from './services/resource/service.js';
import {
  registerRetentionCleanupWorker,
  scheduleRetentionCleanup,
} from './services/retention-service.js';
import { createSessionService } from './services/session-service.js';
import { createToolService } from './services/tool/service.js';
import { getTriggerService } from './services/trigger-service.js';
import { revokeMcpSessions, startCleanup as startUiSessionCleanup } from './services/ui-session.js';
import { restoreBudget } from './services/usage-tracking.js';
import { getWorkflowService } from './services/workflow/index.js';
import {
  cancelQueuedNodeJobs,
  registerWorkflowNodeWorker,
} from './services/workflow/workflow-node-job-handler.js';
import { registerTriggerActionHandlers } from './triggers/action-handlers.js';
import { initializeDefaultTriggers, startTriggerEngine } from './triggers/index.js';
import type { GatewayConfig } from './types/index.js';
import { isLoopbackHost, normalizeHost } from './utils/bind-host.js';
import { smartCleanupSessionWorkspaces } from './workspace/file-workspace.js';
import { initializeFileWorkspace } from './workspace/index.js';
import { setWsAuthConfig, wsGateway } from './ws/index.js';
import type { ServerEvents } from './ws/types.js';
import { initWebChatHandler } from './ws/webchat-handler.js';

const OWNER = 'default';

/** So long the first reminders and triggers wait for the channels. */
const CHANNELS_WAIT_MS = 30_000;

/** A part the gateway can run without: a failure is logged and startup goes on. */
type Optional = (what: string, start: () => unknown) => Promise<void>;

/**
 * Start the gateway: every service, the HTTP server and the WebSocket server.
 * `overrides` win over the settings in the database and the environment.
 */
export async function startGateway(overrides: Partial<GatewayConfig> = {}): Promise<void> {
  // These two throw on an insecure or invalid configuration.
  assertBootConfig();
  await enforceSecurityConfig();

  // Lets core tools import the npm packages of the gateway.
  setModuleResolver((name) => import(name));

  // The setters below also register the service here.
  const registry = initServiceRegistry();
  const log = createLogService({
    level: (process.env.LOG_LEVEL ?? 'info') as 'debug' | 'info' | 'warn' | 'error',
  });
  registry.register(Services.Log, log);
  registry.register(Services.Event, getEventSystem());

  for (const file of loadedEnvFiles) log.info(`Loaded .env from: ${file}`);

  const optional: Optional = async (what, start) => {
    try {
      await start();
    } catch (error) {
      log.warn(`${what} failed`, { error: String(error) });
    }
  };

  setSessionService(createSessionService());
  const messageBus = createMessageBus();
  registerPipelineMiddleware(messageBus);
  setMessageBus(messageBus);

  initializeDataDirectories();
  log.info(`Data directory: ${getDataDirectoryInfo().root}`);
  logActiveEscapeHatches();

  await connectDatabase(log);
  await initializeSettingsRepo();
  await optional('Encrypting the secrets in the database', async () => {
    await settingsRepo.protectSecrets();
    await protectSecretColumns();
  });
  // Spending limits must be in place before anything can call a model.
  await optional('Restoring past usage for the budget', restoreBudget);
  const reconciled = await reconcileOrphanedSessions();
  const orphaned = reconciled.reduce((sum, r) => sum + r.orphaned, 0);
  if (orphaned > 0) log.warn(`Orphan reconciliation found ${orphaned} orphaned sessions`);
  startMetricsService();
  loadApiKeysToEnvironment();
  await initializeUISessionsRepo();
  await revokeMcpSessions();
  startUiSessionCleanup();
  await initializeConfigServicesRepo();
  await seedConfigServices();

  await startCapabilities(optional, log);

  const workspace = initializeFileWorkspace();
  await optional('Workspace cleanup', () => {
    const cleanup = smartCleanupSessionWorkspaces('both', 30);
    if (cleanup.deleted > 0) {
      log.info(
        `Boot cleanup: removed ${cleanup.deleted} workspaces (${cleanup.deletedEmpty} empty, ${cleanup.deletedOld} old)`
      );
    }
  });

  const config = { ...loadConfig(), ...overrides };
  const host = normalizeHost(config.host) ?? '127.0.0.1';
  const port = config.port ?? 8080;
  config.host = host;
  // Rate limiting looks here for the address the server listens on.
  process.env.HOST = host;
  setOwnAddress(host, port);
  const app = createApp(config);
  // The WebSocket asks for the same credentials as the HTTP API.
  setWsAuthConfig({
    type: config.auth?.type ?? 'none',
    apiKeys: config.auth?.apiKeys,
    jwtSecret: config.auth?.jwtSecret,
    localOnly: isLoopbackHost(host),
  });

  const { channelsReady } = await startChannels(optional);
  await startServices(optional);
  await startAutomation(optional, log, channelsReady);

  warnAboutExposure(config, log);
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  if (!process.env.TZ && /^(Etc\/)?UTC$/.test(timeZone)) {
    log.warn(
      'Reminders and schedules go by UTC. Set TZ to your time zone, for example TZ=Europe/Istanbul.'
    );
  }
  log.info('Starting OwnPilot...', {
    port,
    host,
    auth: config.auth?.type ?? 'none',
    rateLimit: config.rateLimit
      ? `${config.rateLimit.maxRequests} req/${config.rateLimit.windowMs}ms`
      : 'disabled',
    workspace: workspace.workspaceDir,
    registeredServices: registry.list(),
  });

  const server = serve({ fetch: app.fetch, port, hostname: host }, (info) => {
    log.info(`Server running at http://${info.address}:${info.port}`);
    log.info(`API docs: http://${info.address}:${info.port}/api/v1`);
    log.info(`Health: http://${info.address}:${info.port}/health`);
  }) as Server;
  installShutdown(server, log);

  wsGateway.attachToServer(server);
  wsGateway.startEventBridge();
  await optional('WebChat', initWebChatHandler);
  debugLog.onEntry = (entry) => {
    wsGateway.broadcast('debug:entry', entry as ServerEvents['debug:entry']);
  };
}

/** Connects to PostgreSQL. The gateway cannot run without it, so a failure ends the process. */
async function connectDatabase(log: ILogService): Promise<void> {
  try {
    const { postgresPassword } = getDatabaseConfig();
    if (postgresPassword === DEFAULT_POSTGRES_PASSWORD && process.env.NODE_ENV !== 'production') {
      log.warn(
        'POSTGRES_PASSWORD is set to the documented default ("ownpilot_secret"). ' +
          'Change it before deploying with NODE_ENV=production.'
      );
    }
  } catch (error) {
    log.error('Invalid database configuration', { error: String(error) });
    process.exit(1);
  }
  try {
    const adapter = await initializeAdapter();
    log.info(`PostgreSQL connected: ${adapter.isConnected()}`);
  } catch (error) {
    log.error('PostgreSQL connection failed', { error: String(error) });
    log.error('Make sure PostgreSQL is running and configured correctly.');
    log.error('Start PostgreSQL with: docker compose -f docker-compose.db.yml up -d');
    process.exit(1);
  }
}

/** What the HTTP app and the channels rely on. */
async function startCapabilities(optional: Optional, log: ILogService): Promise<void> {
  setConfigCenter(gatewayConfigCenter);
  installLLMRouter();
  installPermissionGate();
  getEmbeddingQueue().start();
  setEmbeddingService(getEmbeddingService());
  setDatabaseService(getCustomDataService());
  setResourceService(createResourceServiceImpl());

  await optional('Extensions', async () => {
    await initializeExtensionsRepo();
    const extensions = getExtensionService();
    const scan = await extensions.scanDirectory(undefined, OWNER);
    log.info(
      `Extensions: ${extensions.getAll().length} installed, ${scan.installed} of them just now`
    );
    for (const { path, error } of scan.errors) log.warn(`Not installed: ${path}`, { error });
    setExtensionService(extensions);
  });

  await initializePluginsRepo();
  await initializeLocalProvidersRepo();
}

async function startChannels(optional: Optional): Promise<{ channelsReady: Promise<unknown> }> {
  await initializePlugins();

  await optional('MCP auto-connect', async () => {
    await mcpClientService.autoConnect();
    setMcpClientService(mcpClientService);
  });

  const channels = createChannelServiceImpl(await getDefaultPluginRegistry());
  setChannelService(channels);
  // Not awaited: a slow channel must not hold up the server.
  const connected = optional('Channel auto-connect', () => channels.autoConnectChannels());

  await optional('Pairing check', async () => {
    for (const channel of channels.listChannels()) {
      if (await getOwnerUserId(channel.platform)) continue;
      printPairingBanner(channel.name, await getPairingKey(channel.pluginId));
    }
  });

  // In an object: a promise alone would be awaited with this function.
  return {
    channelsReady: Promise.race([connected, delay(CHANNELS_WAIT_MS, null, { ref: false })]),
  };
}

async function startServices(optional: Optional): Promise<void> {
  setPluginService(await createPluginService());
  setMemoryService(getMemoryService());
  setGoalService(getGoalService());
  setTriggerService(getTriggerService());
  // The first call also registers it in core. The copy of the heartbeats and the triggers need it.
  getClawService();

  // The extension scan ran before the trigger service existed.
  await optional('Extension trigger sync', async () => {
    const extensions = getExtensionService();
    await extensions.cleanupOrphanTriggers(OWNER);
    await extensions.activateMissingTriggers(OWNER);
  });

  setToolService(createToolService());
  setProviderService(createProviderService());
  setAuditService(createAuditService());
  setWorkflowService(getWorkflowService());

  await optional('Workflow job worker', async () => {
    // Before the worker starts: recovery queues the interrupted jobs again, and
    // a worker that is already polling could run one of the old ones as well.
    await optional('Workflow recovery', async () => {
      for (const run of await createWorkflowsRepository(OWNER).listRunningLogs()) {
        await cancelQueuedNodeJobs(run.id);
        // Not awaited: the run needs the worker below.
        void optional('Taking up a workflow run', () =>
          getWorkflowService().resumeInterrupted(run.id, run.userId)
        );
      }
    });
    registerWorkflowNodeWorker();
  });
  await optional('Retention cleanup worker', () => {
    registerRetentionCleanupWorker();
    scheduleRetentionCleanup();
  });

  getPulseMetricsServiceForRegistry().start();
  setCodingAgentService(getCodingAgentService());
  setArtifactService(getArtifactService());
  setCliToolService(getCliToolService());
}

/** What acts on its own: triggers, Pulse, claws and the daily memory cleanup. */
async function startAutomation(
  optional: Optional,
  log: ILogService,
  channelsReady: Promise<unknown>
): Promise<void> {
  // Before the triggers start: nothing runs those of the heartbeats any more.
  await optional('Copying heartbeats into claws', () => copyHeartbeats(OWNER, channelsReady));

  await optional('Trigger engine', async () => {
    registerTriggerActionHandlers(startTriggerEngine({ userId: OWNER, ready: channelsReady }));
    const seeded = await initializeDefaultTriggers(OWNER);
    if (seeded.created > 0) log.info(`Seeded ${seeded.created} default triggers.`);
  });

  await optional('Pulse', async () => {
    const engine = getAutonomyEngine({ userId: OWNER });
    setPulseService(createPulseServiceAdapter(engine));
    await engine.restoreSettings();
    engine.start();
  });

  // Resumes interrupted claws and starts those with autoStart. Not awaited:
  // many claws must not hold up the server.
  void optional('Claw manager', () => getClawService().start());

  await optional('Memory retention', () => startMemoryRetention(OWNER));

  await optional('Calendar sync', startCalendarSync);

  await optional('Copying plans into workflows', () => copyPlans(OWNER));
}
