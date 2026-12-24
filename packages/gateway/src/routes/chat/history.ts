/**
 * Chat History & Logs Routes
 *
 * Database-backed CRUD for conversation history, request logs, and context reset.
 * Separated from chat.ts (AI streaming logic) for maintainability.
 */

import { fallbackModel } from '../../services/llm/fallback-model.js';
import { LOCAL_OWNER_ID } from '../../config/defaults.js';
import { Hono } from 'hono';
import {
  apiResponse,
  apiError,
  ERROR_CODES,
  getIntParam,
  getPaginationParams,
  notFoundError,
  getErrorMessage,
  validateQueryEnum,
  parseJsonBody,
} from '../helpers.js';
import { MAX_DAYS_LOOKBACK } from '../../config/defaults.js';
import {
  resetChatAgentContext,
  clearAllChatAgentCaches,
  getDefaultModel,
  getContextBreakdown,
  compactContext,
} from '../agents/index.js';
import { promptInitializedConversations } from '../../services/chat/state.js';
import { clearInjectionCache } from '../../services/middleware/context-injection.js';
import { getDefaultProvider } from '../settings.js';
import { ChatRepository, LogsRepository } from '../../db/repositories/index.js';
import { modelConfigsRepo } from '../../db/repositories/model-configs.js';
import { channelSessionsRepo } from '../../db/repositories/channels/sessions.js';
import { channelMessagesRepo } from '../../db/repositories/channels/messages.js';
import { channelUsersRepo } from '../../db/repositories/channels/users.js';
import { getChannelService, hasChannelService } from '@ownpilot/core/channels';
import { wsGateway } from '../../ws/server.js';
import { randomUUID } from 'node:crypto';
import { getOwnerUserId, getOwnerChatId } from '../../services/pairing-service.js';
import { getLog } from '../../services/log.js';
import { stripInternalTags } from '../../channels/normalizers/base.js';
import {
  isValidKeepRecentMessages,
  MAX_KEEP_RECENT_MESSAGES,
} from '../../services/agent/compaction-policy.js';
import type { ChannelIncomingMessage } from '@ownpilot/core/channels';

const log = getLog('ChatHistory');

export const chatHistoryRoutes = new Hono();

// =====================================================
// CHAT HISTORY API (Database-backed)
// =====================================================

/**
 * List all conversations (with pagination)
 */
chatHistoryRoutes.get('/history', async (c) => {
  const userId = LOCAL_OWNER_ID;
  const { limit, offset } = getPaginationParams(c, 50);
  const search = c.req.query('search');
  const agentId = c.req.query('agentId');
  const archived = c.req.query('archived') === 'true';

  const source = c.req.query('source');
  const channelPlatform = c.req.query('channelPlatform');

  const chatRepo = new ChatRepository(userId);
  const query = {
    limit,
    offset,
    search,
    agentId,
    isArchived: archived,
    source,
    channelPlatform,
  };
  const [conversations, total] = await Promise.all([
    chatRepo.listConversations(query),
    chatRepo.countConversations({
      search,
      agentId,
      isArchived: archived,
      source,
      channelPlatform,
    }),
  ]);

  return apiResponse(c, {
    conversations: conversations.map((conv) => {
      const meta = conv.metadata ?? {};
      const source = meta.source === 'channel' ? 'channel' : 'web';
      return {
        id: conv.id,
        title: conv.title,
        agentId: conv.agentId,
        agentName: conv.agentName,
        provider: conv.provider,
        model: conv.model,
        messageCount: conv.messageCount,
        isArchived: conv.isArchived,
        createdAt: conv.createdAt.toISOString(),
        updatedAt: conv.updatedAt.toISOString(),
        source,
        channelPlatform: source === 'channel' ? ((meta.platform as string) ?? null) : null,
        channelSenderName: source === 'channel' ? ((meta.displayName as string) ?? null) : null,
      };
    }),
    total,
    limit,
    offset,
  });
});

/**
 * Bulk delete conversations
 * Body: { ids: string[] } | { all: true } | { olderThanDays: number }
 */
chatHistoryRoutes.post('/history/bulk-delete', async (c) => {
  const userId = LOCAL_OWNER_ID;
  const body = await parseJsonBody<{
    ids?: string[];
    all?: boolean;
    olderThanDays?: number;
    archived?: boolean;
  }>(c);

  if (!body) {
    return apiError(
      c,
      { code: ERROR_CODES.INVALID_REQUEST, message: 'Request body is required' },
      400
    );
  }

  try {
    const chatRepo = new ChatRepository(userId);
    let deleted = 0;

    let idsToDelete: string[] = [];

    if (body.all === true) {
      // Delete all conversations for this user
      const conversations = await chatRepo.listConversations({ limit: 10000 });
      idsToDelete = conversations.map((c) => c.id);
      deleted = await chatRepo.deleteConversations(idsToDelete);
    } else if (typeof body.olderThanDays === 'number' && body.olderThanDays > 0) {
      // For olderThanDays, we need to get the IDs first to clean up caches
      const conversations = await chatRepo.listConversations({ limit: 10000 });
      const cutoffDate = new Date();
      cutoffDate.setDate(cutoffDate.getDate() - body.olderThanDays);
      idsToDelete = conversations.filter((c) => c.updatedAt < cutoffDate).map((c) => c.id);
      deleted = await chatRepo.deleteConversations(idsToDelete);
    } else if (Array.isArray(body.ids) && body.ids.length > 0) {
      if (body.ids.length > 500) {
        return apiError(
          c,
          { code: ERROR_CODES.INVALID_REQUEST, message: 'Maximum 500 IDs per request' },
          400
        );
      }
      idsToDelete = body.ids;
      deleted = await chatRepo.deleteConversations(idsToDelete);
    } else {
      return apiError(
        c,
        {
          code: ERROR_CODES.INVALID_REQUEST,
          message: 'Provide ids array, all: true, or olderThanDays',
        },
        400
      );
    }

    // Clean up the per-conversation prompt-init cache. `lastExecPermHash` is
    // keyed by userId, not conversationId — see chat.ts DELETE handler.
    for (const conversationId of idsToDelete) {
      promptInitializedConversations.delete(conversationId);
    }

    return apiResponse(c, { deleted });
  } catch (error) {
    return apiError(
      c,
      { code: ERROR_CODES.EXECUTION_ERROR, message: getErrorMessage(error, 'Bulk delete failed') },
      500
    );
  }
});

/**
 * Bulk archive/unarchive conversations
 * Body: { ids: string[], archived: boolean }
 */
chatHistoryRoutes.post('/history/bulk-archive', async (c) => {
  const userId = LOCAL_OWNER_ID;
  const body = await parseJsonBody<{
    ids?: string[];
    all?: boolean;
    olderThanDays?: number;
    archived?: boolean;
  }>(c);

  if (!body || !Array.isArray(body.ids) || typeof body.archived !== 'boolean') {
    return apiError(
      c,
      { code: ERROR_CODES.INVALID_REQUEST, message: 'Provide ids array and archived boolean' },
      400
    );
  }

  if (body.ids.length > 500) {
    return apiError(
      c,
      { code: ERROR_CODES.INVALID_REQUEST, message: 'Maximum 500 IDs per request' },
      400
    );
  }

  try {
    const chatRepo = new ChatRepository(userId);
    const updated = await chatRepo.archiveConversations(body.ids, body.archived);

    return apiResponse(c, { updated, archived: body.archived });
  } catch (error) {
    return apiError(
      c,
      { code: ERROR_CODES.EXECUTION_ERROR, message: getErrorMessage(error, 'Bulk archive failed') },
      500
    );
  }
});

/**
 * Get conversation with all messages
 */
chatHistoryRoutes.get('/history/:id', async (c) => {
  const id = c.req.param('id');
  const userId = LOCAL_OWNER_ID;

  try {
    const chatRepo = new ChatRepository(userId);
    const data = await chatRepo.getConversationWithMessages(id);

    if (!data) {
      return notFoundError(c, 'Conversation', id);
    }

    return apiResponse(c, {
      conversation: {
        id: data.conversation.id,
        title: data.conversation.title,
        agentId: data.conversation.agentId,
        agentName: data.conversation.agentName,
        provider: data.conversation.provider,
        model: data.conversation.model,
        messageCount: data.conversation.messageCount,
        isArchived: data.conversation.isArchived,
        createdAt: data.conversation.createdAt.toISOString(),
        updatedAt: data.conversation.updatedAt.toISOString(),
      },
      messages: data.messages.map((msg) => ({
        id: msg.id,
        role: msg.role,
        content: msg.role === 'assistant' ? stripInternalTags(msg.content) : msg.content,
        provider: msg.provider,
        model: msg.model,
        toolCalls: msg.toolCalls,
        trace: msg.trace,
        isError: msg.isError,
        attachments: msg.attachments,
        createdAt: msg.createdAt.toISOString(),
      })),
    });
  } catch (error) {
    return apiError(
      c,
      {
        code: ERROR_CODES.EXECUTION_ERROR,
        message: getErrorMessage(error, 'Failed to fetch conversation'),
      },
      500
    );
  }
});

/**
 * Get unified conversation detail — merges AI messages with channel messages.
 * For web conversations: returns standard messages.
 * For channel conversations: merges channel_messages (sender info, direction) with
 * messages (AI content, tool calls) into a single timeline sorted by timestamp.
 */
chatHistoryRoutes.get('/history/:id/unified', async (c) => {
  const id = c.req.param('id');
  const userId = LOCAL_OWNER_ID;

  try {
    const chatRepo = new ChatRepository(userId);
    const data = await chatRepo.getConversationWithMessages(id);

    if (!data) {
      return notFoundError(c, 'Conversation', id);
    }

    const meta = data.conversation.metadata ?? {};
    const isChannel = meta.source === 'channel';

    if (!isChannel) {
      // Web conversation — return standard messages with source tag
      return apiResponse(c, {
        conversation: {
          id: data.conversation.id,
          title: data.conversation.title,
          agentId: data.conversation.agentId,
          agentName: data.conversation.agentName,
          provider: data.conversation.provider,
          model: data.conversation.model,
          messageCount: data.conversation.messageCount,
          isArchived: data.conversation.isArchived,
          createdAt: data.conversation.createdAt.toISOString(),
          updatedAt: data.conversation.updatedAt.toISOString(),
          source: 'web' as const,
        },
        messages: data.messages.map((msg) => ({
          id: msg.id,
          role: msg.role,
          content: msg.role === 'assistant' ? stripInternalTags(msg.content) : msg.content,
          provider: msg.provider,
          model: msg.model,
          toolCalls: msg.toolCalls,
          trace: msg.trace,
          isError: msg.isError,
          attachments: msg.attachments,
          createdAt: msg.createdAt.toISOString(),
          source: 'web' as const,
          direction: msg.role === 'user' ? 'inbound' : 'outbound',
        })),
      });
    }

    // Channel conversation — merge both message sources
    const channelMessages = await channelMessagesRepo.getByConversation(id, 500);
    const session = await channelSessionsRepo.findByConversation(id);

    // Look up channel user for display info
    let channelUserInfo: { displayName?: string; platform?: string; avatarUrl?: string } = {};
    if (session) {
      const user = await channelUsersRepo.getById(session.channelUserId);
      if (user) {
        channelUserInfo = {
          displayName: user.displayName,
          platform: user.platform,
          avatarUrl: user.avatarUrl,
        };
      }
    }

    // Build unified timeline
    type UnifiedMessage = {
      id: string;
      role: string;
      content: string;
      provider?: string | null;
      model?: string | null;
      toolCalls?: unknown[] | null;
      trace?: Record<string, unknown> | null;
      isError?: boolean;
      attachments?: unknown[] | null;
      createdAt: string;
      source: 'channel' | 'ai';
      direction: 'inbound' | 'outbound';
      senderName?: string;
      senderId?: string;
    };

    const unified: UnifiedMessage[] = [];

    // Add channel messages (inbound from user, outbound from assistant)
    for (const cm of channelMessages) {
      unified.push({
        id: cm.id,
        role: cm.direction === 'inbound' ? 'user' : 'assistant',
        content: cm.content,
        createdAt: cm.createdAt.toISOString(),
        source: 'channel',
        direction: cm.direction,
        senderName: cm.senderName,
        senderId: cm.senderId,
      });
    }

    // Add AI messages that don't overlap with channel messages
    // (tool calls, system messages — things not captured in channel_messages)
    const channelMessageIds = new Set(channelMessages.map((cm) => cm.id));
    for (const msg of data.messages) {
      // Skip user/assistant messages already captured via channel_messages
      if (msg.role === 'user' || msg.role === 'assistant') {
        // Check if a channel message exists at roughly the same time
        const msgTime = msg.createdAt.getTime();
        const hasChannelEquivalent = channelMessages.some(
          (cm) =>
            Math.abs(cm.createdAt.getTime() - msgTime) < 2000 &&
            ((cm.direction === 'inbound' && msg.role === 'user') ||
              (cm.direction === 'outbound' && msg.role === 'assistant'))
        );
        if (hasChannelEquivalent) continue;
      }

      // Include tool messages, system messages, and non-overlapping user/assistant
      if (!channelMessageIds.has(msg.id)) {
        unified.push({
          id: msg.id,
          role: msg.role,
          content: msg.role === 'assistant' ? stripInternalTags(msg.content) : msg.content,
          provider: msg.provider,
          model: msg.model,
          toolCalls: msg.toolCalls,
          trace: msg.trace,
          isError: msg.isError,
          attachments: msg.attachments,
          createdAt: msg.createdAt.toISOString(),
          source: 'ai',
          direction: msg.role === 'user' ? 'inbound' : 'outbound',
        });
      }
    }

    // Sort by timestamp
    unified.sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());

    return apiResponse(c, {
      conversation: {
        id: data.conversation.id,
        title: data.conversation.title,
        agentId: data.conversation.agentId,
        agentName: data.conversation.agentName,
        provider: data.conversation.provider,
        model: data.conversation.model,
        messageCount: data.conversation.messageCount,
        isArchived: data.conversation.isArchived,
        createdAt: data.conversation.createdAt.toISOString(),
        updatedAt: data.conversation.updatedAt.toISOString(),
        source: 'channel' as const,
        channelPlatform: (meta.platform as string) ?? null,
        channelSenderName: channelUserInfo.displayName ?? (meta.displayName as string) ?? null,
      },
      messages: unified,
      channelInfo: session
        ? {
            platform: channelUserInfo.platform ?? (meta.platform as string),
            channelPluginId: session.channelPluginId,
            platformChatId: session.platformChatId,
            senderName: channelUserInfo.displayName,
            sessionId: session.id,
          }
        : null,
    });
  } catch (error) {
    return apiError(
      c,
      {
        code: ERROR_CODES.EXECUTION_ERROR,
        message: getErrorMessage(error, 'Failed to fetch unified conversation'),
      },
      500
    );
  }
});

/**
 * Reply to a channel conversation from the WebUI.
 * Sends the reply back to the originating channel and persists it.
 */
chatHistoryRoutes.post('/history/:conversationId/channel-reply', async (c) => {
  const conversationId = c.req.param('conversationId');
  const userId = LOCAL_OWNER_ID;
  const body = await parseJsonBody<{ text: string }>(c);

  if (!body?.text?.trim()) {
    return apiError(c, { code: ERROR_CODES.INVALID_INPUT, message: 'text is required' }, 400);
  }

  try {
    // Verify conversation exists and is channel-sourced
    const chatRepo = new ChatRepository(userId);
    const conversation = await chatRepo.getConversation(conversationId);
    if (!conversation) {
      return notFoundError(c, 'Conversation', conversationId);
    }

    const meta = conversation.metadata ?? {};
    if (meta.source !== 'channel') {
      return apiError(
        c,
        { code: ERROR_CODES.INVALID_REQUEST, message: 'Not a channel conversation' },
        400
      );
    }

    // Look up the channel session
    const session = await channelSessionsRepo.findByConversation(conversationId);
    if (!session) {
      return apiError(
        c,
        { code: ERROR_CODES.NOT_FOUND, message: 'No active channel session for this conversation' },
        404
      );
    }

    // Send via channel service
    if (!hasChannelService()) {
      return apiError(
        c,
        { code: ERROR_CODES.INTERNAL_ERROR, message: 'Channel service not available' },
        503
      );
    }
    const channelService = getChannelService();

    const sentMessageId = await channelService.send(session.channelPluginId, {
      platformChatId: session.platformChatId,
      text: body.text.trim(),
    });

    // Save to channel_messages (outbound)
    const channelMsgId = `webui:${randomUUID()}`;
    try {
      await channelMessagesRepo.create({
        id: channelMsgId,
        channelId: session.channelPluginId,
        externalId: sentMessageId,
        direction: 'outbound',
        senderId: 'webui',
        senderName: 'WebUI',
        content: body.text.trim(),
        contentType: 'text',
        conversationId,
        metadata: { platformChatId: session.platformChatId, sentVia: 'webui' },
      });
    } catch (err) {
      // Non-fatal — message was already sent
      log.warn('Failed to persist channel message', { error: getErrorMessage(err) });
    }

    // Save to messages table (assistant role)
    try {
      await chatRepo.addMessage({
        conversationId,
        role: 'assistant',
        content: body.text.trim(),
        trace: { sentVia: 'webui', channelPluginId: session.channelPluginId },
      });
    } catch (err) {
      log.warn('Failed to save assistant message', { error: getErrorMessage(err) });
    }

    // Broadcast to WebSocket
    wsGateway.broadcast('channel:message', {
      id: channelMsgId,
      channelId: session.channelPluginId,
      channelType: (meta.platform as string) ?? 'unknown',
      sender: 'WebUI',
      content: body.text.trim(),
      timestamp: new Date().toISOString(),
      direction: 'outgoing',
    });

    wsGateway.broadcast('data:changed', {
      entity: 'conversation',
      action: 'updated',
      id: conversationId,
    });

    return apiResponse(c, {
      sent: true,
      messageId: sentMessageId,
      channelPluginId: session.channelPluginId,
    });
  } catch (error) {
    return apiError(
      c,
      {
        code: ERROR_CODES.EXECUTION_ERROR,
        message: getErrorMessage(error, 'Failed to send channel reply'),
      },
      500
    );
  }
});

/**
 * Send a message from the Web UI through the full AI pipeline.
 * The message is processed by the channel's AI pipeline and the response
 * is also sent back to the originating phone (WhatsApp/Telegram).
 * Updates flow via existing channel:message WebSocket events.
 */
chatHistoryRoutes.post('/channel-send', async (c) => {
  const userId = LOCAL_OWNER_ID;
  const body = await parseJsonBody<{ text: string; conversationId: string }>(c);

  if (!body?.text?.trim() || !body?.conversationId) {
    return apiError(
      c,
      { code: ERROR_CODES.INVALID_INPUT, message: 'text and conversationId are required' },
      400
    );
  }

  const { text, conversationId } = body;

  try {
    const chatRepo = new ChatRepository(userId);
    const conversation = await chatRepo.getConversation(conversationId);
    if (!conversation) {
      return notFoundError(c, 'Conversation', conversationId);
    }

    const meta = conversation.metadata ?? {};
    if (meta.source !== 'channel') {
      return apiError(
        c,
        { code: ERROR_CODES.INVALID_REQUEST, message: 'Not a channel conversation' },
        400
      );
    }

    const session = await channelSessionsRepo.findByConversation(conversationId);
    if (!session) {
      return apiError(
        c,
        { code: ERROR_CODES.NOT_FOUND, message: 'No active channel session for this conversation' },
        404
      );
    }

    if (!hasChannelService()) {
      return apiError(
        c,
        { code: ERROR_CODES.INTERNAL_ERROR, message: 'Channel service not available' },
        503
      );
    }
    const channelService = getChannelService();

    const platform = (meta.platform as string) ?? session.platformChatId;
    const ownerPlatformUserId = await getOwnerUserId(platform);
    const ownerChatId = await getOwnerChatId(platform);

    if (!ownerPlatformUserId) {
      return apiError(
        c,
        {
          code: ERROR_CODES.INVALID_REQUEST,
          message: `No owner registered for platform: ${platform}`,
        },
        400
      );
    }

    const syntheticMessage: ChannelIncomingMessage = {
      id: `webui:${randomUUID()}`,
      channelPluginId: session.channelPluginId,
      platform,
      platformChatId: ownerChatId ?? session.platformChatId,
      sender: {
        platformUserId: ownerPlatformUserId,
        platform,
        displayName: 'Web UI',
      },
      text: text.trim(),
      timestamp: new Date(),
      metadata: { fromWebUI: true, conversationId },
    };

    // Fire-and-forget: processIncomingMessage handles AI pipeline + WS broadcasts + phone reply
    channelService.processIncomingMessage(syntheticMessage).catch((err: unknown) => {
      log.error('Failed to process WebUI channel message', { error: err });
    });

    return apiResponse(c, { queued: true });
  } catch (error) {
    return apiError(
      c,
      {
        code: ERROR_CODES.EXECUTION_ERROR,
        message: getErrorMessage(error, 'Failed to queue channel message'),
      },
      500
    );
  }
});

/**
 * Delete conversation from history
 */
chatHistoryRoutes.delete('/history/:id', async (c) => {
  const id = c.req.param('id');
  const userId = LOCAL_OWNER_ID;

  try {
    const chatRepo = new ChatRepository(userId);
    const deleted = await chatRepo.deleteConversation(id);

    if (!deleted) {
      return notFoundError(c, 'Conversation', id);
    }

    // Clean up the per-conversation prompt-init cache. `lastExecPermHash` is
    // keyed by userId, not conversationId — see chat.ts DELETE handler.
    promptInitializedConversations.delete(id);

    return apiResponse(c, { deleted: true });
  } catch (error) {
    return apiError(
      c,
      {
        code: ERROR_CODES.EXECUTION_ERROR,
        message: getErrorMessage(error, 'Failed to delete conversation'),
      },
      500
    );
  }
});

/**
 * Archive/unarchive conversation
 */
chatHistoryRoutes.patch('/history/:id/archive', async (c) => {
  const id = c.req.param('id');
  const userId = LOCAL_OWNER_ID;
  const body = await parseJsonBody<{ archived: boolean }>(c);
  if (!body) {
    return apiError(c, { code: ERROR_CODES.INVALID_INPUT, message: 'Invalid JSON body' }, 400);
  }

  try {
    const chatRepo = new ChatRepository(userId);
    const updated = await chatRepo.updateConversation(id, { isArchived: body.archived });

    if (!updated) {
      return notFoundError(c, 'Conversation', id);
    }

    return apiResponse(c, { archived: updated.isArchived });
  } catch (error) {
    return apiError(
      c,
      {
        code: ERROR_CODES.EXECUTION_ERROR,
        message: getErrorMessage(error, 'Failed to update conversation'),
      },
      500
    );
  }
});

/**
 * Rename conversation (update title)
 */
chatHistoryRoutes.patch('/history/:id', async (c) => {
  const id = c.req.param('id');
  const userId = LOCAL_OWNER_ID;
  const body = await parseJsonBody<{ title?: string }>(c);
  if (!body) {
    return apiError(c, { code: ERROR_CODES.INVALID_INPUT, message: 'Invalid JSON body' }, 400);
  }

  try {
    const chatRepo = new ChatRepository(userId);
    const updated = await chatRepo.updateConversation(id, {
      ...(body.title !== undefined && { title: body.title }),
    });

    if (!updated) {
      return notFoundError(c, 'Conversation', id);
    }

    return apiResponse(c, { id: updated.id, title: updated.title });
  } catch (error) {
    return apiError(
      c,
      {
        code: ERROR_CODES.EXECUTION_ERROR,
        message: getErrorMessage(error, 'Failed to update conversation'),
      },
      500
    );
  }
});

// =====================================================
// LOGS API (Debug/Analytics)
// =====================================================

/**
 * Get request logs
 */
chatHistoryRoutes.get('/logs', async (c) => {
  const userId = LOCAL_OWNER_ID;
  const { limit, offset } = getPaginationParams(c, 100);
  const type = validateQueryEnum(c.req.query('type'), [
    'chat',
    'completion',
    'embedding',
    'tool',
    'agent',
    'other',
  ] as const);
  const hasError =
    c.req.query('errors') === 'true' ? true : c.req.query('errors') === 'false' ? false : undefined;
  const conversationId = c.req.query('conversationId');

  const logsRepo = new LogsRepository(userId);
  const logs = await logsRepo.list({
    limit,
    offset,
    type,
    hasError,
    conversationId,
  });

  return apiResponse(c, {
    logs: logs.map((log) => ({
      id: log.id,
      type: log.type,
      conversationId: log.conversationId,
      provider: log.provider,
      model: log.model,
      statusCode: log.statusCode,
      durationMs: log.durationMs,
      inputTokens: log.inputTokens,
      outputTokens: log.outputTokens,
      error: log.error,
      createdAt: log.createdAt.toISOString(),
    })),
    total: logs.length,
    limit,
    offset,
  });
});

/**
 * Get log statistics
 */
chatHistoryRoutes.get('/logs/stats', async (c) => {
  const userId = LOCAL_OWNER_ID;
  const days = getIntParam(c, 'days', 7, 1, MAX_DAYS_LOOKBACK);

  const startDate = new Date();
  startDate.setDate(startDate.getDate() - days);

  const logsRepo = new LogsRepository(userId);
  const stats = await logsRepo.getStats(startDate);

  return apiResponse(c, stats);
});

/**
 * Get single log detail
 */
chatHistoryRoutes.get('/logs/:id', async (c) => {
  const id = c.req.param('id');
  const userId = LOCAL_OWNER_ID;

  try {
    const logsRepo = new LogsRepository(userId);
    const log = await logsRepo.getLog(id);

    if (!log) {
      return notFoundError(c, 'Log', id);
    }

    return apiResponse(c, log);
  } catch (error) {
    return apiError(
      c,
      { code: ERROR_CODES.EXECUTION_ERROR, message: getErrorMessage(error, 'Failed to fetch log') },
      500
    );
  }
});

const MAX_LOG_RETENTION_DAYS = 36_500;

/**
 * Clear logs
 * Query params:
 * - all=true: Clear ALL logs
 * - olderThanDays=N: Clear logs older than N days (default: 30)
 */
chatHistoryRoutes.delete('/logs', async (c) => {
  const userId = LOCAL_OWNER_ID;
  const clearAll = c.req.query('all') === 'true';
  // Bounded: a cutoff ~1e8 days back leaves the JS Date range and
  // deleteOldLogs' toISOString() throws (500). 100 years already predates
  // every log, so clamping does not change what gets deleted.
  const days = getIntParam(c, 'olderThanDays', 30, 1, MAX_LOG_RETENTION_DAYS);

  const logsRepo = new LogsRepository(userId);
  const deleted = clearAll ? await logsRepo.clearAll() : await logsRepo.deleteOldLogs(days);

  return apiResponse(c, {
    deleted,
    mode: clearAll ? 'all' : `older than ${days} days`,
  });
});

// =====================================================
// CONTEXT RESET API
// =====================================================

/**
 * Reset chat context for a provider/model
 * Call this when starting a "New Chat" to clear conversation memory
 */
chatHistoryRoutes.post('/reset-context', async (c) => {
  const body = await parseJsonBody<{
    provider?: string;
    model?: string;
    clearAll?: boolean;
  }>(c);
  if (!body) {
    return apiError(c, { code: ERROR_CODES.INVALID_INPUT, message: 'Invalid JSON body' }, 400);
  }

  if (body.clearAll) {
    // Clear all cached chat agents + prompt initialization tracking
    const count = clearAllChatAgentCaches();
    promptInitializedConversations.clear();
    clearInjectionCache();

    return apiResponse(c, {
      cleared: count,
      message: `Cleared ${count} chat agent caches`,
    });
  }

  // Reset specific provider/model context
  const provider = body.provider ?? 'openai';
  const model = body.model ?? (await getDefaultModel(provider)) ?? fallbackModel(provider);

  const result = resetChatAgentContext(provider, model);
  // Clear prompt tracking for the old conversation (new one will re-initialize)
  promptInitializedConversations.clear();
  clearInjectionCache();

  return apiResponse(c, {
    reset: result.reset,
    newSessionId: result.newSessionId,
    provider,
    model,
    message: result.reset
      ? `Context reset for ${provider}/${model}`
      : `No cached agent found for ${provider}/${model}`,
  });
});

// =====================================================
// CONTEXT MANAGEMENT
// =====================================================

/**
 * Get detailed context breakdown for the current chat session.
 * Shows system prompt sections, message history tokens, and model limits.
 */
chatHistoryRoutes.get('/context-detail', async (c) => {
  const provider = c.req.query('provider') ?? (await getDefaultProvider()) ?? 'openai';
  const model =
    c.req.query('model') ?? (await getDefaultModel(provider)) ?? fallbackModel(provider);
  // The web chat's agent is cached per conversation — without the id the
  // lookup can only reach an agent created without one.
  const conversationId = c.req.query('conversationId') || undefined;

  // Use user-configured context window from AI Models settings if available
  let userContextWindow: number | undefined;
  try {
    const userConfig = await modelConfigsRepo.getModel(LOCAL_OWNER_ID, provider, model);
    userContextWindow = userConfig?.contextWindow ?? undefined;
  } catch {
    // Fall back to pricing defaults
  }

  const breakdown = getContextBreakdown(provider, model, userContextWindow, conversationId);
  return apiResponse(c, { breakdown });
});

/**
 * Compact conversation context by summarizing old messages.
 * Keeps recent messages and replaces older ones with a concise AI-generated summary.
 */
chatHistoryRoutes.post('/compact', async (c) => {
  const body = await parseJsonBody<{
    provider?: string;
    model?: string;
    keepRecentMessages?: number;
    conversationId?: string;
  }>(c);

  const provider = body?.provider ?? (await getDefaultProvider()) ?? 'openai';
  const model = body?.model ?? (await getDefaultModel(provider)) ?? fallbackModel(provider);
  // The web chat's agent is cached per conversation (see getContextBreakdown).
  const conversationId =
    typeof body?.conversationId === 'string' && body.conversationId
      ? body.conversationId
      : undefined;
  const requestedKeepRecent = body?.keepRecentMessages;
  if (requestedKeepRecent !== undefined && !isValidKeepRecentMessages(requestedKeepRecent)) {
    return apiError(
      c,
      {
        code: ERROR_CODES.INVALID_INPUT,
        message: `keepRecentMessages must be an integer between 0 and ${MAX_KEEP_RECENT_MESSAGES}`,
      },
      400
    );
  }
  const keepRecent = requestedKeepRecent ?? 6;

  // Honor the user's configured context window so the returned SessionInfo
  // matches what the rest of the chat surface reports.
  let userContextWindow: number | undefined;
  try {
    const userConfig = await modelConfigsRepo.getModel(LOCAL_OWNER_ID, provider, model);
    userContextWindow = userConfig?.contextWindow ?? undefined;
  } catch {
    /* fall back to pricing defaults */
  }

  try {
    const result = await compactContext(
      provider,
      model,
      keepRecent,
      userContextWindow,
      LOCAL_OWNER_ID,
      conversationId
    );
    return apiResponse(c, result);
  } catch (err) {
    return apiError(c, { code: ERROR_CODES.INTERNAL_ERROR, message: getErrorMessage(err) }, 500);
  }
});

// =====================================================
// CONVERSATION SEARCH
// =====================================================

/**
 * Full-text search across conversation history.
 * Uses PostgreSQL tsvector/tsquery for natural language search.
 */
chatHistoryRoutes.post('/search', async (c) => {
  const userId = LOCAL_OWNER_ID;
  const body = await parseJsonBody<{ query: string; limit?: number; offset?: number }>(c);

  if (!body?.query?.trim()) {
    return apiError(c, { code: ERROR_CODES.INVALID_INPUT, message: 'query is required' }, 400);
  }

  try {
    const limit = Math.min(body.limit ?? 50, 100);
    const offset = body.offset ?? 0;
    const chatRepo = new ChatRepository(userId);

    const results = await chatRepo.searchConversations(body.query.trim(), { limit, offset });

    return apiResponse(c, {
      conversations: results.map((conv) => ({
        id: conv.id,
        title: conv.title,
        agentId: conv.agentId,
        agentName: conv.agentName,
        provider: conv.provider,
        model: conv.model,
        messageCount: conv.messageCount,
        isArchived: conv.isArchived,
        createdAt: conv.createdAt.toISOString(),
        updatedAt: conv.updatedAt.toISOString(),
        source: conv.metadata?.source === 'channel' ? 'channel' : 'web',
        ftsRank: conv.ftsRank,
      })),
      total: results.length,
      query: body.query.trim(),
      limit,
      offset,
    });
  } catch (error) {
    log.error('Conversation search failed', { error: getErrorMessage(error) });
    return apiError(
      c,
      {
        code: ERROR_CODES.EXECUTION_ERROR,
        message: getErrorMessage(error, 'Search failed'),
      },
      500
    );
  }
});
