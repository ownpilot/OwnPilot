/**
 * What an unattended agent sends to the model and can reach, with the real
 * registry and agent: only the provider's HTTP answers are scripted.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../db/repositories/index.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  modelConfigsRepo: { getUserProviderConfig: async () => null, getProvider: async () => null },
}));
vi.mock('./cache.js', () => ({
  getProviderApiKey: async () => 'k',
  loadProviderConfig: () => null,
  NATIVE_PROVIDERS: new Set(['openai']),
}));
vi.mock('../auth/oauth-flow.js', () => ({ resolveAuthForRequest: async () => null }));
vi.mock('../../tools/overrides/index.js', () => ({ registerToolOverrides: () => {} }));
vi.mock('../app-settings.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getEnabledToolGroupIds: () => ['core'],
}));
vi.mock('@ownpilot/core/services', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getConfigCenter: () => ({}),
  getLLMRouter: () => ({
    getContextWindow: () => 128_000,
    getMaxOutput: () => 8192,
    computeMemoryMaxTokens: () => 60_000,
  }),
}));

import { CLAW_TOOL_NAMES } from '../../tools/claw/definitions.js';
import { createConfiguredAgent, createToolCallCollector } from './runner-utils.js';

interface Body {
  tools?: Array<{ function: { name: string } }>;
  messages: Array<{ role: string; content: string }>;
}

function scriptProvider(...messages: object[]): Body[] {
  const bodies: Body[] = [];
  vi.stubGlobal('fetch', async (_url: unknown, init: { body: string }) => {
    bodies.push(JSON.parse(init.body));
    const message = messages[bodies.length - 1] ?? { content: 'done' };
    return new Response(
      JSON.stringify({
        id: 'r',
        choices: [{ message }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      })
    );
  });
  return bodies;
}

const call = (name: string, args: object) => ({
  tool_calls: [{ id: 'c1', type: 'function', function: { name, arguments: JSON.stringify(args) } }],
});

const create = (options: Partial<Parameters<typeof createConfiguredAgent>[0]> = {}) =>
  createConfiguredAgent({
    name: 'test',
    provider: 'openai',
    model: 'test-model',
    systemPrompt: 'system',
    userId: 'default',
    conversationId: 'c',
    ...options,
  });

afterEach(() => vi.unstubAllGlobals());

describe('tools of unattended agents', () => {
  it('sends no tools for a one-shot completion', async () => {
    const bodies = scriptProvider();
    const agent = await create({ toolFilter: [], maxTurns: 1 });
    await agent.chat('summarize');
    expect(bodies[0]!.tools).toBeUndefined();
    expect(agent.getAllToolDefinitions()).toHaveLength(0);
  });

  it('declares the usual, runtime and configured tools, not all of them', async () => {
    const bodies = scriptProvider();
    const agent = await create({
      runtimeTools: CLAW_TOOL_NAMES,
      toolFilter: ['core.git_status' as never],
    });
    await agent.chat('go');

    const names = bodies[0]!.tools!.map((t) => t.function.name);
    for (const name of [...CLAW_TOOL_NAMES, 'read_file', 'execute_shell', 'git_status']) {
      expect(names).toContain(`core__${name}`);
    }
    expect(names).toContain('use_tool');
    expect(new Set(names).size).toBe(names.length);
    expect(names.length).toBeLessThan(agent.getAllToolDefinitions().length / 3);
  });

  it('reaches undeclared tools, also in groups that are off for chat', async () => {
    const bodies = scriptProvider(
      call('use_tool', { tool_name: 'core.git_status', arguments: { path: '/no/such/repo' } })
    );
    const agent = await create();
    const { toolCalls, onToolEnd } = createToolCallCollector();
    await agent.chat('go', { onToolEnd });

    expect(bodies[1]!.messages.at(-1)!.content).not.toContain('is not available');
    expect(toolCalls.map((t) => t.tool)).toEqual(['core.git_status']);
    expect(toolCalls[0]!.args).toEqual({ path: '/no/such/repo' });
  });
});
