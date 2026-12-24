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
import { MODEL_PRICING } from './model-pricing.js';
import { loadProviderConfig } from '../agent/providers/configs/index.js';

// Pre-built lookup maps for O(1) exact-match pricing (built once at module load)
export const pricingByExactKey = new Map<string, ModelPricing>();
export const pricingByProvider = new Map<string, ModelPricing>();
for (const p of MODEL_PRICING) {
  pricingByExactKey.set(`${p.provider}:${p.modelId}`, p);
  if (!pricingByProvider.has(p.provider)) {
    pricingByProvider.set(p.provider, p);
  }
}

/**
 * Build a ModelPricing from the synced provider config (data/providers/*.json).
 *
 * The static MODEL_PRICING table only covers a hand-maintained subset of
 * providers/models, but every provider JSON synced from models.dev already
 * carries per-model `inputPrice`/`outputPrice` (same per-million units). This
 * lets cost tracking cover models the static table never listed, instead of
 * silently billing them at $0. Exact-id or alias match only — loose substring
 * matching is intentionally avoided so a fake/unknown model still falls through
 * to the provider-level fallback rather than mispricing against a sibling model.
 */
function pricingFromProviderConfig(provider: AIProvider, modelId: string): ModelPricing | null {
  const config = loadProviderConfig(provider);
  if (!config) return null;

  const model =
    config.models.find((m) => m.id === modelId) ??
    config.models.find((m) => m.aliases?.includes(modelId));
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
    updatedAt: '',
  };
}

/**
 * Get pricing for a model
 */
export function getModelPricing(provider: AIProvider, modelId: string): ModelPricing | null {
  // O(1) exact match
  const exact = pricingByExactKey.get(`${provider}:${modelId}`);
  if (exact) return exact;

  // Partial match for versioned/suffixed model ids (e.g.
  // claude-3-5-sonnet-20241022, gpt-4o-mini-2024-07-18). Match on the FULL
  // table id and prefer the LONGEST match: slicing ids to 3 dash-segments
  // collapsed sibling models into one prefix (claude-3-5-sonnet and
  // claude-3-5-haiku both → "claude-3-5"; "gpt-4o" is contained in
  // "gpt-4o-mini-*"), and first-table-entry-wins then billed the cheaper
  // variant at its family head's price — up to 16.7x input / 30x output.
  const candidates = MODEL_PRICING.filter(
    (p) => p.provider === provider && modelId.includes(p.modelId)
  );
  if (candidates.length > 0) {
    return candidates.reduce((best, p) => (p.modelId.length > best.modelId.length ? p : best));
  }

  // Synced provider data (models.dev) — exact/alias match for models the static
  // table never listed. Preferred over the weak provider-level fallback below
  // because it returns this model's real price, not an arbitrary sibling's.
  const synced = pricingFromProviderConfig(provider, modelId);
  if (synced) return synced;

  // Fallback: any model from the same provider
  return pricingByProvider.get(provider) ?? null;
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
