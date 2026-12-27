/**
 * processViaBus — concurrency on the shared channel chat agent.
 *
 * Every channel chat runs on one cached chat agent per provider/model, so
 * concurrent turns must be serialized: otherwise the second turn hits the
 * agent's single-flight guard, or switches its active conversation under an
 * in-flight reply (writing chat A's answer into chat B).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Agent } from '@ownpilot/core/agent';
import { ToolRegistry } from '@ownpilot/core/tools';

const h = vi.hoisted(() => ({ agent: null as unknown }));

vi.mock('../services/agent/service.js', () => ({
  getOrCreateChatAgent: vi.fn(async () => h.agent),
  isDemoMode: vi.fn(async () => false),
}));
vi.mock('../services/llm/model-routing.js', () => ({
  resolveForChannel: vi.fn(async () => ({ provider: 'p', model: 'm' })),
  inferProviderForModel: vi.fn(() => 'p'),
}));
vi.mock('./normalizers/index.js', () => ({
  getNormalizer: () => ({
    normalizeIncoming: async (m: { text: string }) => ({ text: m.text, attachments: undefined }),
    normalizeOutgoing: (t: string) => t,
  }),
}));

import { processViaBus } from './channel-ai-routing.js';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}

/** Provider whose first completion blocks until released. */
function gatedProvider() {
  const firstCalled = deferred();
  const release = deferred();
  let calls = 0;
  return {
    firstCalled,
    release,
    provider: {
      type: 'openai',
      isReady: () => true,
      complete: async (req: { messages: Array<{ role: string; content: unknown }> }) => {
        calls++;
        const lastUser = [...req.messages].reverse().find((m) => m.role === 'user');
        if (calls === 1) {
          firstCalled.resolve();
          await release.promise;
        }
        return {
          ok: true,
          value: {
            id: `r${calls}`,
            content: `reply-to:${String(lastUser?.content)}`,
            finishReason: 'stop',
            model: 'm',
            createdAt: new Date(),
          },
        };
      },
    },
  };
}

// Mirrors the agent-execution middleware: agent.chat() → content or `Error: …`.
const bus = {
  process: async (msg: { content: string }, opts: { context: { agent: Agent } }) => {
    const result = await opts.context.agent.chat(msg.content);
    return {
      response: { content: result.ok ? result.value.content : `Error: ${result.error.message}` },
    };
  },
};

const deps = { sessionsRepo: { linkConversation: vi.fn() } as never, getChannel: () => undefined };

function turn(
  chatId: string,
  text: string,
  conversationId: string,
  over: { bus?: unknown; channel?: unknown } = {}
) {
  return processViaBus(
    (over.bus ?? bus) as never,
    {
      id: `${chatId}-${text}`,
      channelPluginId: 'channel.telegram',
      platform: 'telegram',
      platformChatId: chatId,
      text,
      sender: { platformUserId: 'owner', displayName: 'Owner', platform: 'telegram' },
      timestamp: new Date(),
      metadata: {},
    } as never,
    { sessionId: `s-${chatId}`, conversationId },
    { ownpilotUserId: 'default' },
    { ...deps, getChannel: () => over.channel as never }
  );
}

function assistantTexts(agent: Agent, conversationId: string): string[] {
  return (agent.getMemory().get(conversationId)?.messages ?? [])
    .filter((m) => m.role === 'assistant')
    .map((m) => String(m.content));
}

const nextMacrotask = () => new Promise((r) => setImmediate(r));

describe('processViaBus — shared agent serialization', () => {
  let gate: ReturnType<typeof gatedProvider>;
  let agent: Agent;

  beforeEach(() => {
    gate = gatedProvider();
    agent = new Agent(
      {
        name: 'chat',
        systemPrompt: 'sys',
        provider: { provider: 'openai', apiKey: 'k' },
        model: { model: 'm', maxTokens: 100 },
      } as never,
      { provider: gate.provider as never, tools: new ToolRegistry() }
    );
    h.agent = agent;
  });

  it('answers a second quick message in the same chat instead of rejecting it', async () => {
    const conv = agent.getMemory().create('sys').id;
    const first = turn('chatA', 'first', conv);
    await gate.firstCalled.promise;
    const second = turn('chatA', 'second', conv);
    await nextMacrotask();
    gate.release.resolve();

    expect(await Promise.all([first, second])).toEqual(['reply-to:first', 'reply-to:second']);
    expect(assistantTexts(agent, conv)).toEqual(['reply-to:first', 'reply-to:second']);
  });

  it.each([true, false])('asks in the chat when the channel has buttons (%s)', async (buttons) => {
    const requestApproval = vi.fn(async () => true);
    let asked: unknown;
    const asking = {
      process: async (_: unknown, { context }: { context: Record<string, unknown> }) => {
        const ask = context.askPerson as ((q: object) => Promise<boolean>) | undefined;
        asked = await ask?.({ tools: 'core.send_email', details: 'to a@b.c' });
        return { response: { content: 'ok' } };
      },
    };
    const conv = agent.getMemory().create('sys').id;
    await turn('chatA', 'x', conv, { bus: asking, channel: buttons ? { requestApproval } : {} });
    expect(asked).toBe(buttons ? true : undefined);
    if (buttons) {
      expect(requestApproval).toHaveBeenCalledWith('chatA', {
        toolName: 'core.send_email',
        description: 'to a@b.c',
      });
    }
  });

  it('keeps each chat reply in its own conversation when chats overlap', async () => {
    const convX = agent.getMemory().create('sys').id;
    const convY = agent.getMemory().create('sys').id;
    const a = turn('chatA', 'A', convX);
    await gate.firstCalled.promise;
    const b = turn('chatB', 'B', convY);
    await nextMacrotask();
    gate.release.resolve();

    expect(await Promise.all([a, b])).toEqual(['reply-to:A', 'reply-to:B']);
    expect(assistantTexts(agent, convX)).toEqual(['reply-to:A']);
    expect(assistantTexts(agent, convY)).toEqual(['reply-to:B']);
  });
});
