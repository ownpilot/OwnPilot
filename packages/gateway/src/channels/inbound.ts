/**
 * What happens to a message that arrives on a channel: who sent it, is it a
 * command, store it, find its conversation, answer it.
 *
 * Channels are for the owner. Nobody else gets an answer, and so nobody else
 * gets an error message either. The only replies to others are the ones that
 * lead to a claim: `/connect` and the notice of a channel without an owner.
 */

import { randomUUID } from 'node:crypto';
import {
  ChannelEvents,
  type ChannelIncomingMessage,
  type ChannelPluginAPI,
  type ChannelUserFirstSeenData,
} from '@ownpilot/core/channels';
import { getEventBus, createEvent } from '@ownpilot/core/events';
import { getMessageBus, getSessionService, hasSessionService } from '@ownpilot/core/services';
import { silentCatch } from '@ownpilot/core/utils';
import type {
  ChannelSessionEntity,
  ChannelSessionsRepository,
} from '../db/repositories/channels/sessions.js';
import type { ChannelUsersRepository } from '../db/repositories/channels/users.js';
import type { ChannelMessagesRepository } from '../db/repositories/channels/messages.js';
import { LOCAL_OWNER_ID } from '../config/defaults.js';
import { channelAssetStore } from '../services/channel-asset-store.js';
import { clearChannelSession } from '../services/conversation-service.js';
import { getLog } from '../services/log.js';
import { autoClaimOwnership, claimOwnership, getOwnerUserId } from '../services/pairing-service.js';
import { getErrorMessage } from '../utils/common.js';
import { wsGateway } from '../ws/server.js';
import { bridgeIncomingMessage } from './bridge-runtime.js';
import { createChannelConversation, processViaBus } from './channel-ai-routing.js';
import { InboundFloodGuard } from './flood-guard.js';

const log = getLog('ChannelInbound');

/** A "Thinking..." message that is updated in place and becomes the answer. */
interface ProgressMessage {
  start(text?: string): Promise<string>;
  update(text: string): void;
  finish(text: string): Promise<string>;
  cancel(): Promise<void>;
}

/** What some channels can do beyond ChannelPluginAPI. */
interface ReplyApi extends ChannelPluginAPI {
  createProgressManager?(chatId: string): ProgressMessage | null;
  shouldReplyWithVoice?(message: ChannelIncomingMessage): Promise<boolean> | boolean;
}

interface InboundDeps {
  usersRepo: ChannelUsersRepository;
  sessionsRepo: ChannelSessionsRepository;
  messagesRepo: ChannelMessagesRepository;
  getChannel(channelPluginId: string): ChannelPluginAPI | undefined;
}

const ACTIVATION_NOTICE =
  `👋 This OwnPilot assistant has not been activated yet.\n\n` +
  `If you are the owner, open the OwnPilot console or web UI (Channels) ` +
  `to get your pairing key, then send:\n/connect YOUR-KEY`;

/** The platform knows no message that was written in the web UI. */
function answeredId(message: ChannelIncomingMessage): string | undefined {
  return message.metadata?.fromWebUI ? undefined : message.id;
}

function errorReply(error: unknown): string {
  // Only the owner gets this far, and this one says which setting to change.
  const reason = getErrorMessage(error);
  if (reason.includes('OWNPILOT_ALLOW_LOCAL_LLM_URL')) return reason;
  return /provider|model|api.?key|unauthorized|401|no.*configured/i.test(reason)
    ? 'No AI provider configured. Please set up an API key (e.g. OpenAI, Anthropic) in OwnPilot Settings or Config Center.'
    : 'Sorry, I encountered an internal error. Please try again.';
}

export class ChannelInbound {
  private readonly sessionLocks = new Map<string, Promise<void>>();
  private readonly floodGuard = new InboundFloodGuard();

  constructor(private readonly deps: InboundDeps) {}

  /** Never rejects. */
  async process(message: ChannelIncomingMessage): Promise<void> {
    try {
      const channelUserId = await this.admit(message);
      if (channelUserId) await this.answer(message, channelUserId);
    } catch (error) {
      log.error('Error processing message', { error });
    }
  }

  dispose(): void {
    this.sessionLocks.clear();
  }

  // ==========================================================================
  // Who and what
  // ==========================================================================

  /** Handles everything that needs no AI. Returns the channel user when the owner waits for an answer. */
  private async admit(message: ChannelIncomingMessage): Promise<string | null> {
    // Before any DB or LLM work, so that one sender cannot exhaust resources.
    if (this.floodGuard.shouldDrop(message.channelPluginId, message.sender.platformUserId)) {
      return null;
    }

    const channelUser = await this.deps.usersRepo.findOrCreate({
      platform: message.platform,
      platformUserId: message.sender.platformUserId,
      // From the web UI the sender is "Web UI", which is not the name of the owner.
      displayName: message.metadata?.fromWebUI ? undefined : message.sender.displayName,
      platformUsername: message.sender.username,
      avatarUrl: message.sender.avatarUrl,
    });
    if (channelUser.created) this.announceNewUser(message);

    if (channelUser.isBlocked) {
      log.info('Blocked user message ignored', {
        displayName: message.sender.displayName,
        platform: message.platform,
      });
      return null;
    }

    // Groups are stored and shown, never answered (automatic replies get accounts banned).
    if (message.metadata?.isGroup === true) {
      if (await this.store(message)) this.show(message);
      return null;
    }

    // Before the owner check: this is how a channel gets its owner.
    if (message.text.startsWith('/connect ')) {
      await this.connect(message);
      return null;
    }

    if (!(await this.isFromOwner(message))) return null;

    if (!channelUser.isVerified) {
      await this.deps.usersRepo.markVerified(channelUser.id, LOCAL_OWNER_ID, 'whitelist');
    }

    if (message.text.trim() === '/clear') {
      await this.clear(message, channelUser.id);
      return null;
    }

    return channelUser.id;
  }

  private announceNewUser(message: ChannelIncomingMessage): void {
    try {
      getEventBus().emit(
        createEvent<ChannelUserFirstSeenData>(
          ChannelEvents.USER_FIRST_SEEN,
          'channel',
          'channel-service',
          {
            platform: message.platform,
            user: message.sender,
            channelPluginId: message.channelPluginId,
          }
        )
      );
    } catch {
      // EventBus not initialized yet
    }
  }

  private async isFromOwner(message: ChannelIncomingMessage): Promise<boolean> {
    const { platform, channelPluginId, platformChatId } = message;
    const sender = message.sender.platformUserId;

    const owner = await getOwnerUserId(platform);
    if (owner !== null) {
      if (sender === owner) return true;
      log.debug('Dropping message from someone other than the owner', { platform, sender });
      return false;
    }

    if (platform === 'whatsapp') {
      // A chat with oneself: only the holder of the account can write here.
      const botPhone = this.deps.getChannel(channelPluginId)?.getBotInfo?.()?.username;
      if (!botPhone || sender !== botPhone) {
        log.debug('Dropping WhatsApp message from non-owner (no claim yet)', { sender, botPhone });
        return false;
      }
      await autoClaimOwnership(channelPluginId, platform, sender, platformChatId);
      log.info('Auto-claimed WhatsApp owner from self-chat', { userId: sender });
      return true;
    }

    // SECURITY: never send the pairing key itself. Whoever writes to a bot
    // without an owner would get it and could claim the assistant. It is shown
    // only on the server console and in the signed-in web UI.
    log.info('No owner claimed yet — prompting owner to claim from console', { platform, sender });
    await this.deps
      .getChannel(channelPluginId)
      ?.sendMessage({ platformChatId, text: ACTIVATION_NOTICE })
      .catch((err) =>
        log.warn('Failed to send activation notice', { error: getErrorMessage(err) })
      );
    return false;
  }

  // ==========================================================================
  // Commands
  // ==========================================================================

  private async connect(message: ChannelIncomingMessage): Promise<void> {
    const claim = await claimOwnership(
      message.channelPluginId,
      message.platform,
      message.sender.platformUserId,
      message.platformChatId,
      message.text.slice('/connect '.length).trim()
    );
    if (claim.success) {
      log.info('Owner claimed via pairing key', {
        platform: message.platform,
        userId: message.sender.platformUserId,
      });
    }
    await this.replyTo(
      message,
      claim.success
        ? '✅ Ownership confirmed! You are now the owner of this OwnPilot channel. You can start chatting with the AI assistant.'
        : claim.alreadyClaimed
          ? 'This channel already has an owner.'
          : 'Invalid key. Please check the OwnPilot console for the correct pairing key and try again with /connect YOUR-KEY'
    );
  }

  private async clear(message: ChannelIncomingMessage, channelUserId: string): Promise<void> {
    const cleared = await clearChannelSession(
      channelUserId,
      message.channelPluginId,
      message.platformChatId
    );
    await this.replyTo(
      message,
      cleared
        ? '🧹 Conversation cleared. Your next message starts a fresh session.'
        : '⚠️ No active session to clear. Send a message to start one.'
    );
  }

  private async replyTo(message: ChannelIncomingMessage, text: string): Promise<void> {
    await this.deps.getChannel(message.channelPluginId)?.sendMessage({
      platformChatId: message.platformChatId,
      text,
      replyToId: answeredId(message),
    });
  }

  // ==========================================================================
  // Storing and showing
  // ==========================================================================

  /**
   * Store an incoming message. False means it was stored before: message.id is
   * derived from the id the provider gave it, so a webhook that is delivered
   * twice stops here, before a second (paid) answer.
   *
   * After a failed save we cannot tell, and go on: better answered than lost.
   */
  private async store(message: ChannelIncomingMessage): Promise<boolean> {
    try {
      const isNew = await this.deps.messagesRepo.createIfNew({
        id: message.id,
        channelId: message.channelPluginId,
        externalId: message.metadata?.platformMessageId?.toString(),
        direction: 'inbound',
        senderId: message.sender.platformUserId,
        senderName: message.sender.displayName,
        content: message.text,
        contentType: message.attachments?.length ? 'attachment' : 'text',
        attachments: message.attachments?.map((a) => ({
          type: a.type,
          url: a.url,
          assetId: a.assetId,
          path: a.path,
          mimeType: a.mimeType,
          size: a.size,
          name: a.filename,
          expiresAt: a.expiresAt,
        })),
        replyToId: message.replyToId,
        metadata: message.metadata,
      });
      if (!isNew) {
        log.info('Duplicate inbound message ignored (idempotency)', {
          id: message.id,
          platform: message.platform,
        });
      }
      return isNew;
    } catch (error) {
      log.warn('Failed to save incoming message', { error });
      return true;
    }
  }

  /** Flat shape: what the RealtimeBridge of the UI expects. */
  private show(message: ChannelIncomingMessage): void {
    wsGateway.broadcast('channel:message', {
      id: message.id,
      channelId: message.channelPluginId,
      channelType: message.platform,
      sender: message.sender.displayName,
      content: message.text,
      timestamp: message.timestamp.toISOString(),
      direction: 'incoming',
    });
  }

  // ==========================================================================
  // Answering the owner
  // ==========================================================================

  private async answer(message: ChannelIncomingMessage, channelUserId: string): Promise<void> {
    let progress: ProgressMessage | null = null;
    let delivered = false;
    try {
      if (!(await this.store(message))) return;
      this.show(message);
      wsGateway.broadcast('system:notification', {
        type: 'info',
        message: `New message from ${message.sender.displayName} on ${message.platform}`,
        action: 'channel:message',
      });
      // To the bridged channels, best effort: it must not hold up the answer.
      void bridgeIncomingMessage(message).catch((err) => {
        log.debug('Bridge forwarding error', { error: err });
      });

      const session = await this.openSession(message, channelUserId);

      const api: ReplyApi | undefined = this.deps.getChannel(message.channelPluginId);
      if (!api) return;

      const asVoice = (await api.shouldReplyWithVoice?.(message)) ?? false;
      if (!asVoice) progress = api.createProgressManager?.(message.platformChatId) ?? null;
      if (progress) {
        await progress.start();
      } else {
        await api.sendTyping?.(message.platformChatId).catch((err) => {
          log.debug('Typing indicator failed', { plugin: message.channelPluginId, error: err });
        });
      }

      const answer = await processViaBus(
        getMessageBus(),
        message,
        {
          sessionId: session.id,
          conversationId: session.conversationId,
          context: session.context,
        },
        { ownpilotUserId: LOCAL_OWNER_ID },
        { sessionsRepo: this.deps.sessionsRepo, getChannel: this.deps.getChannel },
        progress ?? undefined
      );
      // Channels reject an empty text.
      const text = answer?.trim() ? answer : '(No response generated)';

      let sentId: string;
      if (progress) {
        sentId = await progress.finish(text);
        delivered = true;
      } else {
        sentId = await api.sendMessage({
          platformChatId: message.platformChatId,
          text,
          replyToId: answeredId(message),
          options: asVoice ? { telegram: { asVoice: true } } : undefined,
        });
        delivered = true;
      }

      // Nothing from here on may throw: the catch below would replace the answer.
      await this.recordAnswer(message, session.conversationId, sentId, text);
    } catch (error) {
      log.error('Error answering message', { error });
      if (delivered) return;
      const text = errorReply(error);
      // Into the "Thinking..." message if there is one, so that it does not stay behind.
      await (progress ? progress.finish(text) : this.replyTo(message, text)).catch(
        silentCatch('channel.error-reply')
      );
    }
  }

  private async recordAnswer(
    message: ChannelIncomingMessage,
    conversationId: string | null,
    sentId: string,
    text: string
  ): Promise<void> {
    const id = `${message.channelPluginId}:${sentId}`;
    // Only the channel's own table: the persistence middleware of the bus
    // writes the messages of the conversation.
    try {
      await this.deps.messagesRepo.create({
        id,
        channelId: message.channelPluginId,
        externalId: sentId,
        direction: 'outbound',
        senderId: 'assistant',
        senderName: 'Assistant',
        content: text,
        contentType: 'text',
        replyToId: message.id,
        conversationId: conversationId ?? undefined,
        metadata: { ...message.metadata, platformChatId: message.platformChatId },
      });
    } catch (error) {
      log.warn('Failed to save outgoing message', { error });
    }

    wsGateway.broadcast('channel:message', {
      id,
      channelId: message.channelPluginId,
      channelType: message.platform,
      sender: 'Assistant',
      content: text,
      timestamp: new Date().toISOString(),
      direction: 'outgoing',
    });
    log.info('Responded to user', {
      displayName: message.sender.displayName,
      platform: message.platform,
    });
  }

  // ==========================================================================
  // Sessions
  // ==========================================================================

  /** The session of this chat, with its conversation; links the message to them. */
  private async openSession(
    message: ChannelIncomingMessage,
    channelUserId: string
  ): Promise<ChannelSessionEntity> {
    const { sessionsRepo, messagesRepo } = this.deps;
    const { channelPluginId, platformChatId } = message;

    // One at a time per chat, or two quick first messages start two sessions.
    const session = await this.withSessionLock(
      `${channelUserId}:${channelPluginId}:${platformChatId}`,
      async () => {
        const existing = await sessionsRepo.findActive(
          channelUserId,
          channelPluginId,
          platformChatId
        );
        if (existing) return existing;

        // Only the row: the turn loads it into the agent that will answer.
        const conversationId = randomUUID();
        await createChannelConversation(conversationId, {
          platform: message.platform,
          channelUserId,
          ownpilotUserId: LOCAL_OWNER_ID,
          displayName: message.sender.displayName,
        });
        return sessionsRepo.create({
          channelUserId,
          channelPluginId,
          platformChatId,
          conversationId,
        });
      }
    );
    await sessionsRepo.touchLastMessage(session.id);

    const { conversationId } = session;
    if (conversationId) {
      messagesRepo
        .linkConversation(message.id, conversationId)
        .catch((err) => log.warn('Failed to backfill inbound conversation_id', { error: err }));

      const assetIds = (message.attachments ?? []).flatMap((a) => a.assetId || []);
      if (assetIds.length > 0) {
        channelAssetStore
          .linkConversation(assetIds, conversationId)
          .catch((err) =>
            log.warn('Failed to link channel assets to conversation', { error: err })
          );
      }
    }

    if (hasSessionService()) {
      const sessions = getSessionService();
      const unified = sessions.getOrCreate({
        userId: LOCAL_OWNER_ID,
        source: 'channel',
        channelPluginId,
        platformChatId,
      });
      if (conversationId) sessions.linkConversation(unified.id, conversationId);
    }
    return session;
  }

  /** Runs `fn` after the calls before it with the same key; other keys run at once. */
  private async withSessionLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.sessionLocks.get(key);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.sessionLocks.set(key, gate);
    try {
      await previous;
      return await fn();
    } finally {
      release();
      // Only when no later call waits on this key
      if (this.sessionLocks.get(key) === gate) this.sessionLocks.delete(key);
    }
  }
}
