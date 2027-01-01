/**
 * ChannelServiceImpl
 *
 * Concrete implementation of IChannelService for the gateway.
 * Discovers channel plugins from PluginRegistry, connects them and sends
 * through them. What happens to an incoming message is in inbound.ts.
 *
 * Trust boundary: Channel plugin responses are normalised via per-plugin normalizers before reaching this code; the casts below adapt the normalised shape to the canonical channel-event type. The normalizer is the trust boundary.
 */

import {
  type IChannelService,
  type ChannelOutgoingMessage,
  type ChannelPlatform,
  type ChannelPluginAPI,
  type ChannelPluginInfo,
  type ChannelIncomingMessage,
  type ChannelPluginManifest,
  type ChannelMessageReceivedData,
} from '@ownpilot/core/channels';
import { getEventBus, createEvent } from '@ownpilot/core/events';
import { ChannelEvents } from '@ownpilot/core/channels';
import type { PluginRegistry, Plugin } from '@ownpilot/core/plugins';
import { getConfigCenter } from '@ownpilot/core/services';

import {
  channelUsersRepo,
  type ChannelUsersRepository,
} from '../db/repositories/channels/users.js';
import {
  channelSessionsRepo,
  type ChannelSessionsRepository,
} from '../db/repositories/channels/sessions.js';
import { ChannelMessagesRepository } from '../db/repositories/channels/messages.js';
import { channelsRepo } from '../db/repositories/channels/index.js';
import { emitConnectionEvent } from './connection-events.js';
import { wsGateway } from '../ws/server.js';
import { getErrorMessage } from '../utils/common.js';
import { getLog } from '../services/log.js';
import { ChannelInbound } from './inbound.js';

const log = getLog('ChannelService');

// ============================================================================
// Helper: Check if a plugin is a channel plugin
// ============================================================================

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isChannelPluginApi(api: unknown): api is ChannelPluginAPI {
  return (
    isRecord(api) &&
    typeof api.connect === 'function' &&
    typeof api.disconnect === 'function' &&
    typeof api.sendMessage === 'function' &&
    typeof api.getStatus === 'function' &&
    typeof api.getPlatform === 'function'
  );
}

function isChannelPlugin(plugin: Plugin): boolean {
  return plugin.manifest.category === 'channel' && isChannelPluginApi(plugin.api);
}

function getChannelApi(plugin: Plugin): ChannelPluginAPI {
  if (!isChannelPluginApi(plugin.api)) {
    throw new Error(`Plugin ${plugin.manifest.id} does not expose a channel API`);
  }
  return plugin.api;
}

function getChannelPlatform(plugin: Plugin): ChannelPlatform {
  return (plugin.manifest as ChannelPluginManifest).platform ?? 'unknown';
}

// ============================================================================
// Implementation
// ============================================================================

export class ChannelServiceImpl implements IChannelService {
  private readonly pluginRegistry: PluginRegistry;
  private readonly inbound: ChannelInbound;
  private unsubscribes: Array<() => void> = [];

  constructor(
    pluginRegistry: PluginRegistry,
    options?: {
      usersRepo?: ChannelUsersRepository;
      sessionsRepo?: ChannelSessionsRepository;
    }
  ) {
    this.pluginRegistry = pluginRegistry;
    this.inbound = new ChannelInbound({
      usersRepo: options?.usersRepo ?? channelUsersRepo,
      sessionsRepo: options?.sessionsRepo ?? channelSessionsRepo,
      messagesRepo: new ChannelMessagesRepository(),
      getChannel: (id) => this.getChannel(id),
    });

    // Subscribe to incoming messages from channel plugins
    this.subscribeToEvents();
  }

  // ==========================================================================
  // IChannelService Implementation
  // ==========================================================================

  async send(channelPluginId: string, message: ChannelOutgoingMessage): Promise<string> {
    const api = this.getChannel(channelPluginId);
    if (!api) {
      throw new Error(`Channel plugin not found: ${channelPluginId}`);
    }

    try {
      const messageId = await api.sendMessage(message);

      // Emit sent event
      try {
        const eventBus = getEventBus();
        eventBus.emit(
          createEvent(ChannelEvents.MESSAGE_SENT, 'channel', `channel-service`, {
            channelPluginId,
            platform: api.getPlatform(),
            platformMessageId: messageId,
            platformChatId: message.platformChatId,
          })
        );
      } catch (emitErr) {
        log.warn('EventBus not available for MESSAGE_SENT event', { error: emitErr });
      }

      return messageId;
    } catch (error) {
      // Emit error event
      try {
        const eventBus = getEventBus();
        eventBus.emit(
          createEvent(ChannelEvents.MESSAGE_SEND_ERROR, 'channel', 'channel-service', {
            channelPluginId,
            platform: api.getPlatform(),
            error: getErrorMessage(error),
            platformChatId: message.platformChatId,
          })
        );
      } catch (emitErr) {
        log.warn('EventBus not available for MESSAGE_SEND_ERROR event', { error: emitErr });
      }
      throw error;
    }
  }

  async broadcast(
    platform: ChannelPlatform,
    message: ChannelOutgoingMessage
  ): Promise<Map<string, string>> {
    const results = new Map<string, string>();
    const channels = this.getChannelPlugins().filter((p) => getChannelPlatform(p) === platform);

    for (const plugin of channels) {
      try {
        const api = getChannelApi(plugin);
        const messageId = await api.sendMessage(message);
        results.set(plugin.manifest.id, messageId);
      } catch (error) {
        log.error(`Failed to send to ${plugin.manifest.id}`, {
          pluginId: plugin.manifest.id,
          error,
        });
      }
    }

    return results;
  }

  async broadcastAll(message: ChannelOutgoingMessage): Promise<Map<string, string>> {
    const results = new Map<string, string>();
    const channels = this.getChannelPlugins();

    for (const plugin of channels) {
      try {
        const api = getChannelApi(plugin);
        if (api.getStatus() === 'connected') {
          const messageId = await api.sendMessage(message);
          results.set(plugin.manifest.id, messageId);
        }
      } catch (error) {
        log.error(`Failed to send to ${plugin.manifest.id}`, {
          pluginId: plugin.manifest.id,
          error,
        });
      }
    }

    return results;
  }

  getChannel(channelPluginId: string): ChannelPluginAPI | undefined {
    const plugin = this.pluginRegistry.get(channelPluginId);
    if (plugin && isChannelPlugin(plugin)) {
      return getChannelApi(plugin);
    }
    return undefined;
  }

  listChannels(): ChannelPluginInfo[] {
    return this.getChannelPlugins().map((plugin) => {
      const api = getChannelApi(plugin);
      return {
        pluginId: plugin.manifest.id,
        platform: getChannelPlatform(plugin),
        name: plugin.manifest.name,
        status: api.getStatus(),
        icon: plugin.manifest.icon,
      };
    });
  }

  getByPlatform(platform: ChannelPlatform): ChannelPluginAPI[] {
    return this.getChannelPlugins()
      .filter((p) => getChannelPlatform(p) === platform)
      .map(getChannelApi);
  }

  async connect(channelPluginId: string): Promise<void> {
    const api = this.getChannel(channelPluginId);
    if (!api) {
      throw new Error(`Channel plugin not found: ${channelPluginId}`);
    }

    emitConnectionEvent(channelPluginId, api.getPlatform(), 'connecting');

    try {
      await api.connect();
    } catch (error) {
      emitConnectionEvent(channelPluginId, api.getPlatform(), 'disconnected');
      throw error;
    }

    // Upsert channels row so channel_messages FK constraint is satisfied
    const plugin = this.pluginRegistry.get(channelPluginId);
    try {
      await channelsRepo.upsert({
        id: channelPluginId,
        type: api.getPlatform(),
        name: plugin?.manifest.name ?? channelPluginId,
        status: 'connected',
      });
    } catch (err) {
      log.warn('Failed to upsert channel row', { channelPluginId, error: err });
    }

    emitConnectionEvent(channelPluginId, api.getPlatform(), 'connected');
  }

  async disconnect(channelPluginId: string): Promise<void> {
    const api = this.getChannel(channelPluginId);
    if (!api) {
      throw new Error(`Channel plugin not found: ${channelPluginId}`);
    }

    await api.disconnect();

    // Update channel status in DB
    try {
      await channelsRepo.updateStatus(channelPluginId, 'disconnected');
    } catch (err) {
      log.warn('Failed to update channel status', { channelPluginId, error: err });
    }

    emitConnectionEvent(channelPluginId, api.getPlatform(), 'disconnected');
  }

  async logout(channelPluginId: string): Promise<void> {
    const api = this.getChannel(channelPluginId);
    if (!api) {
      throw new Error(`Channel plugin not found: ${channelPluginId}`);
    }

    // Use logout() if available (clears session), otherwise fall back to disconnect()
    if (typeof api.logout === 'function') {
      await api.logout();
    } else {
      await api.disconnect();
    }

    // Update channel status in DB
    try {
      await channelsRepo.updateStatus(channelPluginId, 'disconnected');
    } catch (err) {
      log.warn('Failed to update channel status', { channelPluginId, error: err });
    }

    emitConnectionEvent(channelPluginId, api.getPlatform(), 'disconnected');
  }

  /**
   * Auto-connect all channel plugins that have valid configuration.
   * Fire-and-forget — errors are logged but don't block boot.
   */
  async autoConnectChannels(): Promise<void> {
    const channels = this.getChannelPlugins();

    for (const plugin of channels) {
      const api = getChannelApi(plugin);
      const manifest = plugin.manifest;

      // Skip already-connected channels
      if (api.getStatus() === 'connected') continue;

      // Check if the required service has a configured API key
      const requiredServices = manifest.requiredServices as Array<{ name: string }> | undefined;
      // A channel that needs no credentials (WebChat) is always ready. It has to be
      // connected too: that creates the row its stored messages refer to.
      const serviceName = requiredServices?.[0]?.name;

      if (serviceName && !getConfigCenter().isServiceAvailable(serviceName)) {
        log.debug('Skipping auto-connect (service not configured)', {
          pluginId: manifest.id,
          service: serviceName,
        });
        continue;
      }

      try {
        log.info('Auto-connecting channel...', { pluginId: manifest.id });
        await this.connect(manifest.id);
        log.info('Channel auto-connected', { pluginId: manifest.id });
      } catch (error) {
        log.warn('Channel auto-connect failed', {
          pluginId: manifest.id,
          error: getErrorMessage(error),
        });

        // Broadcast error status so UI can display the failure
        wsGateway.broadcast('channel:status', {
          channelId: manifest.id,
          status: 'error',
          error: getErrorMessage(error),
        });
      }
    }
  }

  /** Handle a message that arrived on a channel; see ChannelInbound. */
  processIncomingMessage(message: ChannelIncomingMessage): Promise<void> {
    return this.inbound.process(message);
  }

  // ==========================================================================
  // Private Methods
  // ==========================================================================

  private getChannelPlugins(): Plugin[] {
    return this.pluginRegistry.getAll().filter((p) => p.status === 'enabled' && isChannelPlugin(p));
  }

  private subscribeToEvents(): void {
    try {
      const eventBus = getEventBus();

      // Listen for incoming messages from all channel plugins
      const unsub = eventBus.on<ChannelMessageReceivedData>(
        ChannelEvents.MESSAGE_RECEIVED,
        (event) => {
          const data = event.data;
          // Process asynchronously - don't block the event handler
          this.processIncomingMessage(data.message).catch((error) => {
            log.error('Failed to process incoming message', { error });
          });
        }
      );
      this.unsubscribes.push(unsub);

      log.info('Subscribed to channel events');
    } catch {
      // EventBus not initialized yet - will be wired later
      log.info('EventBus not ready, events will be subscribed later');
    }
  }

  /**
   * Dispose event listeners. Call during shutdown to prevent leaks.
   */
  dispose(): void {
    for (const unsub of this.unsubscribes) {
      unsub();
    }
    this.unsubscribes = [];
    this.inbound.dispose();
    log.info('ChannelService disposed');
  }
}

// ============================================================================
// Singleton
// ============================================================================

let _instance: ChannelServiceImpl | null = null;

export function createChannelServiceImpl(pluginRegistry: PluginRegistry): ChannelServiceImpl {
  _instance = new ChannelServiceImpl(pluginRegistry);
  return _instance;
}

export function getChannelServiceImpl(): ChannelServiceImpl | null {
  return _instance;
}
