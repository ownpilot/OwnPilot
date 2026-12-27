/** Checks images and speech against the budget and records what they cost. */

import {
  checkModelCall,
  findMediaPrice,
  mediaCost,
  recordModelCall,
  type MediaUse,
} from '@ownpilot/core/costs';
import { isFree } from '../usage-tracking.js';

/**
 * Prices are those of the provider itself. Behind any other address the same model
 * name can cost something else, or nothing.
 */
const PRICED_HOSTS: Record<string, string> = {
  'api.openai.com': 'openai',
  'api.stability.ai': 'stability',
  'fal.run': 'fal',
  'api.replicate.com': 'replicate',
  'api.elevenlabs.io': 'elevenlabs',
  'api.groq.com': 'groq',
};

export interface MediaCall {
  baseUrl: string;
  model: string;
  /** The name in the price list, where it is another one. */
  listedAs?: string;
  /** For the usage pages. */
  provider: string;
  /** The key is that of this AI provider, so how it bills counts here too. */
  account?: string;
  requestType: 'image' | 'audio';
  /** What it will use, as far as that is known before. */
  expected: MediaUse;
}

/** `answered` takes what a response used. It may come more than once. */
export async function meterMedia<T>(
  call: MediaCall,
  run: (answered: (use: MediaUse) => void) => Promise<T>
): Promise<T> {
  const { provider, model, expected, requestType } = call;
  // Who pays decides, not the name: a key of its own is paid for, even when the AI
  // provider of the same name is a subscription.
  const free = call.account !== undefined && isFree(call.account);
  const host = PRICED_HOSTS[new URL(call.baseUrl).hostname];
  const price = free || !host ? undefined : findMediaPrice(host, call.listedAs ?? model);
  const costOf = (use: MediaUse) => mediaCost(price, use) ?? 0;

  if (!free) {
    const cost = costOf(expected);
    const blocked = await checkModelCall({ provider, model, inputTokens: 0, cost });
    if (blocked) throw blocked;
  }

  const startedAt = performance.now();
  let cost: number | undefined;
  let tokens = { input: 0, output: 0 };
  let failure: unknown;
  try {
    return await run((use) => {
      cost = (cost ?? 0) + costOf(use);
      tokens = {
        input:
          tokens.input + (use.textTokens ?? 0) + (use.imageTokens ?? 0) + (use.audioTokens ?? 0),
        output:
          tokens.output +
          (use.outputTextTokens ?? 0) +
          (use.outputImageTokens ?? 0) +
          (use.outputAudioTokens ?? 0),
      };
    });
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    // One that was cut off is billed as well, but does not say for what.
    if (cost === undefined && /^(Abort|Timeout)Error$/.test((failure as Error)?.name)) {
      cost = costOf(expected);
    }
    await recordModelCall({
      provider,
      model,
      requestType,
      cost: cost ?? 0,
      usage: {
        inputTokens: tokens.input,
        outputTokens: tokens.output,
        totalTokens: tokens.input + tokens.output,
      },
      latencyMs: Math.round(performance.now() - startedAt),
      error: failure instanceof Error ? failure.message : undefined,
    });
  }
}
