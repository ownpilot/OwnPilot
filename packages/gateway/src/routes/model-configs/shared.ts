/**
 * Shared types and helper functions for model-configs sub-routes.
 */

import { modelConfigsRepo, localProvidersRepo } from '../../db/repositories/index.js';
import type { UserModelConfig } from '../../db/repositories/model-configs.js';
import {
  getAllProviderConfigs,
  getAllAggregatorProviders,
  type ModelCapability,
  type ModelJsonConfig,
} from '@ownpilot/core/agent';
import { getDisabledProviderIds } from '../../services/app-settings.js';
import { getConfiguredProviderIds } from '../settings.js';

// =============================================================================
// Types
// =============================================================================

interface MergedModel {
  chatGpt?: ModelJsonConfig['chatGpt'];
  providerId: string;
  providerName: string;
  modelId: string;
  displayName: string;
  capabilities: ModelCapability[];
  pricingInput?: number;
  pricingOutput?: number;
  pricingPerRequest?: number;
  contextWindow?: number;
  maxOutput?: number;
  isEnabled: boolean;
  isCustom: boolean;
  hasOverride: boolean;
  isConfigured: boolean; // API key is set for this provider
  source: 'builtin' | 'aggregator' | 'custom' | 'local';
}

interface MergedProvider {
  id: string;
  name: string;
  type: 'builtin' | 'aggregator' | 'custom' | 'local';
  apiBase?: string;
  apiKeyEnv?: string;
  apiKeySetting?: string;
  isEnabled: boolean;
  isConfigured: boolean; // API key is set
  modelCount: number;
  description?: string;
  docsUrl?: string;
}

// =============================================================================
// Helper Functions
// =============================================================================

/** Everything the lists are merged from. The catalog has hundreds of providers: never query per provider. */
async function loadSources(userId: string) {
  const [modelSettings, addedProviders, configured, localProviders, localModels] =
    await Promise.all([
      modelConfigsRepo.listModels(userId),
      modelConfigsRepo.listProviders(userId),
      getConfiguredProviderIds(),
      localProvidersRepo.listProviders(userId),
      localProvidersRepo.listModels(userId),
    ]);
  return {
    modelSettings,
    addedProviders,
    addedById: new Map(addedProviders.map((p) => [p.providerId, p])),
    configured,
    localProviders,
    localModels,
  };
}

/** Configured first, then by name. */
function sortConfiguredFirst<T extends { isConfigured: boolean }>(
  items: T[],
  name: (item: T) => string
): T[] {
  return items.sort((a, b) =>
    a.isConfigured === b.isConfigured
      ? name(a).localeCompare(name(b))
      : Number(b.isConfigured) - Number(a.isConfigured)
  );
}

type ModelDefaults = Omit<MergedModel, 'isCustom' | 'hasOverride'>;

/** A model with the owner's settings on top. */
function withSettings(model: ModelDefaults, settings: UserModelConfig | undefined): MergedModel {
  return {
    ...model,
    displayName: settings?.displayName || model.displayName,
    capabilities: settings?.capabilities?.length ? settings.capabilities : model.capabilities,
    pricingInput: settings?.pricingInput ?? model.pricingInput,
    pricingOutput: settings?.pricingOutput ?? model.pricingOutput,
    contextWindow: settings?.contextWindow ?? model.contextWindow,
    maxOutput: settings?.maxOutput ?? model.maxOutput,
    isEnabled: model.isEnabled && settings?.isEnabled !== false,
    isCustom: false,
    hasOverride: settings !== undefined,
  };
}

/**
 * The models of all sources: catalog, enabled aggregators, models the owner
 * added or discovered, and local providers. A model two sources have is listed
 * once, from the first of them.
 */
export async function getMergedModels(userId: string): Promise<MergedModel[]> {
  const { modelSettings, addedById, configured, localProviders, localModels } =
    await loadSources(userId);
  const settingsByKey = new Map(modelSettings.map((s) => [`${s.providerId}/${s.modelId}`, s]));
  const models = new Map<string, MergedModel>();
  const add = (model: ModelDefaults) => {
    const key = `${model.providerId}/${model.modelId}`;
    if (!models.has(key)) models.set(key, withSettings(model, settingsByKey.get(key)));
  };

  const catalog = getAllProviderConfigs();
  for (const provider of catalog) {
    for (const model of provider.models) {
      add({
        providerId: provider.id,
        providerName: provider.name,
        modelId: model.id,
        displayName: model.name,
        chatGpt: model.chatGpt,
        capabilities: model.capabilities,
        pricingInput: model.inputPrice,
        pricingOutput: model.outputPrice,
        contextWindow: model.contextWindow,
        maxOutput: model.maxOutput,
        isEnabled: true,
        isConfigured: configured.has(provider.id),
        source: 'builtin',
      });
    }
  }

  const aggregators = getAllAggregatorProviders();
  for (const aggregator of aggregators) {
    if (!addedById.get(aggregator.id)?.isEnabled) continue;
    for (const model of aggregator.defaultModels) {
      add({
        providerId: aggregator.id,
        providerName: aggregator.name,
        modelId: model.id,
        displayName: model.name,
        capabilities: model.capabilities,
        pricingInput: model.pricingInput,
        pricingOutput: model.pricingOutput,
        pricingPerRequest: model.pricingPerRequest,
        contextWindow: model.contextWindow,
        maxOutput: model.maxOutput,
        isEnabled: true,
        isConfigured: configured.has(aggregator.id),
        source: 'aggregator',
      });
    }
  }

  const providerNames = new Map([
    ...[...addedById.values()].map((p) => [p.providerId, p.displayName] as const),
    ...aggregators.map((p) => [p.id, p.name] as const),
    ...catalog.map((p) => [p.id, p.name] as const),
  ]);
  for (const model of modelSettings) {
    const key = `${model.providerId}/${model.modelId}`;
    if (!model.isCustom || models.has(key)) continue;
    models.set(key, {
      providerId: model.providerId,
      providerName: providerNames.get(model.providerId) || model.providerId,
      modelId: model.modelId,
      displayName: model.displayName || model.modelId,
      capabilities: model.capabilities,
      pricingInput: model.pricingInput,
      pricingOutput: model.pricingOutput,
      contextWindow: model.contextWindow,
      maxOutput: model.maxOutput,
      isEnabled: model.isEnabled,
      isCustom: true,
      hasOverride: true,
      isConfigured: true, // the owner added it
      source: 'custom',
    });
  }

  const enabledLocal = new Map(localProviders.filter((p) => p.isEnabled).map((p) => [p.id, p]));
  for (const model of localModels) {
    const provider = enabledLocal.get(model.localProviderId);
    if (!provider) continue;
    // A disabled local model stays listed, so that it can be enabled here again.
    add({
      providerId: provider.id,
      providerName: provider.name,
      modelId: model.modelId,
      displayName: model.displayName,
      capabilities: model.capabilities as ModelCapability[],
      pricingInput: 0,
      pricingOutput: 0,
      contextWindow: model.contextWindow,
      maxOutput: model.maxOutput,
      isEnabled: model.isEnabled,
      isConfigured: true,
      source: 'local',
    });
  }

  return sortConfiguredFirst([...models.values()], (m) => m.providerName);
}

/** The providers of all sources, also those without credentials. */
export async function getMergedProviders(userId: string): Promise<MergedProvider[]> {
  const [sources, disabledProviders] = await Promise.all([
    loadSources(userId),
    getDisabledProviderIds(),
  ]);
  const { modelSettings, addedProviders, addedById, configured, localProviders, localModels } =
    sources;
  const aggregators = getAllAggregatorProviders();
  const aggregatorIds = new Set(aggregators.map((a) => a.id));

  const providers: MergedProvider[] = [
    ...getAllProviderConfigs().map((provider) => ({
      id: provider.id,
      name: provider.name,
      type: 'builtin' as const,
      apiBase: provider.baseUrl,
      apiKeyEnv: provider.apiKeyEnv,
      isEnabled: !disabledProviders.has(provider.id),
      isConfigured: configured.has(provider.id),
      modelCount: provider.models.length,
      docsUrl: provider.docsUrl,
    })),
    ...aggregators.map((aggregator) => {
      const added = addedById.get(aggregator.id);
      return {
        id: aggregator.id,
        name: added?.displayName || aggregator.name,
        type: 'aggregator' as const,
        apiBase: added?.apiBaseUrl || aggregator.apiBase,
        apiKeyEnv: aggregator.apiKeyEnv,
        apiKeySetting: added?.apiKeySetting,
        isEnabled: added?.isEnabled ?? false,
        isConfigured: configured.has(aggregator.id),
        modelCount: aggregator.defaultModels.length,
        description: aggregator.description,
        docsUrl: aggregator.docsUrl,
      };
    }),
    ...addedProviders
      .filter((provider) => !aggregatorIds.has(provider.providerId))
      .map((provider) => ({
        id: provider.providerId,
        name: provider.displayName,
        type: 'custom' as const,
        apiBase: provider.apiBaseUrl,
        apiKeySetting: provider.apiKeySetting,
        isEnabled: provider.isEnabled,
        isConfigured: true,
        modelCount: modelSettings.filter((m) => m.providerId === provider.providerId).length,
      })),
    ...localProviders.map((provider) => ({
      id: provider.id,
      name: provider.name,
      type: 'local' as const,
      apiBase: provider.baseUrl,
      isEnabled: provider.isEnabled,
      isConfigured: true,
      modelCount: localModels.filter((m) => m.isEnabled && m.localProviderId === provider.id)
        .length,
    })),
  ];

  return sortConfiguredFirst(providers, (p) => p.name);
}
