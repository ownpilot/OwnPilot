import { expect, it, vi } from 'vitest';
import type { Agent } from '@ownpilot/core/agent';
import { createStreamCallbacks, type StreamingConfig } from './streaming.js';
import { getSessionInfo } from '../agent/session-info.js';
import { recordPromptCache } from '../agent/prompt-cache.js';

vi.mock('../agent/service.js', () => import('../agent/session-info.js'));
vi.mock('@ownpilot/core/services', async (original) => ({
  ...(await original<typeof import('@ownpilot/core/services')>()),
  getLLMRouter: () => ({ getContextWindow: () => 1000 }),
}));

const usage = (promptTokens: number, cachedTokens?: number) => ({
  promptTokens,
  cachedTokens,
  totalTokens: promptTokens,
  completionTokens: 0,
});
function makeAgent() {
  return {
    getConversation: () => ({ id: 'chat' }),
    getMemory: () => ({ getStats: () => ({ messageCount: 2, estimatedTokens: 42 }) }),
  } as unknown as Agent;
}

it('weighs measured input once per SSE call without carrying usage into a later call', () => {
  const agent = makeAgent();
  const writeSSE = vi.fn();
  const { callbacks } = createStreamCallbacks({
    agent,
    conversationId: 'chat',
    provider: 'openai',
    model: 'test',
    sseStream: { writeSSE },
  } as unknown as StreamingConfig);
  const chunk = callbacks.onChunk!;
  chunk({ id: '1', done: false, usage: usage(100, 80) });
  chunk({ id: '1', done: true });
  chunk({ id: '2', done: true, usage: usage(300, 0) });
  chunk({ id: '3', done: true });
  const sessions = writeSSE.mock.calls
    .filter(([event]) => event.event === 'done')
    .map(([event]) => JSON.parse(event.data).session);
  expect(sessions[0]).toMatchObject({
    cachedTokens: 80,
    estimatedTokens: 100,
    promptCache: { hitRatio: 0.8 },
  });
  expect(sessions[1]).toMatchObject({ estimatedTokens: 300, promptCache: { hitRatio: 0.2 } });
  expect(sessions[2]).toMatchObject({
    estimatedTokens: 42,
    promptCache: { calls: 3, reportedCalls: 2, readTokens: 80, inputTokens: 400, hitRatio: 0.2 },
  });
});

it('isolates sessions and agents and never treats writes or invalid counts as hits', () => {
  const agent = makeAgent();
  const info = () => getSessionInfo(agent, 'provider', 'model').promptCache;
  recordPromptCache(agent, 'other', usage(100, 100));
  recordPromptCache(makeAgent(), 'chat', usage(100, 100));
  expect(info()).toBeUndefined();
  recordPromptCache(agent, 'chat', { ...usage(100), cacheWriteTokens: 90 });
  recordPromptCache(agent, 'chat', usage(20, 21));
  expect(info()).toMatchObject({ hitRatio: null, writeTokens: 90, reportedCalls: 0 });
  recordPromptCache(agent, 'chat', usage(20, 0));
  expect(info()).toMatchObject({ hitRatio: 0, reportedCalls: 1 });
});
