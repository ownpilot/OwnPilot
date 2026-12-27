/**
 * Everything that tells the owner something goes through here: `notifyOwner()`
 * for the web interface and a channel, `sendToOwner()` for a channel only. The
 * router picks the channel by the owner's preferences and keeps quiet hours.
 */

import { randomUUID } from 'node:crypto';
import { getChannelService } from '@ownpilot/core/channels';
import { getEventSystem } from '@ownpilot/core/events';
import type {
  Notification,
  NotificationResult,
  NotificationPreferences,
  INotificationRouter,
} from '@ownpilot/core/channels';
import type { NotificationPriority } from '@ownpilot/core/channels';
import { LOCAL_OWNER_ID } from '../config/defaults.js';
import { getLog } from './log.js';
import { getOwnerChatId } from './pairing-service.js';

const log = getLog('NotificationRouter');

/** Priority ordering for comparison */
const PRIORITY_ORDER: Record<NotificationPriority, number> = {
  low: 0,
  normal: 1,
  high: 2,
  urgent: 3,
};

/** Which channel to try first without preferences: messengers before mail, and SMS last, because it costs. */
const DEFAULT_ORDER = ['telegram', 'whatsapp', 'discord', 'slack', 'matrix', 'email', 'sms'];

function defaultRank(platform: string): number {
  const rank = DEFAULT_ORDER.indexOf(platform);
  return rank === -1 ? DEFAULT_ORDER.length : rank;
}

/** Preferences persisted via settings repo with in-memory cache */
import { settingsRepo } from '../db/repositories/index.js';
const PREFS_KEY_PREFIX = 'notification_prefs:';
const preferencesCache = new Map<string, NotificationPreferences>();

/** Default preferences for users without explicit settings */
const DEFAULT_PREFERENCES: Omit<NotificationPreferences, 'userId'> = {
  channelPriority: [], // empty = DEFAULT_ORDER
  quietHoursMinPriority: 'high',
  minPriority: 'low',
};

/**
 * Check if current time (of the server, like the schedules) falls within quiet hours.
 */
function isQuietHours(start?: string, end?: string): boolean {
  if (!start || !end) return false;

  const now = new Date();
  const currentMinutes = now.getHours() * 60 + now.getMinutes();

  const startParts = start.split(':').map(Number);
  const endParts = end.split(':').map(Number);
  const startMinutes = (startParts[0] ?? 0) * 60 + (startParts[1] ?? 0);
  const endMinutes = (endParts[0] ?? 0) * 60 + (endParts[1] ?? 0);

  if (startMinutes <= endMinutes) {
    // Same day range (e.g., 09:00 - 17:00)
    return currentMinutes >= startMinutes && currentMinutes < endMinutes;
  } else {
    // Overnight range (e.g., 22:00 - 07:00)
    return currentMinutes >= startMinutes || currentMinutes < endMinutes;
  }
}

/**
 * The chat a user-facing notification is delivered to on a platform: the
 * owner's paired chat (set by `/connect`). The OwnPilot userId ('default') and
 * a literal 'broadcast' are not chats on any platform — Telegram & co. reject
 * them and WebChat silently drops them while reporting success. Throws when
 * the platform has no paired owner so the caller records it and moves on.
 */
async function resolveOwnerChat(platform: string | undefined): Promise<string> {
  const chatId = platform ? await getOwnerChatId(platform) : null;
  if (!chatId) throw new Error(`No paired owner chat on platform '${platform ?? 'unknown'}'`);
  return chatId;
}

function textOf({ title, body }: Notification): string {
  return title ? `${title}\n\n${body}` : body;
}

export class NotificationRouter implements INotificationRouter {
  async notify(userId: string, notification: Notification): Promise<NotificationResult> {
    const prefs = (await this.getPreferences(userId)) ?? {
      userId,
      ...DEFAULT_PREFERENCES,
    };

    // Check minimum priority
    if (PRIORITY_ORDER[notification.priority] < PRIORITY_ORDER[prefs.minPriority]) {
      log.debug('Notification filtered by minPriority', {
        id: notification.id,
        priority: notification.priority,
        minPriority: prefs.minPriority,
      });
      return { attempted: [], delivered: [], failed: [] };
    }

    // Check quiet hours
    if (isQuietHours(prefs.quietHoursStart, prefs.quietHoursEnd)) {
      if (PRIORITY_ORDER[notification.priority] < PRIORITY_ORDER[prefs.quietHoursMinPriority]) {
        log.debug('Notification deferred by quiet hours', {
          id: notification.id,
          priority: notification.priority,
        });
        return { attempted: [], delivered: [], failed: [] };
      }
    }

    // Determine channel order
    const channelService = getChannelService();
    const allChannels = channelService.listChannels();
    const connectedChannels = allChannels.filter((ch) => ch.status === 'connected');

    let channelOrder: string[];
    if (prefs.channelPriority.length > 0) {
      // Use user's preferred order, only including connected channels
      const connectedIds = new Set(connectedChannels.map((ch) => ch.pluginId));
      channelOrder = prefs.channelPriority.filter((id) => connectedIds.has(id));
    } else {
      channelOrder = [...connectedChannels]
        .sort((a, b) => defaultRank(a.platform) - defaultRank(b.platform))
        .map((ch) => ch.pluginId);
    }

    const result: NotificationResult = {
      attempted: [],
      delivered: [],
      failed: [],
    };

    const platformById = new Map(connectedChannels.map((ch) => [ch.pluginId, ch.platform]));

    // Try channels in priority order until one succeeds
    for (const channelId of channelOrder) {
      result.attempted.push(channelId);

      try {
        await channelService.send(channelId, {
          platformChatId: await resolveOwnerChat(platformById.get(channelId)),
          text: textOf(notification),
        });
        result.delivered.push(channelId);
        // Stop after first successful delivery
        break;
      } catch (error) {
        result.failed.push({
          channelId,
          error: String(error),
        });
        log.warn('Notification delivery failed, trying next channel', {
          channelId,
          error: String(error),
        });
      }
    }

    if (result.delivered.length === 0 && channelOrder.length > 0) {
      log.error('Notification delivery failed on all channels', {
        id: notification.id,
        attempted: result.attempted,
      });
    }

    return result;
  }

  async notifyChannel(
    channelId: string,
    chatId: string,
    notification: Notification
  ): Promise<string> {
    const channelService = getChannelService();
    return channelService.send(channelId, {
      platformChatId: chatId,
      text: textOf(notification),
    });
  }

  async broadcast(notification: Notification): Promise<NotificationResult> {
    const channelService = getChannelService();
    const allChannels = channelService.listChannels();
    const connectedChannels = allChannels.filter((ch) => ch.status === 'connected');

    const result: NotificationResult = {
      attempted: [],
      delivered: [],
      failed: [],
    };

    const promises = connectedChannels.map(async (ch) => {
      result.attempted.push(ch.pluginId);
      try {
        await channelService.send(ch.pluginId, {
          platformChatId: await resolveOwnerChat(ch.platform),
          text: textOf(notification),
        });
        result.delivered.push(ch.pluginId);
      } catch (error) {
        result.failed.push({
          channelId: ch.pluginId,
          error: String(error),
        });
      }
    });

    await Promise.allSettled(promises);
    return result;
  }

  async getPreferences(userId: string): Promise<NotificationPreferences | null> {
    // Check cache first
    const cached = preferencesCache.get(userId);
    if (cached) return cached;

    // Load from DB
    const stored = settingsRepo.get<string>(`${PREFS_KEY_PREFIX}${userId}`);
    if (stored) {
      try {
        const prefs = JSON.parse(stored) as NotificationPreferences;
        preferencesCache.set(userId, prefs);
        return prefs;
      } catch {
        return null;
      }
    }
    return null;
  }

  async setPreferences(prefs: NotificationPreferences): Promise<void> {
    await settingsRepo.set(`${PREFS_KEY_PREFIX}${prefs.userId}`, JSON.stringify(prefs));
    preferencesCache.set(prefs.userId, prefs);
    log.info('Notification preferences updated', { userId: prefs.userId });
  }
}

// Singleton
let _router: NotificationRouter | null = null;

export function getNotificationRouter(): NotificationRouter {
  if (!_router) {
    _router = new NotificationRouter();
  }
  return _router;
}

export function resetNotificationRouter(): void {
  _router = null;
}

/**
 * Helper to create a Notification object.
 */
export function createNotification(
  title: string,
  body: string,
  options?: {
    priority?: NotificationPriority;
    source?: string;
    metadata?: Record<string, unknown>;
  }
): Notification {
  return {
    id: randomUUID(),
    title,
    body,
    priority: options?.priority ?? 'normal',
    source: options?.source ?? 'system',
    metadata: options?.metadata,
    createdAt: new Date(),
  };
}

export interface OwnerMessage {
  title?: string;
  priority?: NotificationPriority;
  /** What it comes from, such as 'reminder' */
  source: string;
}

/** Sends a text to the owner over the first channel that works. Gives its platform, or null. */
export async function sendToOwner(text: string, about: OwnerMessage): Promise<string | null> {
  try {
    const { delivered } = await getNotificationRouter().notify(
      LOCAL_OWNER_ID,
      createNotification(about.title ?? '', text, about)
    );
    const channel = getChannelService()
      .listChannels()
      .find((c) => c.pluginId === delivered[0]);
    return channel?.platform ?? delivered[0] ?? null;
  } catch (error) {
    log.warn('The owner could not be told over a channel', { error: String(error) });
    return null;
  }
}

/**
 * Tells the owner something, in the web interface and over a channel. Gives
 * where it arrived: an empty list means that nobody has seen it.
 */
export async function notifyOwner(
  text: string,
  about: OwnerMessage & { type?: 'info' | 'warning' | 'error' | 'success' }
): Promise<string[]> {
  const arrived: string[] = [];
  const platform = await sendToOwner(text, about);
  if (platform) arrived.push(platform);
  try {
    getEventSystem().emit('gateway.system.notification', about.source, {
      type: about.type ?? (about.priority === 'urgent' ? 'warning' : 'info'),
      message: about.title ? `${about.title}: ${text}` : text,
      action: about.source,
    });
    // Imported here: the WebSocket server loads the tools, which come back to this file.
    const { wsGateway } = await import('../ws/server.js');
    if (wsGateway.connectionCount > 0) arrived.push('web');
  } catch (error) {
    log.warn('The owner could not be told in the web interface', { error: String(error) });
  }
  return arrived;
}
