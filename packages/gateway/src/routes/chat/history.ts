/** The conversations in the database: list, search, read, rename, archive and delete. */

import { Hono } from 'hono';
import { z } from 'zod';
import { LOCAL_OWNER_ID } from '../../config/defaults.js';
import { channelMessagesRepo } from '../../db/repositories/channels/messages.js';
import { channelSessionsRepo } from '../../db/repositories/channels/sessions.js';
import { channelUsersRepo } from '../../db/repositories/channels/users.js';
import type { Conversation } from '../../db/repositories/chat/index.js';
import { ChatRepository } from '../../db/repositories/index.js';
import { readBody } from '../../middleware/validation.js';
import { promptInitializedConversations } from '../../services/chat/state.js';
import {
  channelTimeline,
  toMessageJson,
  webTimeline,
} from '../../services/conversation-timeline.js';
import { apiResponse, getPaginationParams, notFoundError } from '../helpers.js';
import { channelChatRoutes } from './channel-chat.js';
import { chatContextRoutes } from './context.js';
import { chatLogsRoutes } from './logs.js';

const MAX_IDS = 500;
const MAX_CHANNEL_MESSAGES = 500;

const idsSchema = z.array(z.string()).max(MAX_IDS, `Maximum ${MAX_IDS} IDs per request`);
const bulkDeleteSchema = z.union(
  [
    z.object({ all: z.literal(true) }),
    z.object({ olderThanDays: z.number().int().min(1).max(36_500) }),
    z.object({ ids: idsSchema.min(1) }),
  ],
  `Provide up to ${MAX_IDS} ids, all: true, or olderThanDays`
);
const bulkArchiveSchema = z.object({ ids: idsSchema, archived: z.boolean() });
const archiveSchema = z.object({ archived: z.boolean() });
const renameSchema = z.object({ title: z.string().max(500).optional() });
const searchSchema = z.object({
  query: z.string().trim().min(1),
  limit: z.number().int().min(1).max(100).default(50),
  offset: z.number().int().min(0).default(0),
});

const chatRepo = () => new ChatRepository(LOCAL_OWNER_ID);

function toConversationJson(conversation: Conversation) {
  const { id, title, agentId, agentName, provider, model, messageCount, isArchived } = conversation;
  const metadata = conversation.metadata ?? {};
  const isChannel = metadata.source === 'channel';
  return {
    id,
    title,
    agentId,
    agentName,
    provider,
    model,
    messageCount,
    isArchived,
    createdAt: conversation.createdAt.toISOString(),
    updatedAt: conversation.updatedAt.toISOString(),
    source: isChannel ? ('channel' as const) : ('web' as const),
    channelPlatform: isChannel ? ((metadata.platform as string) ?? null) : null,
    channelSenderName: isChannel ? ((metadata.displayName as string) ?? null) : null,
  };
}

export const chatHistoryRoutes = new Hono();

chatHistoryRoutes.route('/logs', chatLogsRoutes);
chatHistoryRoutes.route('/', chatContextRoutes);
chatHistoryRoutes.route('/', channelChatRoutes);

chatHistoryRoutes.get('/history', async (c) => {
  const { limit, offset } = getPaginationParams(c, 50);
  const filter = {
    search: c.req.query('search'),
    agentId: c.req.query('agentId'),
    isArchived: c.req.query('archived') === 'true',
    source: c.req.query('source'),
    channelPlatform: c.req.query('channelPlatform'),
  };
  const repo = chatRepo();
  const [conversations, total] = await Promise.all([
    repo.listConversations({ ...filter, limit, offset }),
    repo.countConversations(filter),
  ]);
  return apiResponse(c, {
    conversations: conversations.map(toConversationJson),
    total,
    limit,
    offset,
  });
});

/** Full-text search. */
chatHistoryRoutes.post('/search', async (c) => {
  const { query, limit, offset } = await readBody(c, searchSchema);
  const results = await chatRepo().searchConversations(query, { limit, offset });
  return apiResponse(c, {
    conversations: results.map((conversation) => ({
      ...toConversationJson(conversation),
      ftsRank: conversation.ftsRank,
      excerpt: conversation.excerpt,
    })),
    total: results.length,
    query,
    limit,
    offset,
  });
});

chatHistoryRoutes.post('/history/bulk-delete', async (c) => {
  const body = await readBody(c, bulkDeleteSchema);
  const repo = chatRepo();
  if ('ids' in body) {
    const deleted = await repo.deleteConversations(body.ids);
    for (const id of body.ids) promptInitializedConversations.delete(id);
    return apiResponse(c, { deleted });
  }
  const deleted = await ('all' in body
    ? repo.deleteAllConversations()
    : repo.deleteOldConversations(body.olderThanDays));
  // The others only get their system prompt again.
  promptInitializedConversations.clear();
  return apiResponse(c, { deleted });
});

chatHistoryRoutes.post('/history/bulk-archive', async (c) => {
  const { ids, archived } = await readBody(c, bulkArchiveSchema);
  return apiResponse(c, {
    updated: await chatRepo().archiveConversations(ids, archived),
    archived,
  });
});

chatHistoryRoutes.get('/history/:id', async (c) => {
  const id = c.req.param('id');
  const data = await chatRepo().getConversationWithMessages(id);
  if (!data) return notFoundError(c, 'Conversation', id);
  return apiResponse(c, {
    conversation: toConversationJson(data.conversation),
    messages: data.messages.map(toMessageJson),
  });
});

/** With what was sent and received on the channel, when it is held on one. */
chatHistoryRoutes.get('/history/:id/unified', async (c) => {
  const id = c.req.param('id');
  const data = await chatRepo().getConversationWithMessages(id);
  if (!data) return notFoundError(c, 'Conversation', id);
  const conversation = toConversationJson(data.conversation);
  if (conversation.source === 'web') {
    return apiResponse(c, { conversation, messages: webTimeline(data.messages) });
  }

  const [channelMessages, session] = await Promise.all([
    channelMessagesRepo.getByConversation(id, MAX_CHANNEL_MESSAGES),
    channelSessionsRepo.findByConversation(id),
  ]);
  const user = session && (await channelUsersRepo.getById(session.channelUserId));
  return apiResponse(c, {
    conversation: {
      ...conversation,
      channelSenderName: user?.displayName ?? conversation.channelSenderName,
    },
    messages: channelTimeline(channelMessages, data.messages),
    channelInfo: session && {
      platform: user?.platform ?? conversation.channelPlatform,
      channelPluginId: session.channelPluginId,
      platformChatId: session.platformChatId,
      senderName: user?.displayName,
      sessionId: session.id,
    },
  });
});

chatHistoryRoutes.delete('/history/:id', async (c) => {
  const id = c.req.param('id');
  if (!(await chatRepo().deleteConversation(id))) return notFoundError(c, 'Conversation', id);
  promptInitializedConversations.delete(id);
  return apiResponse(c, { deleted: true });
});

chatHistoryRoutes.patch('/history/:id/archive', async (c) => {
  const id = c.req.param('id');
  const { archived } = await readBody(c, archiveSchema);
  const updated = await chatRepo().updateConversation(id, { isArchived: archived });
  if (!updated) return notFoundError(c, 'Conversation', id);
  return apiResponse(c, { archived: updated.isArchived });
});

chatHistoryRoutes.patch('/history/:id', async (c) => {
  const id = c.req.param('id');
  const updated = await chatRepo().updateConversation(id, await readBody(c, renameSchema));
  if (!updated) return notFoundError(c, 'Conversation', id);
  return apiResponse(c, { id: updated.id, title: updated.title });
});
