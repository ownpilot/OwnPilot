/** Write from the web UI into a conversation that is held on a channel. */

import { randomUUID } from 'node:crypto';
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { getChannelService, hasChannelService } from '@ownpilot/core/channels';
import { LOCAL_OWNER_ID } from '../../config/defaults.js';
import { channelMessagesRepo } from '../../db/repositories/channels/messages.js';
import {
  channelSessionsRepo,
  type ChannelSessionEntity,
} from '../../db/repositories/channels/sessions.js';
import { ChatRepository } from '../../db/repositories/index.js';
import { readBody } from '../../middleware/validation.js';
import { getLog } from '../../services/log.js';
import { getOwnerChatId, getOwnerUserId } from '../../services/pairing-service.js';
import { wsGateway } from '../../ws/server.js';
import { apiError, apiResponse, ERROR_CODES, getErrorMessage, notFoundError } from '../helpers.js';

const log = getLog('ChannelChat');

const textSchema = z.string().trim().min(1);
const replySchema = z.object({ text: textSchema });
const sendSchema = z.object({ text: textSchema, conversationId: z.string().min(1) });

/** The channel of a conversation, or the answer that says why there is none. */
async function findChannel(
  c: Context,
  conversationId: string
): Promise<{ platform?: string; session: ChannelSessionEntity } | Response> {
  const conversation = await new ChatRepository(LOCAL_OWNER_ID).getConversation(conversationId);
  if (!conversation) return notFoundError(c, 'Conversation', conversationId);
  const { source, platform } = conversation.metadata ?? {};
  if (source !== 'channel') {
    const message = 'Not a channel conversation';
    return apiError(c, { code: ERROR_CODES.INVALID_REQUEST, message }, 400);
  }
  const session = await channelSessionsRepo.findByConversation(conversationId);
  if (!session) {
    const message = 'No active channel session for this conversation';
    return apiError(c, { code: ERROR_CODES.NOT_FOUND, message }, 404);
  }
  if (!hasChannelService()) {
    const message = 'Channel service not available';
    return apiError(c, { code: ERROR_CODES.SERVICE_UNAVAILABLE, message }, 503);
  }
  return { platform: typeof platform === 'string' ? platform : undefined, session };
}

export const channelChatRoutes = new Hono();

/** Send a text to the channel in the place of the assistant. */
channelChatRoutes.post('/history/:id/channel-reply', async (c) => {
  const conversationId = c.req.param('id');
  const { text } = await readBody(c, replySchema);
  const channel = await findChannel(c, conversationId);
  if (channel instanceof Response) return channel;
  const { channelPluginId, platformChatId } = channel.session;

  let sentId: string;
  try {
    sentId = await getChannelService().send(channelPluginId, { platformChatId, text });
  } catch (error) {
    // Such as "not connected": the user can do something about it.
    const message = getErrorMessage(error, 'Failed to send channel reply');
    return apiError(c, { code: ERROR_CODES.EXECUTION_ERROR, message }, 500);
  }

  // It is sent: from here on nothing may answer with an error.
  const id = `webui:${randomUUID()}`;
  await channelMessagesRepo
    .create({
      id,
      channelId: channelPluginId,
      externalId: sentId,
      direction: 'outbound',
      senderId: 'webui',
      senderName: 'WebUI',
      content: text,
      contentType: 'text',
      conversationId,
      metadata: { platformChatId, sentVia: 'webui' },
    })
    .catch((error) => log.warn('Failed to store a reply', { error: getErrorMessage(error) }));
  await new ChatRepository(LOCAL_OWNER_ID)
    .addMessage({
      conversationId,
      role: 'assistant',
      content: text,
      trace: { sentVia: 'webui', channelPluginId },
    })
    .catch((error) => log.warn('Failed to store a reply', { error: getErrorMessage(error) }));

  wsGateway.broadcast('channel:message', {
    id,
    channelId: channelPluginId,
    channelType: channel.platform ?? 'unknown',
    sender: 'WebUI',
    content: text,
    timestamp: new Date().toISOString(),
    direction: 'outgoing',
  });
  wsGateway.broadcast('data:changed', {
    entity: 'conversation',
    action: 'updated',
    id: conversationId,
  });
  return apiResponse(c, { sent: true, messageId: sentId, channelPluginId });
});

/**
 * Ask the assistant in the place of the owner. The answer goes to the channel, and
 * comes back here as `channel:message` over the WebSocket.
 */
channelChatRoutes.post('/channel-send', async (c) => {
  const { text, conversationId } = await readBody(c, sendSchema);
  const channel = await findChannel(c, conversationId);
  if (channel instanceof Response) return channel;
  const { session } = channel;
  const platform = channel.platform ?? session.channelPluginId.replace(/^channel\./, '');

  const owner = await getOwnerUserId(platform);
  if (!owner) {
    const message = `No owner registered for platform: ${platform}`;
    return apiError(c, { code: ERROR_CODES.INVALID_REQUEST, message }, 400);
  }

  getChannelService()
    .processIncomingMessage({
      id: `webui:${randomUUID()}`,
      channelPluginId: session.channelPluginId,
      platform,
      platformChatId: (await getOwnerChatId(platform)) ?? session.platformChatId,
      sender: { platformUserId: owner, platform, displayName: 'Web UI' },
      text,
      timestamp: new Date(),
      metadata: { fromWebUI: true, conversationId },
    })
    .catch((error: unknown) => {
      log.error('Failed to process a message from the web UI', { error });
    });
  return apiResponse(c, { queued: true });
});
