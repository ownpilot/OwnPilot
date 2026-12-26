import { beforeEach, describe, expect, it, vi } from 'vitest';
import { findMediaPrice, setModelCallMeter } from '@ownpilot/core/costs';

const h = vi.hoisted(() => ({ free: false }));
vi.mock('../usage-tracking.js', () => ({ isFree: () => h.free }));

const { meterMedia } = await import('./media-meter.js');
const { IMAGE_PROVIDERS } = await import('../image-generation.js');
const { TTS_MODELS } = await import('../voice-service.js');
const { recognitionModel } = await import('../voice/providers.js');

const meter = { check: vi.fn(), record: vi.fn() };
const speech = {
  baseUrl: 'https://api.openai.com',
  model: 'tts-1',
  provider: 'openai',
  requestType: 'audio' as const,
  expected: { characters: 1000 },
};
const recorded = () => meter.record.mock.calls[0]![0];

beforeEach(() => {
  vi.resetAllMocks();
  h.free = false;
  setModelCallMeter(meter);
});

describe('meterMedia', () => {
  it('asks the budget with the expected cost and records the real one', async () => {
    const price = findMediaPrice('openai', 'tts-1')!.character!;
    expect(
      await meterMedia(speech, async (answered) => {
        answered({ characters: 500 });
        answered({ characters: 100 });
        return 'audio';
      })
    ).toBe('audio');
    expect(meter.check).toHaveBeenCalledWith(
      expect.objectContaining({ provider: 'openai', cost: 1000 * price })
    );
    expect(recorded()).toMatchObject({ model: 'tts-1', requestType: 'audio', error: undefined });
    expect(recorded().cost).toBeCloseTo(600 * price);
  });

  it('does not send a call that the budget stops', async () => {
    meter.check.mockResolvedValue('Budget used up');
    const run = vi.fn();
    await expect(meterMedia(speech, run)).rejects.toThrow('Budget used up');
    expect(run).not.toHaveBeenCalled();
    expect(meter.record).not.toHaveBeenCalled();
  });

  it('counts a call that was cut off, and one that failed after its answer, but no refused one', async () => {
    const fail = async (error: Error, used = 0) => {
      meter.record.mockClear();
      await expect(
        meterMedia(speech, async (answered) => {
          if (used) answered({ characters: used });
          throw error;
        })
      ).rejects.toThrow(error.message);
      return recorded().cost;
    };
    const price = findMediaPrice('openai', 'tts-1')!.character!;
    expect(await fail(new DOMException('stopped', 'AbortError'))).toBeCloseTo(1000 * price);
    expect(await fail(new Error('no space left'), 10)).toBeCloseTo(10 * price);
    expect(await fail(new Error('401'))).toBe(0);
    expect(recorded().error).toBe('401');
  });

  it('has no price behind another address, or for a provider that is not paid per use', async () => {
    const costOf = async (change: object) => {
      meter.record.mockClear();
      await meterMedia({ ...speech, ...change }, async (answered) => answered({ characters: 500 }));
      return recorded().cost;
    };
    expect(await costOf({ baseUrl: 'https://proxy.example.com' })).toBe(0);
    h.free = true;
    meter.check.mockClear();
    expect(await costOf({ account: 'openai' })).toBe(0);
    expect(meter.check).not.toHaveBeenCalled();
    // A key of its own is paid for, whatever the AI provider is.
    expect(await costOf({})).toBeGreaterThan(0);
    expect(meter.check).toHaveBeenCalledTimes(1);
  });
});

describe('the price list', () => {
  const shape = { prompt: '', shape: 'square', count: 1 } as const;
  const images = Object.entries(IMAGE_PROVIDERS)
    .filter(([id]) => id !== 'openai-compatible')
    .flatMap(([id, provider]) =>
      [true, false].map((high) => {
        const model = provider.model({ ...shape, high });
        return [id, provider.listedAs?.(model) ?? model];
      })
    );
  it.each([
    ...images,
    ...Object.entries(TTS_MODELS),
    ['openai', recognitionModel({} as never, 'transcriptions')],
    ['openai', 'gpt-transcribe'],
  ])('has the default model of %s: %s', (provider, model) => {
    expect(findMediaPrice(provider!, model!)).toBeDefined();
  });
});
