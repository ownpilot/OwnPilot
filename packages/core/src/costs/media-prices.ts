/**
 * What images and speech cost. models.dev has no prices for them, so they come from
 * the price list of LiteLLM (MIT), which the sync of the model catalog writes to
 * `data/media-prices.json`.
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SOURCE =
  'https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json';
const FILE = join(dirname(fileURLToPath(import.meta.url)), '../../data/media-prices.json');

/** US dollars for one of each. */
export interface MediaPrice {
  image?: number;
  pixel?: number;
  character?: number;
  /** Of the audio that is heard. */
  second?: number;
  /** Of the audio that is spoken. */
  outputSecond?: number;
  textToken?: number;
  imageToken?: number;
  audioToken?: number;
  outputTextToken?: number;
  outputImageToken?: number;
  outputAudioToken?: number;
}

/** What a call used; whatever the provider reports, or else what is known of it. */
export interface MediaUse {
  images?: number;
  /** Of one image. */
  pixels?: number;
  characters?: number;
  seconds?: number;
  outputSeconds?: number;
  textTokens?: number;
  imageTokens?: number;
  audioTokens?: number;
  outputTextTokens?: number;
  outputImageTokens?: number;
  outputAudioTokens?: number;
}

const FIELDS: Record<keyof MediaPrice, string> = {
  image: 'output_cost_per_image',
  pixel: 'output_cost_per_pixel',
  character: 'input_cost_per_character',
  second: 'input_cost_per_second',
  outputSecond: 'output_cost_per_second',
  textToken: 'input_cost_per_token',
  imageToken: 'input_cost_per_image_token',
  audioToken: 'input_cost_per_audio_token',
  outputTextToken: 'output_cost_per_token',
  outputImageToken: 'output_cost_per_image_token',
  outputAudioToken: 'output_cost_per_audio_token',
};

/** The providers that images and speech can come from, and their names in the list. */
const PROVIDERS: Record<string, string> = {
  openai: 'openai',
  stability: 'stability',
  fal_ai: 'fal',
  replicate: 'replicate',
  elevenlabs: 'elevenlabs',
  groq: 'groq',
};
const MODES = new Set(['image_generation', 'audio_speech', 'audio_transcription']);

/** By `provider/model`. */
export function readLiteLLMPrices(list: Record<string, unknown>): Record<string, MediaPrice> {
  const prices: Record<string, MediaPrice> = {};
  for (const [key, value] of Object.entries(list)) {
    const entry = (value ?? {}) as Record<string, unknown>;
    const listed = String(entry.litellm_provider);
    const provider = Object.hasOwn(PROVIDERS, listed) ? PROVIDERS[listed] : undefined;
    // A chat model that speaks is listed as one for chat.
    const speaks = entry.mode === 'chat' && entry.output_cost_per_audio_token;
    if (!provider || !(MODES.has(String(entry.mode)) || speaks)) continue;
    const model = key.startsWith(`${listed}/`) ? key.slice(listed.length + 1) : key;
    // An entry for one size or quality, such as "high/1024-x-1024/gpt-image-1".
    if (/(^|\/)\d+-x-\d+\//.test(model)) continue;

    const price: MediaPrice = {};
    for (const [name, field] of Object.entries(FIELDS) as Array<[keyof MediaPrice, string]>) {
      const amount = entry[field];
      if (typeof amount === 'number' && Number.isFinite(amount) && amount > 0) {
        price[name] = amount;
      }
    }
    if (Object.keys(price).length > 0) prices[`${provider}/${model}`] = price;
  }
  return prices;
}

let prices: Record<string, MediaPrice> | undefined;

export function findMediaPrice(provider: string, model: string): MediaPrice | undefined {
  try {
    prices ??= (JSON.parse(readFileSync(FILE, 'utf8')) as { prices: typeof prices }).prices ?? {};
  } catch {
    prices = {};
  }
  const key = `${provider}/${model}`;
  return Object.hasOwn(prices, key) ? prices[key] : undefined;
}

/** Undefined when the price does not say what such a call costs. */
export function mediaCost(price: MediaPrice | undefined, use: MediaUse): number | undefined {
  if (!price) return undefined;
  const parts: Array<[amount: number | undefined, each: number | undefined]> = [
    [use.textTokens, price.textToken],
    [use.imageTokens, price.imageToken ?? price.textToken],
    [use.audioTokens, price.audioToken ?? price.textToken],
    [use.outputTextTokens, price.outputTextToken],
    [use.outputImageTokens, price.outputImageToken ?? price.outputTextToken],
    [use.outputAudioTokens, price.outputAudioToken ?? price.outputTextToken],
    // Larger images cost more where there is a price for a pixel.
    [use.images, Math.max(price.image ?? 0, (price.pixel ?? 0) * (use.pixels ?? 0)) || undefined],
    [use.characters, price.character],
    [use.seconds, price.second ?? price.outputSecond],
    [use.outputSeconds, price.outputSecond],
  ];
  const known = parts.filter(([amount, each]) => amount && each);
  return known.length > 0
    ? known.reduce((sum, [amount, each]) => sum + amount! * each!, 0)
    : undefined;
}

/** Fetches the list again. Returns how many models have a price. */
export async function syncMediaPrices(): Promise<number> {
  const response = await fetch(SOURCE, { signal: AbortSignal.timeout(60_000) });
  if (!response.ok) throw new Error(`Failed to fetch the media prices: ${response.status}`);
  const next = readLiteLLMPrices((await response.json()) as Record<string, unknown>);
  const count = Object.keys(next).length;
  // Better old prices than none, should the list change its form.
  if (count < 20) throw new Error(`The list of media prices has only ${count} models`);
  writeFileSync(FILE, `${JSON.stringify({ source: SOURCE, prices: next }, null, 1)}\n`, 'utf8');
  prices = next;
  return count;
}
