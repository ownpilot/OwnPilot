/**
 * WhatsApp channel on Baileys, the protocol of WhatsApp Web: the owner links
 * their own account with a QR code. The assistant reads only the owner's chat
 * with themselves. See WHATSAPP-GUIDE.md, also for what avoids a ban.
 */

import makeWASocket, {
  Browsers,
  DisconnectReason,
  downloadMediaMessage,
  fetchLatestBaileysVersion,
  makeCacheableSignalKeyStore,
  proto,
  useMultiFileAuthState,
  type BaileysEventMap,
  type WAMessage,
  type WASocket,
} from '@whiskeysockets/baileys';
import type { Boom } from '@hapi/boom';
import pino from 'pino';
import {
  ChannelEvents,
  type ChannelAttachment,
  type ChannelConnectionEventData,
  type ChannelConnectionStatus,
  type ChannelMessageReceivedData,
  type ChannelOutgoingMessage,
  type ChannelPlatform,
  type ChannelPluginAPI,
} from '@ownpilot/core/channels';
import { createEvent, getEventBus } from '@ownpilot/core/events';
import { silentCatch } from '@ownpilot/core/utils';
import { channelAssetStore } from '../../../services/channel-asset-store.js';
import { getLog } from '../../../services/log.js';
import { boundedMapSet, boundedSetAdd } from '../../../utils/bounded.js';
import { getErrorMessage } from '../../../utils/common.js';
import { SimpleTTLCache } from '../../../utils/simple-ttl-cache.js';
import { wsGateway } from '../../../ws/server.js';
import { splitMessage, toPlatformMessageId } from '../../utils/message-utils.js';
import { GroupList, toGroup, type WhatsAppGroup } from './groups.js';
import { toHistoryRows } from './history.js';
import { isGroupJid, jidUser, ownChatJid, toJid, type OwnAccount } from './jid.js';
import { messageTime, readContent, type MessageContent } from './message-content.js';
import { jitter, SendPacer, sleep } from './send-pacer.js';
import { clearSession, getSessionDir } from './session-store.js';

const log = getLog('WhatsApp');

const MAX_MESSAGE_LENGTH = 4096;
/** An attachment is held in memory and goes to the model. */
const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;
const RETRY_CACHE_SIZE = 500;
const SEEN_IDS_SIZE = 5000;

/** WhatsApp has closed the session for good; trying again makes a ban worse. */
const PERMANENT_CODES = new Set<number | undefined>([DisconnectReason.loggedOut, 402, 403, 406]);
/** Another client took the connection. Three in a row is a fight we must not win. */
const REPLACED_CODE = 440;
const MAX_REPLACED = 3;
/** Each fight has short connections in between, so only a longer one ends the count. */
const STABLE_CONNECTION_MS = 2 * 60_000;
/** After this many quick attempts a linked computer is probably offline: try rarely, but go on. */
const MAX_QUICK_RECONNECTS = 10;
const SLOW_RECONNECT_MS = 10 * 60_000;

const STATUS_EVENTS = {
  connecting: ChannelEvents.CONNECTING,
  connected: ChannelEvents.CONNECTED,
  reconnecting: ChannelEvents.RECONNECTING,
  error: ChannelEvents.ERROR,
  disconnected: ChannelEvents.DISCONNECTED,
} satisfies Record<ChannelConnectionStatus, string>;

// Silent in production: Baileys logs addresses and message texts.
const baileysLogger = pino({ level: process.env.NODE_ENV === 'production' ? 'silent' : 'warn' });

export class WhatsAppChannelAPI implements ChannelPluginAPI {
  private readonly configuredPhone: string;
  private sock: WASocket | null = null;
  private status: ChannelConnectionStatus = 'disconnected';
  private qrCode: string | null = null;

  /** Connecting and logging out, one after the other. */
  private operation: Promise<unknown> = Promise.resolve();
  private reconnectTimer: NodeJS.Timeout | undefined;
  private stableTimer: NodeJS.Timeout | undefined;
  private reconnects = 0;
  /** False until the QR code has been scanned. */
  private isLinked = false;
  private replacedInARow = 0;

  private readonly pacer = new SendPacer();
  private readonly groups = new GroupList();
  private historyQueue: Promise<void> = Promise.resolve();

  /** WhatsApp asks for a message again when the other side could not decrypt it. */
  private readonly recentMessages = new Map<string, proto.IMessage>();
  /** Messages are delivered again after a reconnect; ours come back in the own chat. */
  private readonly seenIds = new Set<string>();
  private readonly retryCounters = new SimpleTTLCache<number>(5 * 60_000);
  private readonly deviceCache = new SimpleTTLCache<string[]>(5 * 60_000);

  constructor(
    config: Record<string, unknown>,
    private readonly pluginId: string
  ) {
    // Optional: a connected account knows its own number.
    this.configuredPhone = String(config.my_phone ?? '').replace(/\D/g, '');
  }

  // ==========================================================================
  // Connection
  // ==========================================================================

  connect(): Promise<void> {
    return this.exclusive(async () => {
      if (this.status === 'connected' || this.status === 'connecting') return;
      this.dropSocket()?.end(undefined);
      this.setStatus('connecting');
      try {
        await this.openSocket();
      } catch (error) {
        if (this.getStatus() === 'connecting') this.setStatus('error');
        throw new Error(`Failed to connect WhatsApp: ${getErrorMessage(error)}`);
      }
    });
  }

  /** Close the connection and keep the session: connecting again needs no QR code. */
  async disconnect(): Promise<void> {
    this.dropSocket()?.end(undefined);
    this.qrCode = null;
    this.reconnects = 0;
    this.setStatus('disconnected');
  }

  /** Unlink this device and delete the session. Connecting again needs a new QR code. */
  logout(): Promise<void> {
    const sock = this.dropSocket();
    this.qrCode = null;
    this.reconnects = 0;
    this.replacedInARow = 0;
    this.setStatus('disconnected');
    return this.exclusive(async () => {
      try {
        await sock?.logout();
      } catch (err) {
        log.debug('WhatsApp was already disconnected at logout:', err);
        sock?.end(undefined);
      }
      await this.deleteSession();
    });
  }

  private exclusive<T>(run: () => Promise<T>): Promise<T> {
    const result = this.operation.then(run);
    this.operation = result.catch(silentCatch('whatsapp.operation')); // the caller gets it
    return result;
  }

  private async openSocket(): Promise<void> {
    const { state, saveCreds } = await useMultiFileAuthState(getSessionDir(this.pluginId));
    const { version } = await fetchLatestBaileysVersion();
    // Disconnected by the owner in the meantime.
    if (this.status !== 'connecting') return;
    this.isLinked = Boolean(state.creds.me);

    const sock = makeWASocket({
      version,
      auth: {
        creds: state.creds,
        keys: makeCacheableSignalKeyStore(state.keys, baileysLogger),
      },
      logger: baileysLogger,
      browser: Browsers.appropriate('Chrome'),
      markOnlineOnConnect: false,
      generateHighQualityLinkPreview: false,
      syncFullHistory: false,
      // Without this, messaging-history.set never fires.
      shouldSyncHistoryMessage: () => true,
      connectTimeoutMs: 30_000,
      keepAliveIntervalMs: 30_000,
      retryRequestDelayMs: 350,
      maxMsgRetryCount: 4,
      msgRetryCounterCache: this.retryCounters as never,
      userDevicesCache: this.deviceCache as never,
      transactionOpts: { maxCommitRetries: 10, delayBetweenTriesMs: 3000 },
      // Undefined means "unknown"; an empty message would be sent as it is.
      getMessage: async (key) => this.recentMessages.get(key.id ?? ''),
    });
    this.sock = sock;
    sock.ev.on('creds.update', saveCreds);
    sock.ev.on('connection.update', (update) => this.onConnectionUpdate(update));
    sock.ev.on('messages.upsert', (upsert) => this.onMessages(upsert));
    sock.ev.on('messaging-history.set', (history) => {
      this.historyQueue = this.historyQueue.then(() => this.saveHistory(history));
    });
  }

  /** Forget the socket and everything that belongs to it. The caller ends it. */
  private dropSocket(): WASocket | null {
    clearTimeout(this.reconnectTimer);
    clearTimeout(this.stableTimer);
    this.groups.clear();
    const { sock } = this;
    this.sock = null;
    sock?.ev.removeAllListeners('creds.update');
    sock?.ev.removeAllListeners('connection.update');
    sock?.ev.removeAllListeners('messages.upsert');
    sock?.ev.removeAllListeners('messaging-history.set');
    return sock;
  }

  private onConnectionUpdate(update: BaileysEventMap['connection.update']): void {
    if (update.qr) {
      this.qrCode = update.qr;
      log.info('WhatsApp waits for the QR code to be scanned');
      this.broadcast('channel:qr', { channelId: this.pluginId, qr: update.qr });
    }
    if (update.connection === 'open') this.onOpen();
    if (update.connection === 'close') {
      this.onClose((update.lastDisconnect?.error as Boom | undefined)?.output?.statusCode);
    }
  }

  private onOpen(): void {
    this.qrCode = null;
    this.reconnects = 0;
    this.stableTimer = setTimeout(() => {
      this.replacedInARow = 0;
    }, STABLE_CONNECTION_MS);
    this.stableTimer.unref();
    this.setStatus('connected');
    // A person is not online all day.
    this.sock?.sendPresenceUpdate('unavailable').catch(silentCatch('whatsapp.presence'));
    this.broadcast('channel:status', {
      channelId: this.pluginId,
      status: 'connected',
      botInfo: this.getBotInfo(),
    });
  }

  private onClose(code: number | undefined): void {
    this.dropSocket();
    this.qrCode = null; // no longer valid
    if (PERMANENT_CODES.has(code)) {
      log.error(`WhatsApp ended the session (code ${code}); a new QR code is needed`);
      this.setStatus('disconnected');
      // Before the next connect, which would otherwise use the dead session.
      void this.exclusive(() => this.deleteSession());
      return;
    }

    this.replacedInARow = code === REPLACED_CODE ? this.replacedInARow + 1 : 0;
    if (this.replacedInARow >= MAX_REPLACED) {
      log.error('WhatsApp is used by another client; not connecting again, to avoid a ban');
      this.setStatus('error');
      return;
    }

    if (this.reconnects >= MAX_QUICK_RECONNECTS && !this.isLinked) {
      log.warn('Nobody scanned the WhatsApp QR code; not asking for another one');
      this.reconnects = 0;
      this.setStatus('disconnected');
      return;
    }

    const base = code === REPLACED_CODE ? 10_000 : 3_000;
    const delay =
      this.reconnects < MAX_QUICK_RECONNECTS
        ? Math.min(base * 2 ** this.reconnects * jitter(0.5, 1.5), 120_000)
        : SLOW_RECONNECT_MS * jitter(0.8, 1.2);
    this.reconnects++;
    log.warn(`WhatsApp disconnected (code ${code}), reconnecting in ${Math.round(delay)} ms`);
    this.setStatus('reconnecting');
    this.reconnectTimer = setTimeout(() => {
      this.connect().catch((err: unknown) => log.error('WhatsApp reconnect failed:', err));
    }, delay);
    this.reconnectTimer.unref();
  }

  private async deleteSession(): Promise<void> {
    try {
      await clearSession(this.pluginId);
    } catch (err) {
      log.warn('Failed to delete the WhatsApp session:', err);
    }
  }

  private setStatus(status: ChannelConnectionStatus): void {
    if (status === this.status) return;
    this.status = status;
    log.info(`WhatsApp ${status}`);
    try {
      getEventBus().emit(
        createEvent<ChannelConnectionEventData>(STATUS_EVENTS[status], 'channel', this.pluginId, {
          channelPluginId: this.pluginId,
          platform: 'whatsapp',
          status,
        })
      );
    } catch {
      // The event bus may not be there yet at startup.
    }
  }

  private broadcast(...args: Parameters<typeof wsGateway.broadcast>): void {
    try {
      wsGateway.broadcast(...args);
    } catch {
      // The WebSocket server may not be there yet at startup.
    }
  }

  private connectedSocket(): WASocket {
    if (!this.sock || this.status !== 'connected') throw new Error('WhatsApp is not connected');
    return this.sock;
  }

  private ownAccount(): OwnAccount {
    const user = this.sock?.user;
    return { phone: user?.id ? jidUser(user.id) : this.configuredPhone, lid: user?.lid };
  }

  // ==========================================================================
  // Status
  // ==========================================================================

  getStatus(): ChannelConnectionStatus {
    return this.status;
  }

  getPlatform(): ChannelPlatform {
    return 'whatsapp';
  }

  /** The QR code to scan, or null when none is waiting. */
  getQrCode(): string | null {
    return this.qrCode;
  }

  getBotInfo(): { username?: string; firstName?: string } | null {
    const { phone } = this.ownAccount();
    return phone ? { username: phone, firstName: this.sock?.user?.name ?? undefined } : null;
  }

  // ==========================================================================
  // Groups (read by the channel routes)
  // ==========================================================================

  async listGroups(
    includeParticipants = false
  ): Promise<WhatsAppGroup[] | Array<Omit<WhatsAppGroup, 'participants'>>> {
    const groups = await this.groups.get(this.connectedSocket());
    return includeParticipants ? groups : groups.map(({ participants: _, ...group }) => group);
  }

  async getGroup(groupJid: string): Promise<WhatsAppGroup> {
    if (!isGroupJid(groupJid)) throw new Error('Invalid group JID: expected @g.us suffix');
    return toGroup(await this.connectedSocket().groupMetadata(groupJid));
  }

  // ==========================================================================
  // Sending
  // ==========================================================================

  async sendMessage(message: ChannelOutgoingMessage): Promise<string> {
    this.connectedSocket();
    return this.pacer.inOrder(() => this.sendParts(message));
  }

  private async sendParts(message: ChannelOutgoingMessage): Promise<string> {
    const jid = toJid(message.platformChatId);
    const isOwnChat = ownChatJid({ remoteJid: jid }, this.ownAccount()) !== null;
    const replyToId = message.replyToId && toPlatformMessageId(message.replyToId);
    let quoted = replyToId
      ? { key: { remoteJid: jid, id: replyToId, fromMe: isOwnChat }, message: {} }
      : undefined;

    let lastId = '';
    for (const text of splitMessage(message.text, MAX_MESSAGE_LENGTH)) {
      await this.pacer.waitForTurn(jid);
      if (!isOwnChat) await this.pretendTyping(jid, text);
      // Asked again: the connection may have changed during the wait.
      const sent = await this.connectedSocket().sendMessage(jid, { text }, { quoted });
      this.pacer.sent(jid);
      quoted = undefined;
      lastId = sent?.key.id ?? '';
      if (lastId) boundedSetAdd(this.seenIds, lastId, SEEN_IDS_SIZE);
    }
    if (!isOwnChat) {
      this.sock?.sendPresenceUpdate('unavailable').catch(silentCatch('whatsapp.presence'));
    }
    return lastId;
  }

  async sendTyping(platformChatId: string): Promise<void> {
    await this.sock
      ?.sendPresenceUpdate('composing', toJid(platformChatId))
      .catch(silentCatch('whatsapp.typing'));
  }

  /** Come online and type for one to five seconds, as a person does. */
  private async pretendTyping(jid: string, text: string): Promise<void> {
    try {
      const sock = this.connectedSocket();
      await sock.sendPresenceUpdate('available');
      await sock.presenceSubscribe(jid);
      await sock.sendPresenceUpdate('composing', jid);
      await sleep(Math.min(Math.max(text.length * 50, 1000), 5000) * jitter(0.7, 1.3));
      await sock.sendPresenceUpdate('paused', jid);
    } catch {
      // Never a reason not to send.
    }
  }

  // ==========================================================================
  // Receiving
  // ==========================================================================

  private onMessages({ messages, type }: BaileysEventMap['messages.upsert']): void {
    for (const msg of messages) {
      if (msg.key.id && msg.message) {
        boundedMapSet(this.recentMessages, msg.key.id, msg.message, RETRY_CACHE_SIZE);
      }
      // "append" is a message that was sent from here or is old.
      if (type !== 'notify') continue;
      this.receive(msg).catch((err: unknown) => {
        log.error('Failed to handle WhatsApp message:', err);
      });
    }
  }

  private async receive(msg: WAMessage): Promise<void> {
    const own = this.ownAccount();
    const jid = ownChatJid(msg.key, own);
    const platformMessageId = msg.key.id;
    if (!jid || !platformMessageId || this.seenIds.has(platformMessageId)) return;
    const content = readContent(msg);
    if (!content) return;
    boundedSetAdd(this.seenIds, platformMessageId, SEEN_IDS_SIZE);

    const id = `${this.pluginId}:${platformMessageId}`;
    const attachments = content.media && [await this.loadAttachment(msg, content.media)];
    const displayName = msg.pushName || own.phone;
    getEventBus().emit(
      createEvent<ChannelMessageReceivedData>(
        ChannelEvents.MESSAGE_RECEIVED,
        'channel',
        this.pluginId,
        {
          message: {
            id,
            channelPluginId: this.pluginId,
            platform: 'whatsapp',
            platformChatId: own.phone,
            sender: {
              platformUserId: own.phone,
              platform: 'whatsapp',
              displayName,
              username: own.phone,
            },
            text: content.text || '[Attachment]',
            attachments:
              attachments &&
              (await channelAssetStore.persistIncomingAttachments({
                messageId: id,
                channelPluginId: this.pluginId,
                platform: 'whatsapp',
                platformChatId: own.phone,
                attachments,
              })),
            timestamp: messageTime(msg) ?? new Date(),
            metadata: {
              platformMessageId,
              jid,
              isGroup: false,
              pushName: msg.pushName || undefined,
            },
          },
        }
      )
    );
  }

  /** Without its data when it is too large or cannot be downloaded. */
  private async loadAttachment(
    msg: WAMessage,
    { size, ...attachment }: NonNullable<MessageContent['media']>
  ): Promise<ChannelAttachment> {
    try {
      if (size !== undefined && size > MAX_ATTACHMENT_BYTES) throw new Error('too large');
      // The size in the message is only what the sender says.
      const chunks: Buffer[] = [];
      let received = 0;
      for await (const chunk of await downloadMediaMessage(msg, 'stream', {})) {
        received += (chunk as Buffer).length;
        if (received > MAX_ATTACHMENT_BYTES) throw new Error('too large');
        chunks.push(chunk as Buffer);
      }
      return { ...attachment, data: new Uint8Array(Buffer.concat(chunks)) };
    } catch (err) {
      log.warn('WhatsApp attachment not downloaded', { error: getErrorMessage(err) });
      return attachment;
    }
  }

  private async saveHistory({
    messages,
    syncType,
  }: BaileysEventMap['messaging-history.set']): Promise<void> {
    try {
      const type = proto.HistorySync.HistorySyncType[syncType ?? -1] ?? 'unknown';
      const rows = toHistoryRows(messages, this.pluginId, this.ownAccount(), type);
      if (rows.length === 0) return;
      // Not answered when WhatsApp delivers them once more.
      for (const row of rows) boundedSetAdd(this.seenIds, row.externalId, SEEN_IDS_SIZE);
      const { ChannelMessagesRepository } =
        await import('../../../db/repositories/channels/messages.js');
      const saved = await new ChannelMessagesRepository().createBatch(rows);
      log.info(`Saved ${saved} of ${rows.length} past WhatsApp messages (${type})`);
    } catch (err) {
      log.error('Failed to save past WhatsApp messages:', err);
    }
  }
}
