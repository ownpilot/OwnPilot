/**
 * Request parameters that depend on the model generation.
 *
 * Newer models reject parameters older ones accept, with a 400 for the whole
 * request, so providers must ask here before sending them.
 */

import { loadProviderConfig } from './configs/index.js';

/**
 * Whether the synced catalog says this model has fixed sampling. Unknown
 * providers and models are assumed to accept `temperature`.
 */
export function hasFixedSampling(providerId: string, model: string): boolean {
  const models = loadProviderConfig(providerId)?.models;
  return models?.find((m) => m.id === model)?.temperature === false;
}

/**
 * Claude models that reject sampling parameters (`temperature`, `top_p`) and
 * fixed thinking budgets: Opus 4.7+, every Claude 5+ model, Fable and Mythos.
 */
export function isAdaptiveOnlyClaude(model: string): boolean {
  if (/claude-(?:fable|mythos)/.test(model)) return true;
  // The minor version is at most two digits; more digits are a date suffix.
  const match = /claude-(opus|sonnet|haiku)-(\d{1,2})(?!\d)(?:[-.](\d{1,2})(?!\d))?/.exec(model);
  if (!match) return false;
  const major = Number(match[2]);
  return major >= 5 || (match[1] === 'opus' && major === 4 && Number(match[3] ?? 0) >= 7);
}

/**
 * OpenAI reasoning models (o-series, GPT-5 and later). They reject
 * `max_tokens` in favour of `max_completion_tokens`, and sampling parameters.
 * The `-chat` variants are not reasoning models.
 */
export function isOpenAIReasoningModel(model: string): boolean {
  return /^(?:o[1-9]|gpt-(?:[5-9]|\d{2,}))(?![0-9])/.test(model) && !model.includes('-chat');
}
