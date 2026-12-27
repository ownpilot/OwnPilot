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

function fakeAgent(isProcessing = false) {
  return {
    reset: vi.fn(),
    getState: () => ({ isProcessing }),
    getConversation: () => ({ id: 'conv-1' }),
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
});
