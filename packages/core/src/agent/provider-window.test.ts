import { afterEach, expect, it, vi } from 'vitest';
import { Agent } from './agent.js';
import type { StreamChunk } from './types.js';
import { addCacheSample } from './providers/shared.js';

const stop = { id: 'x', choices: [{ delta: { content: 'answer' }, finish_reason: 'stop' }] };
const counts = { prompt_tokens: 100, completion_tokens: 3, total_tokens: 103 };
const fixtures = [
  {
    provider: 'openai',
    model: 'gpt-4o',
    frames: [
      stop,
      { choices: [], usage: { ...counts, prompt_tokens_details: { cached_tokens: 75 } } },
      '[DONE]',
    ],
  },
  {
    provider: 'deepseek',
    model: 'deepseek-chat',
    frames: [{ ...stop, usage: { ...counts, prompt_cache_hit_tokens: 75 } }, '[DONE]'],
  },
  {
    provider: 'google',
    model: 'gemini-2.5-flash',
    frames: [
      { candidates: [{ content: { parts: [{ text: 'answer' }] }, finishReason: 'STOP' }] },
      {
        usageMetadata: {
          promptTokenCount: 100,
          candidatesTokenCount: 3,
          totalTokenCount: 103,
          cachedContentTokenCount: 75,
        },
      },
    ],
  },
  {
    provider: 'anthropic',
    model: 'claude-sonnet-4-5',
    frames: [
      {
        type: 'message_start',
        message: { id: 'x', usage: { input_tokens: 25, cache_read_input_tokens: 75 } },
      },
      { type: 'content_block_delta', delta: { type: 'text_delta', text: 'answer' } },
      { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 3 } },
      { type: 'message_stop' },
    ],
  },
] as const;

afterEach(() => vi.unstubAllGlobals());

it.each(fixtures)(
  '$provider windows old history and emits one measured completion per request',
  async ({ provider, model, frames }) => {
    const body = frames
      .map(
        (frame) => 'data: ' + (typeof frame === 'string' ? frame : JSON.stringify(frame)) + '\n\n'
      )
      .join('');
    const fetchMock = vi.fn(
      async (_url: unknown, _init?: RequestInit) =>
        new Response(body, { headers: { 'content-type': 'text/event-stream' } })
    );
    vi.stubGlobal('fetch', fetchMock);
    const agent = new Agent({
      name: 'test',
      systemPrompt: 'stable-prefix',
      provider: { provider, apiKey: 'fixture' },
      model: { model, maxTokens: 100 },
      memory: { maxTokens: 1024 },
    });
    const chunks: StreamChunk[] = [];
    for (const text of ['retired-turn ' + 'x'.repeat(3600), 'newest-turn ' + 'y'.repeat(1600)]) {
      const result = await agent.chat(text, {
        stream: true,
        onChunk: (chunk) => chunks.push(chunk),
      });
      expect(result.ok && result.value.content).toBe('answer');
      expect(result.ok && result.value.usage?.contextTokens).toBe(100);
    }
    const request = String(fetchMock.mock.calls[1]?.[1]?.body);
    expect(request).toContain('stable-prefix');
    expect(request).toContain('newest-turn');
    expect(request).not.toContain('retired-turn');
    const done = chunks.filter((c) => c.done);
    expect(done).toHaveLength(2);
    expect(
      done.reduce<ReturnType<typeof addCacheSample> | undefined>(
        (sample, c) => addCacheSample(sample, c.usage),
        undefined
      )
    ).toEqual({ calls: 2, reportedCalls: 2, inputTokens: 200, readTokens: 150 });

    // A small local history budget must override the initial 2048-character trim floor.
    const small = new Agent({
      name: 'small-window',
      systemPrompt: 'stable-prefix',
      provider: { provider, apiKey: 'fixture' },
      model: { model, maxTokens: 100 },
      memory: { maxTokens: 128 },
    });
    const result = await small.chat('keep-me ' + 'z'.repeat(4096), {
      stream: true,
      onChunk: () => {},
    });
    expect(result.ok).toBe(true);
    const payload = String(fetchMock.mock.calls[2]?.[1]?.body);
    expect(payload).toContain('keep-me');
    expect(payload).toContain('truncated to fit context budget');
    expect(payload).not.toContain('z'.repeat(512));
  }
);
