/**
 * WebChat WebSocket Handler
 *
 * Bridges WebSocket 'webchat:*' events to the channel system.
 * Listens for incoming webchat messages and routes them through
 * ChannelServiceImpl.processIncomingMessage().
 */

import { randomUUID } from 'node:crypto';
import type { ChannelIncomingMessage } from '@ownpilot/core/channels';
import { getChannelService, hasChannelService } from '@ownpilot/core/channels';
import type { WebChatChannelAPI } from '../channels/plugins/webchat/webchat-api.js';
import { sessionManager } from './session.js';
// Lazy-imported to break circular dependency: ws/webchat-handler.ts ↔ ws/server.ts
import { getLog } from '../services/log.js';

const log = getLog('WebChatHandler');

/** Shape of an incoming webchat WS message */
interface WebChatMessagePayload {
  text: string;
  sessionId: string;
  displayName?: string;
  replyToId?: string;
}

/**
 * Initialize the webchat WebSocket handler.
 * Call this after the channel service and webchat plugin are initialized.
 */
export function initWebChatHandler(): void {
  // Get the webchat channel API from the channel service
  const channelService = getChannelService();
  const api = channelService.getChannel('channel.webchat') as WebChatChannelAPI | undefined;

  if (!api) {
    log.warn('WebChat plugin not found, skipping handler initialization');
    return;
  }

  // Wire the send function: sends a WS message to a specific session
  api.setSendFunction(async (sessionId: string, event: string, data: unknown) => {
    // Deliver ONLY to the owning WS session. When it is gone (tab closed or
    // reconnected under a new id while the agent reply was still generating)
    // the message is dropped: the former broadcast-to-all fallback leaked the
    // reply text to every other connected client, relying on a client-side
    // sessionId filter for confidentiality.
    if (!sessionManager.get(sessionId)) {
      log.debug('WebChat session not connected, dropping outbound event', { sessionId, event });
      return;
    }
    sessionManager.send(sessionId, event as keyof import('./types.js').ServerEvents, data as never);
  });

  log.info('WebChat handler initialized');
}

/**
 * Handle an incoming webchat message from WebSocket.
 * Called from the WS event system when a 'webchat:message' event arrives.
 */
export async function handleWebChatMessage(
  payload: WebChatMessagePayload,
  wsSessionId: string
): Promise<void> {
  const { text, displayName = 'Web Visitor', replyToId } = payload;
  // The conversation is bound to the authenticated WS session that sent the
  // message, never to the client-supplied payload.sessionId: replies are routed
  // by this id, so honouring the payload value would let one client direct
  // another session's replies (or impersonate its sender id). Until the WS
  // transport stopped clobbering payload.sessionId this was already the
  // effective behaviour.
  const effectiveSessionId = wsSessionId;

  const trimmedText = typeof text === 'string' ? text.trim() : '';
  if (!trimmedText) {
    log.debug('Empty or non-string webchat message ignored', { sessionId: effectiveSessionId });
    return;
  }

  if (!hasChannelService()) {
    log.error('ChannelService not available, cannot process webchat message');
    return;
  }

  const safeDisplayName = typeof displayName === 'string' ? displayName : 'Web Visitor';
  const safeReplyToId = typeof replyToId === 'string' ? replyToId : undefined;

  // Get webchat API and register/update session
  const channelService = getChannelService();
  const api = channelService.getChannel('channel.webchat') as WebChatChannelAPI | undefined;
  if (api) {
    api.registerSession(effectiveSessionId, safeDisplayName);
  }

  const messageId = `channel.webchat:${randomUUID()}`;

  const incomingMessage: ChannelIncomingMessage = {
    id: messageId,
    channelPluginId: 'channel.webchat',
    platform: 'webchat',
    platformChatId: effectiveSessionId,
    sender: {
      platformUserId: effectiveSessionId,
      platform: 'webchat',
      displayName: safeDisplayName,
    },
    text: trimmedText,
    replyToId: safeReplyToId,
    timestamp: new Date(),
    metadata: {
      source: 'webchat-widget',
      wsSessionId,
    },
  };

  try {
    await channelService.processIncomingMessage(incomingMessage);
  } catch (error) {
    log.error('Failed to process webchat message', { error, sessionId: effectiveSessionId });
  }
}
