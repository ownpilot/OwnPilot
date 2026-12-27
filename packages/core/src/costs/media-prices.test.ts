import { afterEach, describe, expect, it, vi } from 'vitest';
import { mediaCost, readLiteLLMPrices, syncMediaPrices } from './media-prices.js';

afterEach(() => vi.unstubAllGlobals());

describe('readLiteLLMPrices', () => {
  it('takes images and speech of the known providers, under the names used here', () => {
    const image = { mode: 'image_generation', litellm_provider: 'fal_ai' };
    expect(
      readLiteLLMPrices({
        'fal_ai/fal-ai/flux': { ...image, output_cost_per_image: 0.04 },
        'fal_ai/high/1024-x-1024/flux': { ...image, output_cost_per_image: 0.2 },
        'tts-1': {
          mode: 'audio_speech',
          litellm_provider: 'openai',
          input_cost_per_character: 1.5e-5,
        },
        'gpt-audio': {
          mode: 'chat',
          litellm_provider: 'openai',
          output_cost_per_audio_token: 6.4e-5,
        },
        'gpt-5': { mode: 'chat', litellm_provider: 'openai', input_cost_per_token: 1 },
        'azure/tts': {
          mode: 'audio_speech',
          litellm_provider: 'azure',
          input_cost_per_character: 1,
        },
        'bad-1': { ...image, output_cost_per_image: -1 },
        'bad-2': { ...image, output_cost_per_image: 'free' },
        'bad-3': { ...image, litellm_provider: 'constructor', output_cost_per_image: 1 },
        'bad-4': null,
      })
    ).toEqual({
      'fal/fal-ai/flux': { image: 0.04 },
      'openai/tts-1': { character: 1.5e-5 },
      'openai/gpt-audio': { outputAudioToken: 6.4e-5 },
    });
  });
});

describe('mediaCost', () => {
  it('adds up what a call used', () => {
    const tokens = { textToken: 5e-6, imageToken: 8e-6, outputImageToken: 3e-5 };
    expect(mediaCost(tokens, { textTokens: 100, outputImageTokens: 1000 })).toBeCloseTo(0.0305);
    expect(mediaCost({ image: 0.04 }, { images: 3 })).toBeCloseTo(0.12);
    expect(mediaCost({ image: 0.04, pixel: 4e-8 }, { images: 1, pixels: 2e6 })).toBeCloseTo(0.08);
    // The list names the seconds of Whisper twice; they are paid for once.
    expect(mediaCost({ second: 1e-4, outputSecond: 1e-4 }, { seconds: 60 })).toBeCloseTo(0.006);
  });

  it('does not take an unknown price for no cost', () => {
    expect(mediaCost(undefined, { images: 1 })).toBeUndefined();
    expect(mediaCost({ image: 0.04 }, { characters: 10 })).toBeUndefined();
  });
});

it('keeps the old prices when the list is not what it was', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response('{"models":[]}'))
  );
  await expect(syncMediaPrices()).rejects.toThrow('only 0 models');
});
