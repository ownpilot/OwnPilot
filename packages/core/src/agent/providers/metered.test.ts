import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createProvider } from '../provider.js';
import { createFallbackProvider } from './fallback.js';
import { ModelCallBlockedError, setModelCallMeter } from '../../costs/model-call-meter.js';
import type { CompletionRequest, ProviderConfig } from '../types.js';

const request: CompletionRequest = {
  messages: [{ role: 'user', content: 'hello there' }],
  model: { model: 'some-model' },
};
const config = (id: string): ProviderConfig => ({
  id,
  provider: 'openai',
  apiKey: 'test',
  baseUrl: 'https://example.com/v1',
});
const usage = { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 };

const meter = {
  check: vi.fn<(call: unknown) => Promise<string | undefined>>(),
  record: vi.fn(async () => {}),
};
const fetchMock = vi.fn();

const answer = () =>
  new Response(
    JSON.stringify({
      id: '1',
      model: 'some-model',
      choices: [{ message: { content: 'hi' }, finish_reason: 'stop' }],
      usage,
    }),
    { headers: { 'content-type': 'application/json' } }
  );
const sse = () =>
  new Response(
    [
      { id: '1', choices: [{ delta: { content: 'hi' } }] },
      { id: '1', choices: [{ delta: {}, finish_reason: 'stop' }] },
      { id: '1', choices: [], usage },
    ]
      .map((c) => `data: ${JSON.stringify(c)}\n\n`)
      .join('') + 'data: [DONE]\n\n',
    { headers: { 'content-type': 'text/event-stream' } }
  );

async function drain(provider: ReturnType<typeof createProvider>) {
  const chunks = [];
  for await (const chunk of provider.stream(request)) chunks.push(chunk);
  return chunks;
}

beforeEach(() => {
  meter.check.mockReset().mockResolvedValue(undefined);
  meter.record.mockClear();
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  vi.stubEnv('OWNPILOT_ALLOW_LOCAL_LLM_URL', 'true'); // no DNS lookup
  setModelCallMeter(meter);
});
afterEach(() => {
  setModelCallMeter(null);
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('metered providers', () => {
  it('records each call once, under the real provider', async () => {
    fetchMock.mockImplementation(async () => answer());
    expect((await createProvider(config('openrouter')).complete(request)).ok).toBe(true);

    fetchMock.mockImplementation(async () => sse());
    await drain(createProvider(config('openrouter')));

    expect(meter.record).toHaveBeenCalledTimes(2);
    for (const [call] of meter.record.mock.calls as unknown as [unknown][])
      expect(call).toMatchObject({
        provider: 'openrouter',
        model: 'some-model',
        usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
      });
  });

  it('refuses a call without sending or recording it', async () => {
    meter.check.mockResolvedValue('Monthly budget exceeded');
    const provider = createProvider(config('openrouter'));

    const result = await provider.complete(request);
    expect(!result.ok && result.error).toBeInstanceOf(ModelCallBlockedError);
    const chunks = await drain(provider);
    expect(chunks).toHaveLength(1);
    expect(chunks[0]!.ok).toBe(false);

    expect(fetchMock).not.toHaveBeenCalled();
    expect(meter.record).not.toHaveBeenCalled();
  });

  it('does not count a refused call as a provider failure', async () => {
    // "500" also is one of the texts that normally make it try the next provider.
    meter.check.mockResolvedValue('Monthly budget exceeded ($500.0000 > $429.0000)');
    const provider = createFallbackProvider({
      primary: config('one'),
      fallbacks: [config('two')],
    });
    for (let i = 0; i < 6; i++) {
      expect((await provider.complete(request)).ok).toBe(false);
      expect(await drain(provider)).toHaveLength(1);
    }
    expect(meter.check).toHaveBeenCalledTimes(12);
    expect(meter.check).not.toHaveBeenCalledWith(expect.objectContaining({ provider: 'two' }));

    // The limit was raised: the first provider answers at once.
    meter.check.mockResolvedValue(undefined);
    fetchMock.mockImplementation(async () => answer());
    expect((await provider.complete(request)).ok).toBe(true);
    expect(meter.record).toHaveBeenLastCalledWith(expect.objectContaining({ provider: 'one' }));
  });

  const recorded = () =>
    (
      meter.record.mock.calls as unknown as [
        { usage?: { inputTokens: number; outputTokens: number } },
      ][]
    ).map(([call]) => call.usage);

  it('estimates an answer that was stopped halfway', async () => {
    fetchMock.mockImplementation(async () => sse());
    for await (const _chunk of createProvider(config('one')).stream(request)) break;
    expect(recorded()).toEqual([expect.objectContaining({ inputTokens: 3, outputTokens: 1 })]);
  });

  it.each(['openai', 'anthropic', 'google', 'openai-compatible'] as const)(
    '%s: estimates a stream that timed out before the first word, but not a refused one',
    async (type) => {
      const provider = createProvider({ ...config('one'), provider: type });
      // What fetch does when the provider's own timer aborts it.
      fetchMock.mockRejectedValue(new DOMException('This operation was aborted', 'AbortError'));
      await drain(provider);
      expect(recorded()).toEqual([expect.objectContaining({ inputTokens: 3, outputTokens: 0 })]);

      meter.record.mockClear();
      fetchMock.mockImplementation(async () => new Response('bad key', { status: 401 }));
      await drain(provider);
      expect(recorded()).toEqual([undefined]);
    }
  );

  it('lets the call run when the budget check itself fails', async () => {
    meter.check.mockRejectedValue(new Error('db down'));
    fetchMock.mockImplementation(async () => answer());
    expect((await createProvider(config('one')).complete(request)).ok).toBe(true);
  });
});
