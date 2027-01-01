/**
 * The connection to a Telegram bot (grammY): polling, or a webhook when one is set.
 *
 * Commands are in commands.ts, sending in outgoing.ts, files in file-handler.ts.
 */

import { randomBytes, randomInt } from 'node:crypto';
import { Bot, GrammyError } from 'grammy';
import type { Message } from 'grammy/types';
import {
  ChannelEvents,
  type ChannelAttachment,
  type ChannelConnectionEventData,
  type ChannelConnectionStatus,
  type ChannelIncomingMessage,
  type ChannelMessageReceivedData,
  type ChannelOutgoingMessage,
  type ChannelPlatform,
  type ChannelPluginAPI,
} from '@ownpilot/core/channels';
import { createEvent, getEventBus } from '@ownpilot/core/events';
import { channelAssetStore } from '../../../services/channel-asset-store.js';
import { getLog } from '../../../services/log.js';
import { requireSettings } from '../../not-configured.js';
import { getOwnerUserId, isOwner } from '../../../services/pairing-service.js';
import { getErrorMessage } from '../../../utils/common.js';
import { TelegramApprovalHandler } from './approval-handler.js';
import { registerCommands } from './commands.js';
import { describeFiles, downloadFiles, hasFiles } from './file-handler.js';
import { sendAttachment, sendText, toMessageId } from './outgoing.js';
import { TelegramProgressManager } from './progress-manager.js';
import { synthesizeSpeech, toVoiceNote } from './voice.js';
import { registerWebhookHandler, unregisterWebhookHandler } from './webhook.js';

const log = getLog('Telegram');

const RECONNECT = {
  maxAttempts: 10,
  delayMs: 5_000,
  /** After a 409: Telegram needs time to release the connection of the other poller. */
  conflictDelayMs: 15_000,
  maxDelayMs: 120_000,
};

/**
 * Only a connection that lasts this long counts as one, and starts the attempts
 * again from zero: two pollers that displace each other connect for a moment each time.
 */
const STABLE_CONNECTION_MS = 2 * 60_000;

const STATUS_EVENTS: Partial<Record<ChannelConnectionStatus, string>> = {
  connected: ChannelEvents.CONNECTED,
  connecting: ChannelEvents.CONNECTING,
  error: ChannelEvents.ERROR,
};

interface TelegramChannelConfig {
  botToken: string;
  allowedUsers: Set<string>;
  allowedChats: Set<string>;
  voiceReplyMode: string;
  voice?: string;
  voiceSpeed?: number;
  /** Public HTTPS address of the gateway. Without one, the bot polls. */
  webhookUrl: string;
  webhookSecret: string;
}

/** The settings are what the form of the Config Center stored. */
function readConfig(config: Record<string, unknown>): TelegramChannelConfig {
  const text = (key: string) => (typeof config[key] === 'string' ? config[key].trim() : '');
  const list = (key: string) =>
    new Set(
      text(key)
        .split(/[\s,]+/)
        .filter(Boolean)
    );
  return {
    botToken: text('bot_token'),
    allowedUsers: list('allowed_users'),
    allowedChats: list('allowed_chats'),
    voiceReplyMode: text('voice_reply_mode'),
    voice: text('voice_reply_voice') || undefined,
    voiceSpeed: Number(config.voice_reply_speed) || undefined,
    webhookUrl: text('webhook_url').replace(/\/+$/, ''),
    webhookSecret: text('webhook_secret') || randomBytes(32).toString('hex'),
  };
}

export class TelegramChannelAPI implements ChannelPluginAPI {
  private readonly config: TelegramChannelConfig;
  private readonly approvals = new TelegramApprovalHandler();
  private bot: Bot | null = null;
  private status: ChannelConnectionStatus = 'disconnected';
  private reconnectAttempts = 0;
  private reconnectTimer?: NodeJS.Timeout;
  private stableTimer?: NodeJS.Timeout;

  constructor(
    config: Record<string, unknown>,
    private readonly pluginId: string
  ) {
    this.config = readConfig(config);
  }

  // --------------------------------------------------------------------------
  // Connection
  // --------------------------------------------------------------------------

  async connect(): Promise<void> {
    if (this.status === 'connected' || this.status === 'connecting') return;
    requireSettings('Telegram', { 'bot token': this.config.botToken });
    this.clearTimers();
    this.reconnectAttempts = 0;
    await this.open();
  }

  async disconnect(): Promise<void> {
    this.clearTimers();
    this.approvals.clearAll();
    const bot = this.bot;
    this.bot = null;
    this.setStatus('disconnected');
    if (!bot) return;

    // Telegram keeps the messages that arrive from now on, for the next connection.
    if (this.config.webhookUrl) {
      unregisterWebhookHandler();
      await bot.api.deleteWebhook().catch((error) => {
        log.debug('[Telegram] deleteWebhook failed', { error: getErrorMessage(error) });
      });
    } else {
      void bot.stop().catch((error) => {
        log.debug('[Telegram] Stopping the bot failed', { error: getErrorMessage(error) });
      });
    }
  }

  private async open(): Promise<void> {
    this.setStatus('connecting');
    try {
      const bot = this.createBot();
      this.bot = bot;
      if (this.config.webhookUrl) await this.listen(bot);
      else this.poll(bot);
    } catch (error) {
      this.setStatus('error');
      throw error;
    }
  }

  private createBot(): Bot {
    const bot = new Bot(this.config.botToken);
    // First of all: whatever this is (message, command, approval button), it
    // must come from the owner.
    bot.use(async (ctx, next) => {
      if (await this.isAllowedSender(ctx.from?.id, ctx.chat?.id)) await next();
    });
    this.approvals.register(bot);
    registerCommands(bot, this.pluginId);
    bot.on('message', (ctx) => {
      // Not awaited: grammY takes the next update only when this one is done.
      this.receive(bot, ctx.message).catch((error) => {
        log.error('[Telegram] Error handling message:', error);
      });
    });
    bot.catch((error) => log.error('[Telegram] Error handling an update:', error));
    return bot;
  }

  private async listen(bot: Bot): Promise<void> {
    const { webhookUrl, webhookSecret } = this.config;
    await bot.init();
    registerWebhookHandler(bot, webhookSecret);
    await bot.api.setWebhook(`${webhookUrl}/webhooks/telegram/${webhookSecret}`);
    log.info('[Telegram] Bot connected via webhook', { url: webhookUrl });
    this.setStatus('connected');
  }

  /** grammY itself retries when the network or Telegram fails; what ends the polling is final. */
  private poll(bot: Bot): void {
    bot
      .start({
        onStart: () => {
          if (bot !== this.bot) return;
          log.info('[Telegram] Bot connected and polling');
          this.stableTimer = setTimeout(() => (this.reconnectAttempts = 0), STABLE_CONNECTION_MS);
          this.stableTimer.unref?.();
          this.setStatus('connected');
        },
      })
      .catch((error: unknown) => {
        if (bot !== this.bot) return; // disconnected, or replaced
        log.error('[Telegram] Bot polling crashed:', error);
        clearTimeout(this.stableTimer);
        this.setStatus('error');
        const code = error instanceof GrammyError ? error.error_code : undefined;
        // Any other code, such as 401 for a wrong token, would come again.
        if (code === undefined || code === 409) this.reconnectLater(code === 409);
      });
  }

  private reconnectLater(conflict: boolean): void {
    if (this.reconnectAttempts >= RECONNECT.maxAttempts) {
      log.error('[Telegram] Max reconnection attempts reached, giving up');
      return;
    }
    const first = conflict ? RECONNECT.conflictDelayMs : RECONNECT.delayMs;
    const delay = Math.min(first * 2 ** this.reconnectAttempts, RECONNECT.maxDelayMs);
    this.reconnectAttempts++;
    log.info(`[Telegram] Reconnect attempt ${this.reconnectAttempts} in ${delay} ms`);
    this.reconnectTimer = setTimeout(
      () => {
        this.open().catch((error) => log.error('[Telegram] Reconnect attempt failed:', error));
      },
      delay + randomInt(2000)
    );
    this.reconnectTimer.unref?.();
  }

  private clearTimers(): void {
    clearTimeout(this.reconnectTimer);
    clearTimeout(this.stableTimer);
  }

  private setStatus(status: ChannelConnectionStatus): void {
    this.status = status;
    this.emit<ChannelConnectionEventData>(STATUS_EVENTS[status] ?? ChannelEvents.DISCONNECTED, {
      channelPluginId: this.pluginId,
      platform: 'telegram',
      status,
    });
  }

  private emit<T>(event: string, data: T): void {
    try {
      getEventBus().emit(createEvent<T>(event, 'channel', this.pluginId, data));
    } catch (error) {
      log.error(`[Telegram] Failed to emit ${event}:`, error);
    }
  }

  getStatus(): ChannelConnectionStatus {
    return this.status;
  }

  getPlatform(): ChannelPlatform {
    return 'telegram';
  }

  getBotInfo(): { username?: string; firstName?: string } | null {
    if (!this.bot?.isInited()) return null;
    const { username, first_name: firstName } = this.bot.botInfo;
    return { username, firstName };
  }

  // --------------------------------------------------------------------------
  // Sending
  // --------------------------------------------------------------------------

  /** Returns the id of the last message. */
  async sendMessage(message: ChannelOutgoingMessage): Promise<string> {
    if (!this.bot) throw new Error('Telegram bot is not connected');
    const { bot } = this;
    const { platformChatId: chatId, text } = message;
    const { asVoice } = (message.options?.telegram as { asVoice?: boolean } | undefined) ?? {};
    const replyTo = toMessageId(message.replyToId);

    const attachments = [...(message.attachments ?? [])];
    const speech = asVoice && text.trim() ? await this.speak(text) : null;
    if (speech) attachments.push(speech);

    let lastId = '';
    if (text.trim() && !speech) lastId = await sendText(bot, chatId, text, { replyTo });
    for (const attachment of attachments) {
      const file = asVoice ? await toVoiceNote(attachment) : attachment;
      lastId = (await sendAttachment(bot, chatId, file, lastId ? undefined : replyTo)) ?? lastId;
    }
    return lastId;
  }

  /** Null when it does not work: then the text itself is sent. */
  private async speak(text: string): Promise<ChannelAttachment | null> {
    try {
      return await synthesizeSpeech(text, {
        voice: this.config.voice,
        speed: this.config.voiceSpeed,
      });
    } catch (error) {
      log.warn('[Telegram] Failed to synthesize voice reply', { error: getErrorMessage(error) });
      return null;
    }
  }

  shouldReplyWithVoice(message: ChannelIncomingMessage): boolean {
    const { voiceReplyMode } = this.config;
    if (voiceReplyMode === 'always') return true;
    return (
      voiceReplyMode === 'voice_messages' &&
      Boolean(message.attachments?.some((attachment) => attachment.type === 'audio'))
    );
  }

  async sendTyping(platformChatId: string): Promise<void> {
    await this.bot?.api.sendChatAction(platformChatId, 'typing').catch((error: unknown) => {
      log.debug('[Telegram] Typing indicator failed', { chatId: platformChatId, error });
    });
  }

  createProgressManager(chatId: string): TelegramProgressManager | null {
    return this.bot && new TelegramProgressManager(this.bot, chatId);
  }

  /** Asks with buttons. True when approved, false when denied or not answered in time. */
  async requestApproval(
    chatId: string,
    params: { toolName: string; description: string; riskLevel?: string }
  ): Promise<boolean> {
    return this.bot ? this.approvals.request(this.bot, chatId, params) : false;
  }

  // --------------------------------------------------------------------------
  // Receiving
  // --------------------------------------------------------------------------

  /** Before the channel has an owner, messages pass so that `/connect` can be sent. */
  private async isAllowedSender(fromId?: number, chatId?: number): Promise<boolean> {
    const { allowedUsers, allowedChats } = this.config;
    const user = String(fromId ?? '');
    if (allowedUsers.size > 0 && !allowedUsers.has(user)) return false;
    if (allowedChats.size > 0 && !allowedChats.has(String(chatId ?? ''))) return false;
    const owner = await getOwnerUserId('telegram');
    return owner === null || owner === user;
  }

  private async receive(bot: Bot, message: Message): Promise<void> {
    const { from, chat } = message;
    if (from?.is_bot) return; // two bots would answer each other forever
    const text = message.text ?? message.caption ?? '';
    if (!text && !hasFiles(message)) return;

    const id = `${this.pluginId}:${message.message_id}`;
    const userId = String(from?.id ?? '');
    const attachments = await this.readFiles(bot, message, id, userId);

    this.emit<ChannelMessageReceivedData>(ChannelEvents.MESSAGE_RECEIVED, {
      message: {
        id,
        channelPluginId: this.pluginId,
        platform: 'telegram',
        platformChatId: String(chat.id),
        sender: {
          platformUserId: userId,
          platform: 'telegram',
          displayName: [from?.first_name, from?.last_name].filter(Boolean).join(' ') || 'Unknown',
          username: from?.username,
          isBot: from?.is_bot,
        },
        text,
        attachments: attachments.length > 0 ? attachments : undefined,
        replyToId: message.reply_to_message
          ? `${this.pluginId}:${message.reply_to_message.message_id}`
          : undefined,
        timestamp: new Date(message.date * 1000),
        metadata: {
          platformMessageId: message.message_id,
          chatType: chat.type,
          chatTitle: chat.title,
        },
      },
    });
  }

  private async readFiles(
    bot: Bot,
    message: Message,
    messageId: string,
    userId: string
  ): Promise<ChannelAttachment[]> {
    if (!hasFiles(message)) return [];
    // Without an owner, anyone can write: do not fetch or store their files.
    if (!(await isOwner('telegram', userId))) return describeFiles(message);
    return channelAssetStore.persistIncomingAttachments({
      messageId,
      channelPluginId: this.pluginId,
      platform: 'telegram',
      platformChatId: String(message.chat.id),
      attachments: await downloadFiles(bot, message),
    });
  }
}
