/**
 * Cost Calculator
 *
 * Functions for calculating and estimating LLM API costs.
 */

import type {
  AIProvider,
  BillingType,
  CacheTokenCounts,
  CostEstimate,
  ModelPricing,
} from './types.js';
import {
  findModelConfig,
  getDefaultModelForProvider,
  loadProviderConfig,
} from '../agent/providers/configs/index.js';
import type { ModelConfig } from '../agent/providers/configs/types.js';

/**
 * The price of a model in the synced catalog. A model that the catalog does not
 * know is billed as another one of its provider: a guess keeps the budget
 * working, and $0 would not.
 */
export function getModelPricing(provider: AIProvider, modelId: string): ModelPricing | null {
  const model = findModelConfig(provider, modelId) ?? guessModel(provider);
  if (!model) return null;
  return {
    provider,
    modelId: model.id,
    displayName: model.name,
    inputPricePerMillion: model.inputPrice,
    outputPricePerMillion: model.outputPrice,
    cacheReadPricePerMillion: model.cacheReadPrice,
    cacheWritePricePerMillion: model.cacheWritePrice,
    contextWindow: model.contextWindow,
    maxOutput: model.maxOutput,
    supportsVision: model.capabilities?.includes('vision'),
    supportsFunctions: model.capabilities?.includes('function_calling'),
  };
}

/** The default model, or the dearest one where the default is free. */
function guessModel(provider: string): ModelConfig | null {
  const usual = getDefaultModelForProvider(provider);
  if (!usual || usual.inputPrice > 0) return usual;
  const models = loadProviderConfig(provider)?.models ?? [];
  return models.reduce((best, model) => (model.inputPrice > best.inputPrice ? model : best), usual);
}

/** Per-model price override (USD per 1M tokens); an omitted side keeps the catalog price. */
export interface ModelPriceOverride {
  inputPricePerMillion?: number;
  outputPricePerMillion?: number;
}

export type ModelPriceOverrideResolver = (
  provider: string,
  modelId: string
) => ModelPriceOverride | undefined;

let priceOverrideResolver: ModelPriceOverrideResolver | null = null;

/**
 * Install the source of user per-model price overrides (the gateway's AI Models
 * "Edit Model" pricing). Must be synchronous — `calculateCost` is on the hot
 * path. Pass `null` to remove it.
 */
export function setModelPriceOverrideResolver(resolver: ModelPriceOverrideResolver | null): void {
  priceOverrideResolver = resolver;
}

export type ProviderBillingTypeResolver = (provider: string) => BillingType | undefined;

let billingTypeResolver: ProviderBillingTypeResolver | null = null;

/**
 * Install the source of the user's per-provider billing type (the gateway's
 * provider billing config). Consulted by `calculateCost` / `estimateCost` when
 * the caller passes no explicit `billingType`, so usage records, budget
 * estimates and runner costs of a provider marked subscription/free are 0.
 * Must be synchronous. Pass `null` to remove it.
 */
export function setProviderBillingTypeResolver(resolver: ProviderBillingTypeResolver | null): void {
  billingTypeResolver = resolver;
}

/**
 * Calculate cost for a request.
 *
 * If `billingType` is 'subscription' or 'free', returns 0 (no per-token cost).
 * Subscription costs are tracked separately via provider billing config.
 * Without an explicit `billingType` the installed provider billing resolver
 * (see `setProviderBillingTypeResolver`) decides.
 * `inputTokens` includes the tokens counted in `cache`, which have their own price.
 * A user price override (see `setModelPriceOverrideResolver`) wins over the catalog.
 */
export function calculateCost(
  provider: AIProvider,
  modelId: string,
  inputTokens: number,
  outputTokens: number,
  billingType?: BillingType,
  cache?: CacheTokenCounts
): number {
  const effectiveBilling = billingType ?? billingTypeResolver?.(provider);

  // Subscription and free providers have no per-token cost
  if (effectiveBilling === 'subscription' || effectiveBilling === 'free') {
    return 0;
  }

  const pricing = getModelPricing(provider, modelId);
  const override = priceOverrideResolver?.(provider, modelId);

  if (!pricing && !override) {
    return 0;
  }

  const inputPrice = override?.inputPricePerMillion ?? pricing?.inputPricePerMillion ?? 0;
  const outputPrice = override?.outputPricePerMillion ?? pricing?.outputPricePerMillion ?? 0;
  // Without a known cache price, bill cache tokens at the full input price:
  // overstating a cost is safer for budgets than understating it. Anthropic's
  // multipliers are documented; a user price override scales with them too.
  const [readRatio, writeRatio] = provider === 'anthropic' ? [0.1, 1.25] : [1, 1];
  const catalogPrice = (price?: number) =>
    override?.inputPricePerMillion === undefined ? price : undefined;
  const readPrice = catalogPrice(pricing?.cacheReadPricePerMillion) ?? inputPrice * readRatio;
  const writePrice = catalogPrice(pricing?.cacheWritePricePerMillion) ?? inputPrice * writeRatio;
  const readTokens = Math.min(cache?.cachedTokens ?? 0, inputTokens);
  const writeTokens = Math.min(cache?.cacheWriteTokens ?? 0, inputTokens - readTokens);
  const inputCost =
    ((inputTokens - readTokens - writeTokens) * inputPrice +
      readTokens * readPrice +
      writeTokens * writePrice) /
    1_000_000;
  const outputCost = (outputTokens / 1_000_000) * outputPrice;

  return inputCost + outputCost;
}

/**
 * Estimate cost for a prompt (before sending)
 */
export function estimateCost(
  provider: AIProvider,
  modelId: string,
  promptText: string,
  estimatedOutputTokens: number = 500
): CostEstimate {
  // Rough token estimation (1 token ≈ 4 characters for English)
  const estimatedInputTokens = Math.ceil(promptText.length / 4);
  const estimatedCost = calculateCost(
    provider,
    modelId,
    estimatedInputTokens,
    estimatedOutputTokens
  );

  return {
    provider,
    model: modelId,
    estimatedInputTokens,
    estimatedOutputTokens,
    estimatedCost,
    withinBudget: true, // Will be updated by budget manager
  };
}
