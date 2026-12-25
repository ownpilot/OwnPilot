import { afterEach, describe, expect, it, vi } from 'vitest';
import { Agent, createSimpleAgent } from './agent.js';
import { ToolRegistry } from './tools.js';
import type { Message } from './types.js';

const reply = (promptTokens: number) =>
  new Response(
    JSON.stringify({
      id: 'r',
      choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: promptTokens, completion_tokens: 1, total_tokens: promptTokens + 1 },
    })
  );

function createAgent(maxTokens: number, systemPrompt = 'system') {
  return new Agent(
    {
      name: 'test',
      systemPrompt,
      provider: { provider: 'openai', apiKey: 'k' },
      model: { model: 'm' },
      memory: { maxTokens },
    },
    { tools: new ToolRegistry() }
  );
}

afterEach(() => vi.unstubAllGlobals());

describe('context pressure', () => {
  it('summarizes every message it removes', async () => {
    vi.stubGlobal('fetch', async () => reply(10));
    const agent = createAgent(1000);
    const { id } = agent.getConversation();
    const memory = agent.getMemory();
    // One turn with a long tool loop: the last 6 messages hold no user message.
    memory.addUserMessage(id, 'question');
    for (let i = 0; i < 10; i++) memory.addAssistantMessage(id, `step ${i} ${'x'.repeat(400)}`);

    let summarized: readonly Message[] = [];
    agent.setPreflightCompactor(async (older) => {
      summarized = older;
      return 'summary';
    });
    await agent.chat('next');

    const kept = memory.get(id)!.messages.map((m) => String(m.content));
    expect(summarized.map((m) => String(m.content).slice(0, 8))).toContain('step 9 x');
    expect(kept[0]).toContain('summary');
    expect(kept.slice(1)).toEqual(['next', 'ok']);
  });

  it('trusts the provider count over the chars/4 estimate', async () => {
    vi.stubGlobal('fetch', async () => reply(900));
    const agent = createAgent(1000);
    const compactor = vi.fn(async () => 'summary');
    agent.setPreflightCompactor(compactor, { keepRecent: 1 });

    await agent.chat('ş'.repeat(1200)); // ~300 estimated tokens, 900 real ones
    expect(compactor).not.toHaveBeenCalled();
    await agent.chat('next');
    expect(compactor).toHaveBeenCalledOnce();
  });

  it('does not compact a short conversation because of a large fixed prompt', async () => {
    vi.stubGlobal('fetch', async () => reply(5000));
    const agent = createAgent(1000);
    const compactor = vi.fn(async () => 'summary');
    agent.setPreflightCompactor(compactor, { keepRecent: 1 });

    await agent.chat('hi');
    await agent.chat('hi again');
    expect(compactor).not.toHaveBeenCalled();
  });

  it('leaves the system prompt out of the measured history', async () => {
    // 700 fixed tokens + 400 of history, against a budget of 1000 for history
    vi.stubGlobal('fetch', async () => reply(1100));
    const agent = createAgent(1000, 's'.repeat(2800));
    const compactor = vi.fn(async () => 'summary');
    agent.setPreflightCompactor(compactor, { keepRecent: 1 });

    await agent.chat('x'.repeat(1200));
    await agent.chat('next');
    expect(compactor).not.toHaveBeenCalled();
  });

  it('does not compact again until the conversation has grown', async () => {
    vi.stubGlobal('fetch', async () => reply(10));
    const agent = createAgent(1000);
    const { id } = agent.getConversation();
    const compactor = vi.fn(async () => 'summary');
    agent.setPreflightCompactor(compactor, { keepRecent: 2 });
    // The kept messages alone are over the threshold.
    agent.getMemory().addUserMessage(id, 'old');
    agent.getMemory().addAssistantMessage(id, 'old answer');
    for (let i = 0; i < 4; i++) await agent.chat('x'.repeat(i === 0 ? 3200 : 20));
    expect(compactor).toHaveBeenCalledOnce();
  });

  it('counts tokens reported from outside the loop', async () => {
    vi.stubGlobal('fetch', async () => reply(10));
    const agent = createAgent(1000);
    agent.getMemory().addUserMessage(agent.getConversation().id, 'x'.repeat(4000));
    agent.getMemory().addAssistantMessage(agent.getConversation().id, 'ok');
    agent.setPreflightCompactor(
      async () => {
        agent.addRunUsage({ promptTokens: 500, completionTokens: 50, totalTokens: 550 });
        return 'summary';
      },
      { keepRecent: 1 }
    );
    await agent.chat('next');
    expect(agent.getRunUsage()?.promptTokens).toBe(510);
  });

  it('bounds the history of a simple agent, which has no compactor', () => {
    const agent = createSimpleAgent('openai', 'k');
    const { id } = agent.getConversation();
    for (let i = 0; i < 150; i++) agent.getMemory().addUserMessage(id, `msg ${i}`);
    expect(agent.getMemory().getContextMessages(id).length).toBeLessThanOrEqual(100);
  });
});
