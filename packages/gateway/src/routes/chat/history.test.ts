import { Hono } from 'hono';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { errorHandler } from '../../middleware/error-handler.js';

const h = vi.hoisted(() => {
  const mocks = <K extends string>(...names: K[]) =>
    Object.fromEntries(names.map((name) => [name, vi.fn()])) as Record<K, ReturnType<typeof vi.fn>>;
  return {
    chat: mocks(
      ...(['listConversations', 'countConversations', 'searchConversations'] as const),
      ...(['getConversation', 'getConversationWithMessages', 'updateConversation'] as const),
      ...(['deleteConversation', 'deleteConversations', 'deleteAllConversations'] as const),
      ...(['deleteOldConversations', 'archiveConversations', 'addMessage'] as const)
    ),
    logs: mocks('list', 'count', 'getStats', 'getLog', 'clearAll', 'deleteOldLogs'),
    agents: mocks(
      ...(['resetChatAgentContext', 'clearAllChatAgentCaches', 'getDefaultModel'] as const),
      ...(['getContextBreakdown', 'compactContext'] as const)
    ),
    channel: mocks('send', 'processIncomingMessage'),
    owner: mocks('getOwnerUserId', 'getOwnerChatId'),
    channelMessages: mocks('getByConversation', 'create'),
    sessions: mocks('findByConversation'),
    users: mocks('getById'),
    models: mocks('getModel'),
    getDefaultProvider: vi.fn(),
    hasChannelService: vi.fn(),
    broadcast: vi.fn(),
  };
});

vi.mock('../../db/repositories/index.js', () => ({
  ChatRepository: class {
    constructor() {
      return h.chat;
    }
  },
  LogsRepository: class {
    constructor() {
      return h.logs;
    }
  },
}));
vi.mock('../../db/repositories/model-configs.js', () => ({ modelConfigsRepo: h.models }));
vi.mock('../../db/repositories/channels/messages.js', () => ({
  channelMessagesRepo: h.channelMessages,
}));
vi.mock('../../db/repositories/channels/sessions.js', () => ({ channelSessionsRepo: h.sessions }));
vi.mock('../../db/repositories/channels/users.js', () => ({ channelUsersRepo: h.users }));
vi.mock('../settings.js', () => ({ getDefaultProvider: h.getDefaultProvider }));
vi.mock('../agents/index.js', () => h.agents);
vi.mock('../../services/pairing-service.js', () => h.owner);
vi.mock('../../services/middleware/context-injection.js', () => ({ clearInjectionCache: vi.fn() }));
vi.mock('../../ws/server.js', () => ({ wsGateway: { broadcast: h.broadcast } }));
vi.mock('@ownpilot/core/channels', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getChannelService: () => h.channel,
  hasChannelService: h.hasChannelService,
}));

import { promptInitializedConversations } from '../../services/chat/state.js';
import { fallbackModel } from '../../services/llm/fallback-model.js';
import { chatHistoryRoutes } from './history.js';

const app = new Hono();
app.route('/chat', chatHistoryRoutes);
app.onError(errorHandler);

const call = async (method: string, path: string, body?: unknown) => {
  const res = await app.request(`/chat${path}`, {
    method,
    body: body === undefined || typeof body === 'string' ? body : JSON.stringify(body),
  });
  const { data, error } = await res.json();
  return { status: res.status, data, error };
};

const date = new Date('2026-01-01');
const conversation = {
  id: 'web',
  title: 'Chat',
  provider: 'openai',
  model: 'm',
  messageCount: 2,
  isArchived: false,
  createdAt: date,
  updatedAt: date,
  metadata: {} as Record<string, unknown>,
};
const onChannel = {
  ...conversation,
  id: 'ch',
  metadata: { source: 'channel', platform: 'telegram', displayName: 'Old name' },
};
const session = {
  id: 's',
  channelPluginId: 'channel.telegram',
  platformChatId: '5',
  channelUserId: 'u',
};
const messages = [{ id: 'm', role: 'user', content: 'hi', createdAt: date }];

beforeEach(() => {
  vi.resetAllMocks();
  promptInitializedConversations.clear();
  for (const name of ['getConversation', 'getConversationWithMessages'] as const) {
    h.chat[name].mockImplementation(async (id: string) => {
      const found = [conversation, onChannel].find((entry) => entry.id === id);
      return found && name === 'getConversationWithMessages'
        ? { conversation: found, messages }
        : (found ?? null);
    });
  }
  h.sessions.findByConversation.mockResolvedValue(session);
  h.channelMessages.getByConversation.mockResolvedValue([]);
  h.channelMessages.create.mockResolvedValue({});
  h.chat.addMessage.mockResolvedValue({});
  h.hasChannelService.mockReturnValue(true);
  h.models.getModel.mockResolvedValue({ contextWindow: 1000 });
  h.getDefaultProvider.mockResolvedValue('anthropic');
  h.agents.getDefaultModel.mockResolvedValue('default-model');
});

describe('conversations', () => {
  it('lists them with their channel', async () => {
    h.chat.listConversations.mockResolvedValue([conversation, onChannel]);
    h.chat.countConversations.mockResolvedValue(7);
    const { data } = await call('GET', '/history?limit=2&offset=1&search=x&archived=true');
    expect(data).toMatchObject({ total: 7, limit: 2, offset: 1 });
    expect(data.conversations).toMatchObject([
      { id: 'web', source: 'web', channelPlatform: null, updatedAt: date.toISOString() },
      { id: 'ch', source: 'channel', channelPlatform: 'telegram', channelSenderName: 'Old name' },
    ]);
    const filter = expect.objectContaining({ search: 'x', isArchived: true });
    expect(h.chat.listConversations).toHaveBeenCalledWith(filter);
    expect(h.chat.countConversations).toHaveBeenCalledWith(filter);
  });

  it('searches them', async () => {
    h.chat.searchConversations.mockResolvedValue([{ ...conversation, ftsRank: 0.5 }]);
    const { data } = await call('POST', '/search', { query: ' tea ' });
    expect(data).toMatchObject({ query: 'tea', total: 1, conversations: [{ ftsRank: 0.5 }] });
    expect(h.chat.searchConversations).toHaveBeenCalledWith('tea', { limit: 50, offset: 0 });
    for (const body of [
      {},
      { query: ' ' },
      { query: 'x', limit: -1 },
      { query: 'x', offset: 'a' },
    ]) {
      expect((await call('POST', '/search', body)).status).toBe(400);
    }
  });

  it('reads one', async () => {
    const { data } = await call('GET', '/history/web');
    expect(data.conversation.id).toBe('web');
    expect(data.messages).toMatchObject([{ id: 'm', createdAt: date.toISOString() }]);
  });

  it('reads one with its channel', async () => {
    expect((await call('GET', '/history/web/unified')).data.messages).toMatchObject([
      { id: 'm', source: 'web' },
    ]);
    h.users.getById.mockResolvedValue({ displayName: 'New name', platform: 'telegram' });
    const { data } = await call('GET', '/history/ch/unified');
    expect(data.conversation.channelSenderName).toBe('New name');
    expect(data.channelInfo).toEqual({
      platform: 'telegram',
      channelPluginId: 'channel.telegram',
      platformChatId: '5',
      senderName: 'New name',
      sessionId: 's',
    });
    h.sessions.findByConversation.mockResolvedValue(null);
    expect((await call('GET', '/history/ch/unified')).data).toMatchObject({
      conversation: { channelSenderName: 'Old name' },
      channelInfo: null,
    });
  });

  it('renames and archives one', async () => {
    h.chat.updateConversation.mockResolvedValue({ id: 'web', title: 'New', isArchived: true });
    expect((await call('PATCH', '/history/web', { title: 'New' })).data).toEqual({
      id: 'web',
      title: 'New',
    });
    expect(h.chat.updateConversation).toHaveBeenLastCalledWith('web', { title: 'New' });
    const archived = await call('PATCH', '/history/web/archive', { archived: true });
    expect(archived.data).toEqual({ archived: true });
    expect((await call('PATCH', '/history/web', { title: 5 })).status).toBe(400);
    expect((await call('PATCH', '/history/web/archive', {})).status).toBe(400);
  });

  it('deletes one', async () => {
    h.chat.deleteConversation.mockResolvedValue(true);
    promptInitializedConversations.add('web');
    expect((await call('DELETE', '/history/web')).data).toEqual({ deleted: true });
    expect(promptInitializedConversations.has('web')).toBe(false);
  });

  it.each([
    ['GET', '/history/gone'],
    ['GET', '/history/gone/unified'],
    ['DELETE', '/history/gone'],
    ['PATCH', '/history/gone', { title: 'x' }],
    ['PATCH', '/history/gone/archive', { archived: true }],
    ['POST', '/history/gone/channel-reply', { text: 'x' }],
    ['POST', '/channel-send', { conversationId: 'gone', text: 'x' }],
    ['GET', '/logs/gone'],
  ])('%s %s answers 404', async (method, path, body?: unknown) => {
    expect((await call(method, path, body)).status).toBe(404);
  });

  it('deletes many', async () => {
    h.chat.deleteConversations.mockResolvedValue(1);
    h.chat.deleteAllConversations.mockResolvedValue(20_000);
    h.chat.deleteOldConversations.mockResolvedValue(5);
    promptInitializedConversations.add('a').add('b');

    expect((await call('POST', '/history/bulk-delete', { ids: ['a'] })).data.deleted).toBe(1);
    expect([...promptInitializedConversations]).toEqual(['b']);
    expect((await call('POST', '/history/bulk-delete', { all: true })).data.deleted).toBe(20_000);
    expect((await call('POST', '/history/bulk-delete', { olderThanDays: 30 })).data.deleted).toBe(
      5
    );
    expect(h.chat.deleteOldConversations).toHaveBeenCalledWith(30);
  });

  const tooMany = Array.from({ length: 501 }, String);
  it.each<unknown>([
    '{',
    {},
    { ids: [] },
    { ids: tooMany },
    { all: false },
    { olderThanDays: 0 },
    { olderThanDays: 1.5 },
  ])('deletes nothing for %j', async (body) => {
    expect((await call('POST', '/history/bulk-delete', body)).status).toBe(400);
    for (const name of [
      'deleteConversations',
      'deleteAllConversations',
      'deleteOldConversations',
    ] as const) {
      expect(h.chat[name]).not.toHaveBeenCalled();
    }
  });

  it('archives many', async () => {
    h.chat.archiveConversations.mockResolvedValue(2);
    const path = '/history/bulk-archive';
    expect((await call('POST', path, { ids: ['a', 'b'], archived: false })).data).toEqual({
      updated: 2,
      archived: false,
    });
    for (const body of [{ ids: ['a'] }, { archived: true }, { ids: tooMany, archived: true }]) {
      expect((await call('POST', path, body)).status).toBe(400);
    }
  });
});

describe('writing to a channel from the web UI', () => {
  const reply = (text = ' hi ') => call('POST', '/history/ch/channel-reply', { text });
  const send = (text = ' hi ') => call('POST', '/channel-send', { conversationId: 'ch', text });

  it('replies in the place of the assistant', async () => {
    h.channel.send.mockResolvedValue('77');
    // What is sent is sent, also when it cannot be stored.
    h.channelMessages.create.mockRejectedValue(new Error('database'));
    h.chat.addMessage.mockRejectedValue(new Error('database'));
    expect((await reply()).data).toEqual({
      sent: true,
      messageId: '77',
      channelPluginId: 'channel.telegram',
    });
    expect(h.channel.send).toHaveBeenCalledWith('channel.telegram', {
      platformChatId: '5',
      text: 'hi',
    });
    expect(h.channelMessages.create).toHaveBeenCalledWith(
      expect.objectContaining({
        externalId: '77',
        direction: 'outbound',
        content: 'hi',
        conversationId: 'ch',
      })
    );
    expect(h.chat.addMessage).toHaveBeenCalledWith(
      expect.objectContaining({ role: 'assistant', content: 'hi', conversationId: 'ch' })
    );
    expect(h.broadcast.mock.calls.map(([event]) => event)).toEqual([
      'channel:message',
      'data:changed',
    ]);
  });

  it('says why a reply was not sent', async () => {
    h.channel.send.mockRejectedValue(new Error('Telegram bot is not connected'));
    const { status, error } = await reply();
    expect([status, error.message]).toEqual([500, 'Telegram bot is not connected']);
    expect(h.channelMessages.create).not.toHaveBeenCalled();
  });

  it('asks the assistant in the place of the owner', async () => {
    h.owner.getOwnerUserId.mockResolvedValue('7');
    h.owner.getOwnerChatId.mockResolvedValue('8');
    h.channel.processIncomingMessage.mockRejectedValue(new Error('later'));
    expect((await send()).data).toEqual({ queued: true });
    expect(h.channel.processIncomingMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        id: expect.stringMatching(/^webui:/),
        channelPluginId: 'channel.telegram',
        platform: 'telegram',
        platformChatId: '8',
        sender: { platformUserId: '7', platform: 'telegram', displayName: 'Web UI' },
        text: 'hi',
        metadata: { fromWebUI: true, conversationId: 'ch' },
      })
    );
  });

  it('needs an owner', async () => {
    h.owner.getOwnerUserId.mockResolvedValue(null);
    expect((await send()).error.message).toContain('No owner registered');
  });

  it('needs a text, a channel, its session and the service', async () => {
    for (const write of [reply, send]) {
      expect((await write(' ')).status).toBe(400);
      h.sessions.findByConversation.mockResolvedValueOnce(null);
      expect((await write()).status).toBe(404);
      h.hasChannelService.mockReturnValueOnce(false);
      expect((await write()).status).toBe(503);
    }
    expect((await call('POST', '/history/web/channel-reply', { text: 'x' })).status).toBe(400);
    expect((await call('POST', '/channel-send', { conversationId: 'web', text: 'x' })).status).toBe(
      400
    );
    expect((await call('POST', '/channel-send', { text: 'x' })).status).toBe(400);
  });
});

describe('logs', () => {
  it('lists them', async () => {
    h.logs.list.mockResolvedValue([
      { id: 'l', type: 'chat', createdAt: date, requestBody: 'secret' },
    ]);
    h.logs.count.mockResolvedValue(42);
    const { data } = await call('GET', '/logs?type=chat&errors=false&conversationId=c&limit=5');
    expect(data).toMatchObject({ total: 42, limit: 5, logs: [{ id: 'l', type: 'chat' }] });
    expect(data.logs[0]).not.toHaveProperty('requestBody');
    expect(h.logs.list).toHaveBeenCalledWith({
      limit: 5,
      offset: 0,
      type: 'chat',
      hasError: false,
      conversationId: 'c',
    });
    await call('GET', '/logs?type=nonsense');
    expect(h.logs.list).toHaveBeenLastCalledWith(
      expect.objectContaining({ limit: 100, type: undefined, hasError: undefined })
    );
  });

  it('has statistics and details', async () => {
    h.logs.getStats.mockResolvedValue({ totalRequests: 3 });
    expect((await call('GET', '/logs/stats?days=2')).data).toEqual({ totalRequests: 3 });
    const days = (Date.now() - h.logs.getStats.mock.calls[0]![0].getTime()) / 86_400_000;
    expect(Math.round(days)).toBe(2);
    h.logs.getLog.mockResolvedValue({ id: 'l' });
    expect((await call('GET', '/logs/l')).data).toEqual({ id: 'l' });
  });

  it('deletes them', async () => {
    h.logs.clearAll.mockResolvedValue(9);
    h.logs.deleteOldLogs.mockResolvedValue(4);
    expect((await call('DELETE', '/logs?all=true&olderThanDays=5')).data).toEqual({
      deleted: 9,
      mode: 'all',
    });
    expect((await call('DELETE', '/logs')).data).toEqual({
      deleted: 4,
      mode: 'older than 30 days',
    });
    await call('DELETE', '/logs?olderThanDays=100000000');
    expect(h.logs.deleteOldLogs).toHaveBeenLastCalledWith(36_500);
  });
});

describe('the memory of the agent', () => {
  it('is reset for one model, or the default one', async () => {
    h.agents.resetChatAgentContext.mockReturnValue({ reset: true, newSessionId: 'n' });
    promptInitializedConversations.add('a');
    const { data } = await call('POST', '/reset-context', { provider: 'openai', model: 'm' });
    expect(data).toMatchObject({ reset: true, newSessionId: 'n', provider: 'openai', model: 'm' });
    expect(promptInitializedConversations.size).toBe(0);

    await call('POST', '/reset-context', {});
    expect(h.agents.resetChatAgentContext).toHaveBeenLastCalledWith('anthropic', 'default-model');
    h.agents.getDefaultModel.mockResolvedValue(null);
    await call('POST', '/reset-context', {});
    expect(h.agents.resetChatAgentContext).toHaveBeenLastCalledWith(
      'anthropic',
      fallbackModel('anthropic')
    );
    expect((await call('POST', '/reset-context', '{')).status).toBe(400);
  });

  it('is reset for all', async () => {
    h.agents.clearAllChatAgentCaches.mockReturnValue(3);
    expect((await call('POST', '/reset-context', { clearAll: true })).data.cleared).toBe(3);
  });

  it('is shown with the context window that the user set', async () => {
    h.agents.getContextBreakdown.mockReturnValue(null);
    const path = '/context-detail?provider=openai&model=m&conversationId=c';
    expect((await call('GET', path)).data).toEqual({ breakdown: null });
    expect(h.agents.getContextBreakdown).toHaveBeenCalledWith('openai', 'm', 1000, 'c');
    h.models.getModel.mockRejectedValue(new Error('database'));
    await call('GET', '/context-detail');
    expect(h.agents.getContextBreakdown).toHaveBeenLastCalledWith(
      'anthropic',
      'default-model',
      undefined,
      undefined
    );
  });

  it('is compacted', async () => {
    h.agents.compactContext.mockResolvedValue({ compacted: true });
    expect((await call('POST', '/compact', { conversationId: 'c' })).data).toEqual({
      compacted: true,
    });
    expect(h.agents.compactContext).toHaveBeenCalledWith(
      ...['anthropic', 'default-model', 6, 1000, 'default', 'c']
    );
    await call('POST', '/compact', { keepRecentMessages: 0 });
    expect(h.agents.compactContext.mock.lastCall![2]).toBe(0);
    for (const keepRecentMessages of [-1, 1.5, 101, '6', null]) {
      expect((await call('POST', '/compact', { keepRecentMessages })).status).toBe(400);
    }
    h.agents.compactContext.mockRejectedValue(new Error('The model refused'));
    expect((await call('POST', '/compact', {})).error.message).toBe('The model refused');
  });
});
