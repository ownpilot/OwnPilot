import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ConversationMemory, type Message } from '@ownpilot/core/agent';

const { cache, complete, databaseMessages, deleteMessage, addMessage } = vi.hoisted(() => ({
  cache: new Map(),
  complete: vi.fn(),
  databaseMessages: vi.fn(async () => [] as Array<{ id: string; role: string; createdAt: string }>),
  deleteMessage: vi.fn(async () => true),
  addMessage: vi.fn(async () => ({ id: 'summary' })),
}));

vi.mock('@ownpilot/core/agent', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  createProvider: () => ({ complete }),
}));
vi.mock('../../db/repositories/index.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  modelConfigsRepo: { getUserProviderConfig: async () => null, getProvider: async () => null },
}));
vi.mock('./cache.js', () => ({
  NATIVE_PROVIDERS: new Set(['openai']),
  chatAgentCache: cache,
  getProviderApiKey: async () => 'test-key',
  loadProviderConfig: () => ({}),
}));
vi.mock('./session-info.js', () => ({ getSessionInfo: () => ({ messageCount: 0 }) }));
vi.mock('../../db/repositories/chat/index.js', () => ({
  ChatRepository: class {
    getMessages = databaseMessages;
    deleteMessage = deleteMessage;
    addMessage = addMessage;
    transaction = async (fn: () => Promise<void>) => fn();
  },
}));

import { compactContext } from './agent-context.js';

function setup(messages: Message[], maxTokens = 100_000) {
  const memory = new ConversationMemory({ maxTokens });
  const conversation = memory.createWithId('conv-1');
  for (const message of messages) memory.addMessage(conversation.id, message);
  cache.set('chat|openai|test|conv_conv-1', {
    getConversation: () => memory.get(conversation.id),
    getMemory: () => memory,
  });
  return memory;
}

const turns = (count: number): Message[] =>
  Array.from({ length: count }, (_, i) => ({
    role: i % 2 === 0 ? 'user' : 'assistant',
    content: `message-${i}`,
  }));
const compact = (keep = 6, userId?: string) =>
  compactContext('openai', 'test', keep, undefined, userId, 'conv-1');

beforeEach(() => {
  vi.clearAllMocks();
  cache.clear();
  complete.mockResolvedValue({ ok: true, value: { content: 'A useful summary.' } });
  databaseMessages.mockResolvedValue([]);
});

describe('context compaction with real conversation memory', () => {
  it('keeps the last six complete messages as an unaffected control', async () => {
    const messages = turns(12);
    const memory = setup(messages);
    expect((await compact()).compacted).toBe(true);
    expect(memory.get('conv-1')?.messages.slice(2)).toEqual(messages.slice(6));
  });

  it('does not leave a tool result without its assistant tool call', async () => {
    const messages: Message[] = [
      ...turns(6),
      { role: 'user', content: 'Inspect the file' },
      {
        role: 'assistant',
        content: '',
        toolCalls: [{ id: 'call-1', name: 'read_file', arguments: '{}' }],
      },
      {
        role: 'tool',
        content: '',
        toolResults: [{ toolCallId: 'call-1', content: 'file contents', isError: false }],
      },
      { role: 'assistant', content: 'Here is the result' },
      { role: 'user', content: 'Continue' },
      { role: 'assistant', content: 'Continuing' },
    ];
    const memory = setup(messages);
    expect((await compact(4)).compacted).toBe(true);
    const remaining = memory.get('conv-1')!.messages.slice(2);
    expect(remaining[0]?.role).toBe('user');
    for (const [index, message] of remaining.entries()) {
      for (const result of message.toolResults ?? []) {
        expect(
          remaining
            .slice(0, index)
            .flatMap((m) => m.toolCalls ?? [])
            .map((c) => c.id)
        ).toContain(result.toolCallId);
      }
    }
  });

  it('summarizes stored history even when token windowing hides the old turns', async () => {
    setup(
      turns(12).map((m) => ({ ...m, content: String(m.content).repeat(20) })),
      120
    );
    const result = await compact(2);
    expect(result.compacted).toBe(true);
    expect(complete.mock.calls[0]?.[0].messages[1].content).toContain('message-0');
  });

  it('retains tool arguments and results in the summary input', async () => {
    setup([
      { role: 'user', content: 'Check config' },
      {
        role: 'assistant',
        content: '',
        toolCalls: [{ id: 't', name: 'read_file', arguments: '{"path":"config.json"}' }],
      },
      {
        role: 'tool',
        content: '',
        toolResults: [{ toolCallId: 't', content: 'port=9876', isError: false }],
      },
      { role: 'assistant', content: 'Checked' },
      ...turns(8),
    ]);
    await compact(4);
    expect(complete.mock.calls[0]?.[0].messages[1].content).toContain('config.json');
    expect(complete.mock.calls[0]?.[0].messages[1].content).toContain('port=9876');
  });

  it('rejects a same-length replacement while summarization is in flight', async () => {
    const memory = setup(turns(12));
    let release!: (value: unknown) => void;
    let entered!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    complete.mockImplementationOnce(() => {
      entered();
      return new Promise((resolve) => {
        release = resolve;
      });
    });
    const pending = compact();
    await started;
    memory.clearMessages('conv-1');
    const replacement = turns(12).map((m) => ({ ...m, content: `replacement ${m.content}` }));
    for (const message of replacement) memory.addMessage('conv-1', message);
    release({ ok: true, value: { content: 'stale summary' } });
    expect(await pending).toMatchObject({ compacted: false, reason: 'concurrent_modification' });
    expect(memory.get('conv-1')?.messages).toEqual(replacement);
  });

  it('compacts everything when keepRecent is zero, including the database mirror', async () => {
    const memory = setup(turns(6));
    databaseMessages.mockResolvedValue(
      turns(6).map((m, i) => ({
        id: `m-${i}`,
        role: m.role,
        createdAt: new Date(1000 + i).toISOString(),
      }))
    );
    expect((await compact(0, 'user-1')).compacted).toBe(true);
    expect(memory.get('conv-1')?.messages).toHaveLength(2);
    expect(deleteMessage).toHaveBeenCalledTimes(6);
    expect(addMessage).toHaveBeenCalledTimes(2);
  });
});
