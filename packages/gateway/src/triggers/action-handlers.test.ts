/**
 * Trigger action handlers — chat handler agent isolation.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mockGetOrCreateChatAgent, mockProcess } = vi.hoisted(() => ({
  mockGetOrCreateChatAgent: vi.fn(),
  mockProcess: vi.fn(),
}));

vi.mock('../services/agent/service.js', () => ({
  getOrCreateChatAgent: mockGetOrCreateChatAgent,
}));

// action-handlers.ts loads getLLMRouter / getMessageBus via a dynamic
// import('@ownpilot/core') (barrel), so the barrel mock is the one that applies.
// eslint-disable-next-line no-restricted-syntax
vi.mock('@ownpilot/core', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getLLMRouter: () => ({
    pick: async () => ({
      provider: 'prov',
      model: 'mod',
      fallbackProvider: 'fbp',
      fallbackModel: 'fbm',
    }),
  }),
  getMessageBus: () => ({ process: mockProcess }),
}));

const notifyOwner = vi.hoisted(() => vi.fn(async () => ['telegram']));
vi.mock('../services/notification-router.js', () => ({ notifyOwner }));

import { registerTriggerActionHandlers } from './action-handlers.js';
import type { TriggerEngine } from './engine.js';

type ChatHandler = (message: string, payload: Record<string, unknown>) => Promise<unknown>;

function captureChatHandler(): ChatHandler {
  let handler: ChatHandler | null = null;
  registerTriggerActionHandlers({
    setChatHandler: (fn: ChatHandler) => {
      handler = fn;
    },
    registerActionHandler: vi.fn(),
  } as unknown as TriggerEngine);
  return handler!;
}

function fakeAgent(isProcessing = false, messages: unknown[] = []) {
  return {
    reset: vi.fn(),
    getState: () => ({ isProcessing }),
    getConversation: () => ({ id: 'conv-1', messages }),
  };
}

describe('trigger chat handler', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockProcess.mockResolvedValue({ response: { content: 'done', metadata: {} } });
  });

  it('uses a dedicated per-trigger agent, never the shared pulse agent', async () => {
    // The bare (provider, model, fallback) key is shared with the autonomy pulse /
    // scheduler / soul heartbeat; reset() on it hijacks their in-flight chat.
    const agent = fakeAgent();
    mockGetOrCreateChatAgent.mockResolvedValue(agent);
    const chat = captureChatHandler();

    const result = await chat('Morning briefing', { triggerId: 'trig-42' });

    expect(mockGetOrCreateChatAgent).toHaveBeenCalledWith(
      'prov',
      'mod',
      { provider: 'fbp', model: 'fbm' },
      null,
      'trigger-trig-42'
    );
    expect(agent.reset).toHaveBeenCalledTimes(1);
    expect(mockProcess).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ content: 'done', toolCalls: 0 });
  });

  it('falls back to a dedicated ad-hoc key when the payload has no triggerId', async () => {
    mockGetOrCreateChatAgent.mockResolvedValue(fakeAgent());
    const chat = captureChatHandler();

    await chat('hello', {});

    expect(mockGetOrCreateChatAgent.mock.calls[0]?.[4]).toBe('trigger-adhoc');
  });

  it('refuses (without resetting) when the trigger agent is already mid-chat', async () => {
    const busy = fakeAgent(true);
    mockGetOrCreateChatAgent.mockResolvedValue(busy);
    const chat = captureChatHandler();

    await expect(chat('again', { triggerId: 'trig-42', manual: true })).rejects.toThrow(
      'A chat for this trigger is already in progress'
    );
    expect(busy.reset).not.toHaveBeenCalled();
    expect(mockProcess).not.toHaveBeenCalled();
  });

  it('marks a turn with the data of a webhook, and no other', async () => {
    mockGetOrCreateChatAgent.mockResolvedValue(fakeAgent());
    const chat = captureChatHandler();
    await chat('hi', { triggerId: 't', __webhook: { body: 'x' } });
    await chat('hi', { triggerId: 't' });
    const marks = mockProcess.mock.calls.map(([, options]) => options.context.outsideData);
    expect(marks).toEqual([true, false]);
  });

  describe('sending the answer', () => {
    // As the agent leaves it: the calls are in the conversation, and the last
    // response, which is all that the bus gives, has none.
    const answer = (content: string, toolCalls: { id: string }[] = [], isError = false) => {
      mockProcess.mockResolvedValue({ response: { content, metadata: { toolCalls: undefined } } });
      mockGetOrCreateChatAgent.mockResolvedValue(
        fakeAgent(false, [
          { role: 'user', content: 'x' },
          { role: 'assistant', content: '', toolCalls },
          { role: 'tool', toolResults: toolCalls.map(({ id }) => ({ toolCallId: id, isError })) },
          { role: 'assistant', content },
        ])
      );
    };
    const run = (payload: Record<string, unknown>) =>
      captureChatHandler()('Look up the weather', payload);

    it('sends it when the trigger asks for it, and tells the model so', async () => {
      answer('Sunny');
      expect(await run({ deliver: true })).toMatchObject({ delivered: ['telegram'] });
      expect(notifyOwner).toHaveBeenCalledWith('Sunny', { source: 'trigger' });
      expect(mockProcess.mock.calls[0]![0].content).toContain('is sent to the user');
    });

    it('does not send it for a trigger of before, whose prompt stays as it is', async () => {
      answer('Sunny');
      await run({});
      expect(notifyOwner).not.toHaveBeenCalled();
      expect(mockProcess.mock.calls[0]![0].content).toBe('Look up the weather');
    });

    it('sends nothing when there is nothing to tell', async () => {
      answer('[SILENT]');
      await run({ deliver: true });
      answer('  ');
      await run({ deliver: true });
      expect(notifyOwner).not.toHaveBeenCalled();
    });

    it.each([
      { id: 'a', name: 'core__send_user_notification', arguments: '{"message":"Sunny"}' },
      {
        id: 'b',
        name: 'use_tool',
        arguments: '{"tool_name":"core.send_channel_message","arguments":{"text":"Sunny"}}',
      },
    ])('does not send it twice when the model told the user with $name', async (call) => {
      answer('Done', [call]);
      await run({ deliver: true });
      expect(notifyOwner).not.toHaveBeenCalled();
    });

    it('sends it when other tools ran', async () => {
      answer('Sunny', [
        { id: 'c', name: 'use_tool', arguments: '{"tool_name":"core.get_weather"}' },
      ] as never);
      await run({ deliver: true });
      expect(notifyOwner).toHaveBeenCalledTimes(1);
    });

    it('sends it when the message of the model did not get through', async () => {
      const call = { id: 'd', name: 'send_user_notification', arguments: '{"message":"Sunny"}' };
      answer('Sunny', [call], true);
      await run({ deliver: true });
      expect(notifyOwner).toHaveBeenCalledTimes(1);
    });
  });
});
