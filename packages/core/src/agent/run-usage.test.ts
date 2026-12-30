import { describe, it, expect, vi, afterEach } from 'vitest';
import { Agent } from './agent.js';
import { ToolRegistry } from './tools.js';
import {
  calculateCost,
  getModelPricing,
  setModelPriceOverrideResolver,
} from '../costs/calculator.js';

const json = (body: unknown) =>
  new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
const sse = (events: unknown[]) =>
  new Response(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(''));

const toolTurn = {
  id: 'a',
  model: 'claude-opus-5',
  stop_reason: 'tool_use',
  content: [{ type: 'tool_use', id: 't1', name: 'core__probe', input: {} }],
  usage: { input_tokens: 50, cache_creation_input_tokens: 9000, output_tokens: 100 },
};
const finalTurn = {
  id: 'b',
  model: 'claude-opus-5',
  stop_reason: 'end_turn',
  content: [{ type: 'text', text: 'done' }],
  usage: { input_tokens: 60, cache_read_input_tokens: 9000, output_tokens: 10 },
};

function createAgent(provider: 'anthropic' | 'openai', model: string) {
  const tools = new ToolRegistry();
  tools.register(
    { name: 'core.probe', description: 'probe', parameters: { type: 'object', properties: {} } },
    async () => ({ content: 'ok' })
  );
  return new Agent(
    {
      name: 'test',
      systemPrompt: 'system',
      provider: { provider, apiKey: 'test-key' },
      model: { model, maxTokens: 1000, temperature: 0.7 },
    },
    { tools }
  );
}

function stubFetch(...responses: Response[]) {
  const fetchMock = vi.fn(async (_url: unknown, _init: { body: string }) => responses.shift()!);
  vi.stubGlobal('fetch', fetchMock);
  return (call: number) => JSON.parse(fetchMock.mock.calls[call]![1].body);
}

afterEach(() => vi.unstubAllGlobals());

describe('usage across a tool loop', () => {
  it('sums every model call and counts cached tokens as prompt tokens', async () => {
    stubFetch(json(toolTurn), json(finalTurn));
    const result = await createAgent('anthropic', 'claude-opus-5').chat('hi');

    expect(result.ok && result.value.usage).toEqual({
      promptTokens: 18_110,
      completionTokens: 110,
      totalTokens: 18_220,
      cachedTokens: 9000,
      cacheWriteTokens: 9000,
      contextTokens: 9060,
      cacheSample: { calls: 2, reportedCalls: 1, inputTokens: 9060, readTokens: 9000 },
    });
  });

  it('keeps the usage of a run that fails part-way', async () => {
    stubFetch(json(toolTurn), new Response('bad request', { status: 400 }));
    const agent = createAgent('anthropic', 'claude-opus-5');

    expect((await agent.chat('hi')).ok).toBe(false);
    expect(agent.getRunUsage()?.promptTokens).toBe(9050);
  });

  it('reports cache reads for Anthropic streams', async () => {
    stubFetch(
      sse([
        {
          type: 'message_start',
          message: { usage: { input_tokens: 50, cache_read_input_tokens: 20_000 } },
        },
        { type: 'content_block_delta', delta: { type: 'text_delta', text: 'hi' } },
        { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 5 } },
        { type: 'message_stop' },
      ])
    );
    const result = await createAgent('anthropic', 'claude-opus-5').chat('hi', {
      stream: true,
      onChunk: () => {},
    });

    expect(result.ok && result.value.usage).toMatchObject({
      promptTokens: 20_050,
      cachedTokens: 20_000,
    });
  });

  it('reports cache reads for OpenAI', async () => {
    stubFetch(
      json({
        id: '1',
        model: 'gpt-4o',
        choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }],
        usage: {
          prompt_tokens: 20_050,
          completion_tokens: 5,
          total_tokens: 20_055,
          prompt_tokens_details: { cached_tokens: 20_000 },
        },
      })
    );
    const result = await createAgent('openai', 'gpt-4o').chat('hi');

    expect(result.ok && result.value.usage).toMatchObject({
      promptTokens: 20_050,
      cachedTokens: 20_000,
    });
  });
});

describe('model-dependent request parameters', () => {
  it('omits sampling parameters for current Claude models only', async () => {
    let body = stubFetch(json(finalTurn));
    await createAgent('anthropic', 'claude-opus-5').chat('hi');
    expect(body(0)).not.toHaveProperty('temperature');

    body = stubFetch(json(finalTurn));
    await createAgent('anthropic', 'claude-haiku-4-5-20251001').chat('hi');
    expect(body(0).temperature).toBe(0.7);
  });

  it('turns a fixed thinking budget into adaptive thinking for current Claude models', async () => {
    const body = stubFetch(json(finalTurn));
    await createAgent('anthropic', 'claude-opus-5').chat('hi', {
      thinking: { type: 'enabled', budgetTokens: 5000 },
    });
    expect(body(0).thinking).toEqual({ type: 'adaptive' });
  });

  it('uses max_completion_tokens without sampling for OpenAI reasoning models only', async () => {
    const reply = {
      id: '1',
      choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }],
    };
    let body = stubFetch(json(reply));
    await createAgent('openai', 'gpt-5.6-sol').chat('hi');
    expect(body(0).max_completion_tokens).toBe(1000);
    expect(body(0)).not.toHaveProperty('max_tokens');
    expect(body(0)).not.toHaveProperty('temperature');

    body = stubFetch(json(reply));
    await createAgent('openai', 'gpt-4o').chat('hi');
    expect(body(0)).toMatchObject({ max_tokens: 1000, temperature: 0.7 });
  });
});

describe('calculateCost with cache tokens', () => {
  const usage = { cachedTokens: 900_000 };

  it('discounts Anthropic cache reads and charges the write premium', () => {
    const full = calculateCost('anthropic', 'claude-opus-5', 1_000_000, 0);
    expect(calculateCost('anthropic', 'claude-opus-5', 1_000_000, 0, undefined, usage)).toBeCloseTo(
      full * 0.19
    );
    expect(
      calculateCost('anthropic', 'claude-opus-5', 1_000_000, 0, undefined, {
        cacheWriteTokens: 1_000_000,
      })
    ).toBeCloseTo(full * 1.25);
  });

  it('bills cache reads at full price when the cache price is unknown', () => {
    // The user's price has none for the cache.
    setModelPriceOverrideResolver(() => ({ inputPricePerMillion: 2 }));
    try {
      expect(calculateCost('openai', 'gpt-4o', 1_000_000, 0, undefined, usage)).toBeCloseTo(2);
    } finally {
      setModelPriceOverrideResolver(null);
    }
  });

  it('takes the cache price from the catalog', () => {
    const { inputPricePerMillion, cacheReadPricePerMillion } = getModelPricing('openai', 'gpt-4o')!;
    expect(cacheReadPricePerMillion).toBeLessThan(inputPricePerMillion);
    expect(calculateCost('openai', 'gpt-4o', 1_000_000, 0, undefined, usage)).toBeCloseTo(
      0.1 * inputPricePerMillion + 0.9 * cacheReadPricePerMillion!
    );
  });
});
