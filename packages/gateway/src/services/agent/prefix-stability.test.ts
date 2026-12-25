/**
 * Providers cache a request by its prefix. Across turns and inside tool loops,
 * every request must therefore start with exactly what the previous one sent;
 * anything else silently re-bills the whole conversation. This runs the real
 * agent behind the real context and execution stages and compares wire bodies.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../assistant/index.js', () => ({
  buildEnhancedSystemPrompt: async (base: string) => ({
    // Differs on every rebuild, like freshly ranked memories do.
    prompt: `${base}\n\n---\n## User Context (from memory)\n- ${Math.random()}`,
    stats: { memoriesUsed: 1, goalsUsed: 0 },
  }),
  checkToolCallApproval: async () => ({ approved: true }),
}));
vi.mock('../../db/repositories/souls.js', () => ({
  SoulsRepository: class {
    getByAgentId = async () => null;
  },
}));
vi.mock('@ownpilot/core/services', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  hasMemoryService: () => false,
  getExtensionService: () => ({
    getSystemPromptSections: () => [],
    getSystemPromptSectionsForIds: (ids: string[]) => ids.map((id) => `## Skill: ${id}\nDo ${id}.`),
  }),
}));

import { Agent } from '@ownpilot/core/agent';
import { ToolRegistry } from '@ownpilot/core/tools';
import type { MessageProcessingResult, NormalizedMessage } from '@ownpilot/core/services';
import {
  clearInjectionCache,
  createContextInjectionMiddleware,
} from '../middleware/context-injection.js';
import { createAgentExecutionMiddleware } from '../middleware/agent-execution.js';

type Json = Record<string, unknown>;
const TURNS = [
  { text: 'plan a trip to Lisbon', skill: 'travel' },
  { text: 'now reply to the landlord', skill: 'email' },
  { text: 'back to the trip', skill: 'travel' },
];

const replies = {
  anthropic: (tool: boolean, n: number) => ({
    id: 'r',
    content: tool
      ? [{ type: 'tool_use', id: `t${n}`, name: 'core__probe', input: {} }]
      : [{ type: 'text', text: `answer ${n}` }],
    usage: { input_tokens: 10, output_tokens: 1 },
  }),
  openai: (tool: boolean, n: number) => ({
    id: 'r',
    choices: [
      {
        message: tool
          ? {
              tool_calls: [
                {
                  id: `t${n}`,
                  type: 'function',
                  function: { name: 'core__probe', arguments: '{}' },
                },
              ],
            }
          : { content: `answer ${n}` },
      },
    ],
    usage: { prompt_tokens: 10, completion_tokens: 1, total_tokens: 11 },
  }),
};

async function runConversation(provider: 'anthropic' | 'openai'): Promise<Json[]> {
  const bodies: Json[] = [];
  vi.stubGlobal('fetch', async (_url: unknown, init: { body: string }) => {
    bodies.push(JSON.parse(init.body));
    // Five tool calls, then an answer
    return new Response(JSON.stringify(replies[provider](bodies.length % 6 !== 0, bodies.length)));
  });

  const tools = new ToolRegistry();
  tools.register(
    { name: 'core.probe', description: 'probe', parameters: { type: 'object', properties: {} } },
    async () => ({ content: 'x'.repeat(6000) })
  );
  const agent = new Agent(
    {
      name: 'test',
      systemPrompt:
        'You are OwnPilot.\n\n---\n\n## Current Context\n- Current time: then\n\n## Code Execution\nOff.',
      provider: { provider, apiKey: 'k' },
      model: { model: 'test-model', maxTokens: 100 },
    },
    { tools }
  );
  const inject = createContextInjectionMiddleware();
  const execute = createAgentExecutionMiddleware();

  for (const { text, skill } of TURNS) {
    vi.advanceTimersByTime(3 * 60 * 1000);
    const store = new Map<string, unknown>([
      ['agent', agent],
      ['routing', { relevantExtensionIds: [skill], suggestedTools: [], intentHint: null }],
    ]);
    const ctx = {
      get: (k: string) => store.get(k),
      set: (k: string, v: unknown) => store.set(k, v),
      addWarning: (w: string) => expect.unreachable(w),
    } as never;
    const message = { content: text, metadata: { source: 'web' } } as NormalizedMessage;
    await inject(message, ctx, () =>
      execute(message, ctx, async () => ({}) as MessageProcessingResult)
    );
  }
  return bodies;
}

/** The request as the provider sees it: cache markers are not content. */
function normalize(body: Json): { prefix: string; messages: string[] } {
  const strip = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(strip);
    if (value === null || typeof value !== 'object') return value;
    const { cache_control: _cache, ...rest } = value as Json;
    const entries = Object.entries(rest).map(([k, v]) => [k, strip(v)]);
    return Object.fromEntries(entries);
  };
  const messages = (body.messages as Json[]).map((m) => {
    const content = typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : m.content;
    return JSON.stringify(strip({ ...m, content }));
  });
  return { prefix: JSON.stringify(strip([body.tools, body.system])), messages };
}

describe('request prefix stability', () => {
  beforeEach(() => {
    clearInjectionCache();
    vi.useFakeTimers({ toFake: ['Date'] });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it.each(['anthropic', 'openai'] as const)(
    '%s: each request extends the last',
    async (provider) => {
      const bodies = (await runConversation(provider)).map(normalize);

      expect(bodies).toHaveLength(18);
      for (let i = 1; i < bodies.length; i++) {
        const previous = bodies[i - 1]!;
        expect(bodies[i]!.prefix, `request ${i + 1}`).toBe(previous.prefix);
        expect(bodies[i]!.messages.slice(0, previous.messages.length), `request ${i + 1}`).toEqual(
          previous.messages
        );
      }
      const all = bodies.at(-1)!.messages.join('');
      expect(all.split('## Skill: travel')).toHaveLength(2);
    }
  );

  it('anthropic: marks tools, system and the end of the conversation, within the limit', async () => {
    const last = (await runConversation('anthropic')).at(-1)!;
    const marked = (part: unknown) => JSON.stringify(part).split('"cache_control"').length - 1;
    expect([marked(last.tools), marked(last.system), marked(last.messages)]).toEqual([1, 1, 1]);
    expect(marked((last.messages as Json[]).at(-1))).toBe(1);
  });
});
